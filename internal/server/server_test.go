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
