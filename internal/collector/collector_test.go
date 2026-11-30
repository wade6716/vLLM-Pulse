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
