package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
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
