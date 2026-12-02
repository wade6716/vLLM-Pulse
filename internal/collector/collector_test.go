package collector

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/wade6716/vllm-pulse/internal/config"
	"github.com/wade6716/vllm-pulse/internal/metrics"
)

func TestComputeNextScrapeWaitAndAdaptiveStateMachine(t *testing.T) {
	st := metrics.ScrapeSettings{
		IntervalMs:     1000,
		Adaptive:       true,
		IdleIntervalMs: 10000,
		IdleAfterSec:   30,
	}
	t0 := time.Unix(1700000000, 0)
	var idleSince time.Time

	// Active stays active
	mode, wait := computeNextScrapeWait(st, true, &idleSince, t0)
	if mode != "active" || wait != time.Second || !idleSince.IsZero() {
		t.Fatalf("expected active 1s, got mode=%s wait=%s idleSince=%v", mode, wait, idleSince)
	}

	// Idle before idleAfter stays active
	mode, wait = computeNextScrapeWait(st, false, &idleSince, t0.Add(10*time.Second))
	if mode != "active" || wait != time.Second || idleSince.IsZero() {
		t.Fatalf("expected active before idleAfter, got mode=%s wait=%s", mode, wait)
	}

	// Idle after idleAfter switches to idle 10s
	mode, wait = computeNextScrapeWait(st, false, &idleSince, t0.Add(41*time.Second))
	if mode != "idle" || wait != 10*time.Second {
		t.Fatalf("expected idle 10s after 31s idle, got mode=%s wait=%s", mode, wait)
	}

	// Any active signal immediately restores active 1s and resets idleSince
	mode, wait = computeNextScrapeWait(st, true, &idleSince, t0.Add(42*time.Second))
	if mode != "active" || wait != time.Second || !idleSince.IsZero() {
		t.Fatalf("expected instant wake to active 1s, got mode=%s wait=%s idleSince=%v", mode, wait, idleSince)
	}

	// Adaptive disabled always returns active
	st.Adaptive = false
	mode, wait = computeNextScrapeWait(st, false, &idleSince, t0.Add(100*time.Second))
	if mode != "active" || wait != time.Second {
		t.Fatalf("expected active when adaptive=false, got mode=%s wait=%s", mode, wait)
	}
}

func TestCollectorUpdateSettingsWakesWorkerImmediately(t *testing.T) {
	var hits atomic.Int64
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hits.Add(1)
		fmt.Fprintln(w, `vllm:num_requests_running{engine="0",model_name="Test"} 1.0`)
	}))
	defer srv.Close()

	node := config.NodeConfig{ID: "n1", Name: "n1", URL: srv.URL + "/metrics"}
	reg := metrics.NewRegistry([]config.NodeConfig{node}, 1)
	col := NewWithSettings(reg, metrics.ScrapeSettings{
		IntervalMs:     20000, // very slow initial interval
		Adaptive:       false,
		IdleIntervalMs: 30000,
		IdleAfterSec:   30,
	}, 2*time.Second, nil)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	col.Start(ctx, []config.NodeConfig{node})

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) && hits.Load() < 1 {
		time.Sleep(20 * time.Millisecond)
	}
	if hits.Load() < 1 {
		t.Fatalf("expected initial scrape hit")
	}
	beforeUpdate := hits.Load()

	// Updating settings should wake the worker immediately instead of waiting 20s.
	col.UpdateSettings(metrics.ScrapeSettings{
		IntervalMs:     200,
		Adaptive:       false,
		IdleIntervalMs: 1000,
		IdleAfterSec:   10,
	})

	deadline = time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) && hits.Load() <= beforeUpdate+1 {
		time.Sleep(20 * time.Millisecond)
	}
	if hits.Load() <= beforeUpdate+1 {
		t.Fatalf("expected UpdateSettings to wake worker and scrape at 200ms, hits stayed %d", hits.Load())
	}
}

func TestCollectorTriggerNowPreservesIdleAndWakesOnActivity(t *testing.T) {
	var hits atomic.Int64
	var running atomic.Int64 // 0 = idle, >0 = active
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hits.Add(1)
		fmt.Fprintf(w, "vllm:num_requests_running{engine=\"0\",model_name=\"Test\"} %d.0\n", running.Load())
	}))
	defer srv.Close()

	node := config.NodeConfig{ID: "n1", Name: "n1", URL: srv.URL + "/metrics"}
	reg := metrics.NewRegistry([]config.NodeConfig{node}, 1)
	col := NewWithSettings(reg, metrics.ScrapeSettings{
		IntervalMs:     200,
		Adaptive:       true,
		IdleIntervalMs: 30000,
		IdleAfterSec:   5, // minimum allowed by NormalizeScrapeSettings
	}, 2*time.Second, nil)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	col.Start(ctx, []config.NodeConfig{node})

	// Wait for initial scrape
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) && hits.Load() < 1 {
		time.Sleep(20 * time.Millisecond)
	}
	if hits.Load() < 1 {
		t.Fatalf("expected initial scrape")
	}

	// Switch to slow interval so we can prove TriggerNow runs immediately
	col.UpdateSettings(metrics.ScrapeSettings{
		IntervalMs:     20000,
		Adaptive:       true,
		IdleIntervalMs: 30000,
		IdleAfterSec:   5,
	})
	time.Sleep(100 * time.Millisecond)
	beforeTrigger := hits.Load()

	// TriggerNow while still idle should scrape immediately and return 1
	triggered := col.TriggerNow(context.Background(), "n1")
	if triggered != 1 {
		t.Fatalf("expected TriggerNow to trigger 1 node, got %d", triggered)
	}
	if hits.Load() <= beforeTrigger {
		t.Fatalf("expected hits to increase after TriggerNow, before=%d after=%d", beforeTrigger, hits.Load())
	}

	// Now simulate active traffic and trigger again -> node must be active
	running.Store(3)
	beforeActive := hits.Load()
	triggered = col.TriggerNow(context.Background(), "all")
	if triggered != 1 || hits.Load() <= beforeActive {
		t.Fatalf("expected TriggerNow('all') to scrape active node, triggered=%d before=%d after=%d", triggered, beforeActive, hits.Load())
	}
	eng, _ := reg.Get("n1")
	if !eng.LastTickActive() || eng.Summary().ScrapeMode != "active" {
		t.Fatalf("expected node to switch to active mode when traffic detected, active=%v mode=%s", eng.LastTickActive(), eng.Summary().ScrapeMode)
	}
}
