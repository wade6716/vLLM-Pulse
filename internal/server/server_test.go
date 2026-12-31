package server

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/wade6716/vllm-pulse/internal/collector"
	"github.com/wade6716/vllm-pulse/internal/config"
	"github.com/wade6716/vllm-pulse/internal/hub"
	"github.com/wade6716/vllm-pulse/internal/metrics"
)

func TestScrapeSettingsEndpoints(t *testing.T) {
	nodes := []config.NodeConfig{{ID: "n1", Name: "n1", URL: "http://127.0.0.1:9999/metrics"}}
	reg := metrics.NewRegistry(nodes, 1)
	col := collector.NewWithSettings(reg, metrics.ScrapeSettings{
		IntervalMs:     1000,
		Adaptive:       true,
		IdleIntervalMs: 10000,
		IdleAfterSec:   30,
	}, 2*time.Second, nil)
	sseHub := hub.NewSSEHub(reg, time.Second)

	stateChanged := false
	srv := New(reg, col, col, sseHub, false, func() metrics.RuntimeInfo {
		s := col.Settings()
		return metrics.RuntimeInfo{ScrapeIntervalMs: s.IntervalMs, Scrape: s, RetentionSec: 86400}
	}, func() { stateChanged = true })

	// PUT valid update
	body := `{"intervalMs":500,"adaptive":true,"idleIntervalMs":15000,"idleAfterSec":45}`
	req := httptest.NewRequest(http.MethodPut, "/api/settings/scrape", bytes.NewBufferString(body))
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 OK, got %d: %s", rec.Code, rec.Body.String())
	}
	if !stateChanged {
		t.Fatalf("expected onStateChange callback to fire")
	}

	var resp struct {
		Scrape metrics.ScrapeSettings `json:"scrape"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if resp.Scrape.IntervalMs != 500 || resp.Scrape.IdleIntervalMs != 15000 || resp.Scrape.IdleAfterSec != 45 {
		t.Fatalf("unexpected updated settings: %+v", resp.Scrape)
	}

	// PUT out-of-range intervalMs should return 400
	badReq := httptest.NewRequest(http.MethodPut, "/api/settings/scrape", bytes.NewBufferString(`{"intervalMs":50}`))
	badRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(badRec, badReq)
	if badRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid intervalMs, got %d", badRec.Code)
	}
}

func TestScrapeNowEndpoint(t *testing.T) {
	nodes := collector.MockNodes()
	reg := metrics.NewRegistry(nodes, 1)
	mockRunner := collector.NewMockRunner(reg, time.Second, nil)
	sseHub := hub.NewSSEHub(reg, time.Second)

	srv := New(reg, nil, mockRunner, sseHub, true, nil, nil)

	// Trigger all nodes
	reqAll := httptest.NewRequest(http.MethodPost, "/api/scrape/now", nil)
	recAll := httptest.NewRecorder()
	srv.Handler().ServeHTTP(recAll, reqAll)
	if recAll.Code != http.StatusOK {
		t.Fatalf("expected 200 OK for POST /api/scrape/now, got %d: %s", recAll.Code, recAll.Body.String())
	}
	var allResp struct {
		Triggered int                   `json:"triggered"`
		Nodes     []metrics.NodeSummary `json:"nodes"`
	}
	if err := json.Unmarshal(recAll.Body.Bytes(), &allResp); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if allResp.Triggered != len(nodes) || len(allResp.Nodes) != len(nodes) {
		t.Fatalf("expected triggered=%d nodes=%d, got %+v", len(nodes), len(nodes), allResp)
	}

	// Trigger single node
	reqOne := httptest.NewRequest(http.MethodPost, "/api/scrape/now?node="+nodes[0].ID, nil)
	recOne := httptest.NewRecorder()
	srv.Handler().ServeHTTP(recOne, reqOne)
	if recOne.Code != http.StatusOK {
		t.Fatalf("expected 200 OK for single node scrape now, got %d", recOne.Code)
	}
	var oneResp struct {
		Triggered int `json:"triggered"`
	}
	_ = json.Unmarshal(recOne.Body.Bytes(), &oneResp)
	if oneResp.Triggered != 1 {
		t.Fatalf("expected triggered=1, got %d", oneResp.Triggered)
	}

	// Unknown node returns 404
	reqBad := httptest.NewRequest(http.MethodPost, "/api/scrape/now?node=does-not-exist", nil)
	recBad := httptest.NewRecorder()
	srv.Handler().ServeHTTP(recBad, reqBad)
	if recBad.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for unknown node, got %d", recBad.Code)
	}
}

func TestNodeUpdateEndpoint(t *testing.T) {
	var srv1CustomOK atomic.Bool
	srv1 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer tok-1" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		if r.Header.Get("X-Custom") == "keep-me" {
			srv1CustomOK.Store(true)
		}
		fmt.Fprintln(w, `vllm:num_requests_running{engine="0",model_name="Qwen-A"} 2.0`)
		fmt.Fprintln(w, `vllm:generation_tokens_total{engine="0",model_name="Qwen-A"} 50000.0`)
	}))
	defer srv1.Close()

	var srv2Hits atomic.Int64
	srv2 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer tok-2" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		srv2Hits.Add(1)
		fmt.Fprintln(w, `vllm:num_requests_running{engine="0",model_name="Llama-B"} 1.0`)
		fmt.Fprintln(w, `vllm:generation_tokens_total{engine="0",model_name="Llama-B"} 90000.0`)
	}))
	defer srv2.Close()

	nodes := []config.NodeConfig{{
		ID:      "n1",
		Name:    "initial-node",
		URL:     "http://127.0.0.1:1/metrics",
		Headers: map[string]string{"X-Custom": "keep-me"},
	}}
	reg := metrics.NewRegistry(nodes, 1)
	col := collector.NewWithSettings(reg, metrics.ScrapeSettings{
		IntervalMs:     250,
		Adaptive:       false,
		IdleIntervalMs: 5000,
		IdleAfterSec:   30,
	}, 2*time.Second, nil)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	col.Start(ctx, nodes)
	sseHub := hub.NewSSEHub(reg, time.Second)

	var stateChanges atomic.Int64
	srv := New(reg, col, col, sseHub, false, nil, func() { stateChanges.Add(1) })

	waitFor := func(cond func(metrics.NodeSummary) bool, desc string) metrics.NodeSummary {
		t.Helper()
		deadline := time.Now().Add(3 * time.Second)
		for time.Now().Before(deadline) {
			eng, ok := reg.Get("n1")
			if ok {
				s := eng.Summary()
				if cond(s) {
					return s
				}
			}
			time.Sleep(25 * time.Millisecond)
		}
		eng, _ := reg.Get("n1")
		t.Fatalf("timed out waiting for %s; latest summary=%+v", desc, eng.Summary())
		return metrics.NodeSummary{}
	}

	// 1. Update static node n1 -> point to srv1 with Bearer tok-1; preserve X-Custom header.
	body1 := fmt.Sprintf(`{"name":"GPU-A100","url":%q,"headers":{"Authorization":"Bearer tok-1"}}`, srv1.URL+"/metrics")
	req1 := httptest.NewRequest(http.MethodPut, "/api/nodes/n1", bytes.NewBufferString(body1))
	rec1 := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec1, req1)
	if rec1.Code != http.StatusOK {
		t.Fatalf("expected 200 OK, got %d: %s", rec1.Code, rec1.Body.String())
	}
	var sum1 metrics.NodeSummary
	if err := json.Unmarshal(rec1.Body.Bytes(), &sum1); err != nil {
		t.Fatalf("decode update response: %v", err)
	}
	if sum1.ID != "n1" || sum1.Name != "GPU-A100" || sum1.URL != srv1.URL+"/metrics" || !sum1.HasAuth {
		t.Fatalf("unexpected updated summary: %+v", sum1)
	}
	if stateChanges.Load() < 1 {
		t.Fatalf("expected onStateChange to fire")
	}
	waitFor(func(s metrics.NodeSummary) bool {
		return s.Status == "ONLINE" && s.ModelName == "Qwen-A"
	}, "n1 ONLINE with Qwen-A")
	if !srv1CustomOK.Load() {
		t.Fatalf("expected existing X-Custom header to be preserved on update")
	}

	// 2. Rename ONLY (empty headers, clearAuth=false) -> must preserve existing Authorization header.
	body2 := fmt.Sprintf(`{"name":"GPU-A100-Renamed","url":%q,"headers":{},"clearAuth":false}`, srv1.URL+"/metrics")
	req2 := httptest.NewRequest(http.MethodPut, "/api/nodes/n1", bytes.NewBufferString(body2))
	rec2 := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusOK {
		t.Fatalf("expected 200 OK on rename, got %d: %s", rec2.Code, rec2.Body.String())
	}
	var sum2 metrics.NodeSummary
	_ = json.Unmarshal(rec2.Body.Bytes(), &sum2)
	if sum2.Name != "GPU-A100-Renamed" || !sum2.HasAuth {
		t.Fatalf("expected renamed node to retain HasAuth=true, got %+v", sum2)
	}
	col.TriggerNow(ctx, "n1")
	eng, _ := reg.Get("n1")
	if eng.Summary().Status != "ONLINE" {
		t.Fatalf("expected n1 to remain ONLINE with preserved auth, got %+v", eng.Summary())
	}

	// 3. Switch URL -> srv2 with Bearer tok-2 -> counter baseline must reset (no +40000 spike), model switches to Llama-B.
	body3 := fmt.Sprintf(`{"name":"GPU-H100","url":%q,"headers":{"Authorization":"Bearer tok-2"}}`, srv2.URL+"/metrics")
	req3 := httptest.NewRequest(http.MethodPut, "/api/nodes/n1", bytes.NewBufferString(body3))
	rec3 := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec3, req3)
	if rec3.Code != http.StatusOK {
		t.Fatalf("expected 200 OK on URL switch, got %d: %s", rec3.Code, rec3.Body.String())
	}
	s3 := waitFor(func(s metrics.NodeSummary) bool {
		return s.Status == "ONLINE" && s.ModelName == "Llama-B" && srv2Hits.Load() >= 1
	}, "n1 switched to srv2 Llama-B")
	if s3.ID != "n1" {
		t.Fatalf("expected stable node ID n1, got %q", s3.ID)
	}
	if s3.Latest == nil || s3.Latest.GenTokPerSec != 0 {
		t.Fatalf("expected zero GenTokPerSec baseline on URL switch (no counter spike), got %+v", s3.Latest)
	}

	// 4. Clear Authorization header -> HasAuth becomes false and srv2 returns 401 -> OFFLINE.
	body4 := fmt.Sprintf(`{"name":"GPU-H100","url":%q,"clearAuth":true}`, srv2.URL+"/metrics")
	req4 := httptest.NewRequest(http.MethodPut, "/api/nodes/n1", bytes.NewBufferString(body4))
	rec4 := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec4, req4)
	if rec4.Code != http.StatusOK {
		t.Fatalf("expected 200 OK on clearAuth, got %d: %s", rec4.Code, rec4.Body.String())
	}
	var sum4 metrics.NodeSummary
	_ = json.Unmarshal(rec4.Body.Bytes(), &sum4)
	if sum4.HasAuth {
		t.Fatalf("expected HasAuth=false after clearAuth, got %+v", sum4)
	}
	waitFor(func(s metrics.NodeSummary) bool {
		return s.Status == "OFFLINE" && s.LastError == "HTTP 401"
	}, "n1 OFFLINE with HTTP 401 after clearing auth")

	// 5. Validation & error cases: 404 unknown ID, 400 invalid URL, 400 mock mode.
	req404 := httptest.NewRequest(http.MethodPut, "/api/nodes/missing", bytes.NewBufferString(body1))
	rec404 := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec404, req404)
	if rec404.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for unknown node, got %d", rec404.Code)
	}

	reqBadURL := httptest.NewRequest(http.MethodPut, "/api/nodes/n1", bytes.NewBufferString(`{"name":"bad","url":"ftp://invalid"}`))
	recBadURL := httptest.NewRecorder()
	srv.Handler().ServeHTTP(recBadURL, reqBadURL)
	if recBadURL.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid URL, got %d", recBadURL.Code)
	}

	mockSrv := New(reg, nil, nil, sseHub, true, nil, nil)
	reqMock := httptest.NewRequest(http.MethodPut, "/api/nodes/n1", bytes.NewBufferString(body1))
	recMock := httptest.NewRecorder()
	mockSrv.Handler().ServeHTTP(recMock, reqMock)
	if recMock.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 in mock mode, got %d", recMock.Code)
	}
}
