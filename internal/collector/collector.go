package collector

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"sync"
	"time"

	"github.com/wade6716/vllm-pulse/internal/config"
	"github.com/wade6716/vllm-pulse/internal/metrics"
	"github.com/wade6716/vllm-pulse/internal/promparse"
)

// PreemptionSink receives preemption events as soon as a scrape detects deltaPreemptions > 0.
type PreemptionSink func(ev metrics.PreemptionEvent)

// NormalizeScrapeSettings clamps scrape parameters to safe operational bounds.
func NormalizeScrapeSettings(s metrics.ScrapeSettings) metrics.ScrapeSettings {
	if s.IntervalMs <= 0 {
		s.IntervalMs = 1000
	}
	if s.IntervalMs < 200 {
		s.IntervalMs = 200
	} else if s.IntervalMs > 60000 {
		s.IntervalMs = 60000
	}

	if s.IdleIntervalMs <= 0 {
		s.IdleIntervalMs = 10000
	}
	if s.IdleIntervalMs < s.IntervalMs {
		s.IdleIntervalMs = s.IntervalMs
	} else if s.IdleIntervalMs > 60000 {
		s.IdleIntervalMs = 60000
	}

	if s.IdleAfterSec <= 0 {
		s.IdleAfterSec = 30
	}
	if s.IdleAfterSec < 5 {
		s.IdleAfterSec = 5
	} else if s.IdleAfterSec > 600 {
		s.IdleAfterSec = 600
	}
	return s
}

func computeNextScrapeWait(st metrics.ScrapeSettings, active bool, idleSince *time.Time, now time.Time) (mode string, wait time.Duration) {
	activeDur := time.Duration(st.IntervalMs) * time.Millisecond
	if !st.Adaptive {
		*idleSince = time.Time{}
		return "active", activeDur
	}
	if active {
		*idleSince = time.Time{}
		return "active", activeDur
	}
	if idleSince.IsZero() {
		*idleSince = now
	}
	idleAfter := time.Duration(st.IdleAfterSec) * time.Second
	if now.Sub(*idleSince) >= idleAfter {
		return "idle", time.Duration(st.IdleIntervalMs) * time.Millisecond
	}
	return "active", activeDur
}

type wakeRequest struct {
	done chan struct{}
}

// Collector manages independent polling goroutines for every configured vLLM target.
type Collector struct {
	mu        sync.Mutex
	registry  *metrics.Registry
	settings  metrics.ScrapeSettings
	timeout   time.Duration
	onPreempt PreemptionSink

	parentCtx context.Context
	cancels   map[string]context.CancelFunc
	wakeChans map[string]chan wakeRequest
}

// New creates a fixed-interval Collector (adaptive disabled for legacy callers/tests).
func New(registry *metrics.Registry, interval, timeout time.Duration, onPreempt PreemptionSink) *Collector {
	return NewWithSettings(registry, metrics.ScrapeSettings{
		IntervalMs:     interval.Milliseconds(),
		Adaptive:       false,
		IdleIntervalMs: 10000,
		IdleAfterSec:   30,
	}, timeout, onPreempt)
}

// NewWithSettings creates a Collector with active and adaptive idle scrape settings.
func NewWithSettings(registry *metrics.Registry, settings metrics.ScrapeSettings, timeout time.Duration, onPreempt PreemptionSink) *Collector {
	return &Collector{
		registry:  registry,
		settings:  NormalizeScrapeSettings(settings),
		timeout:   timeout,
		onPreempt: onPreempt,
		cancels:   make(map[string]context.CancelFunc),
		wakeChans: make(map[string]chan wakeRequest),
	}
}

// Settings returns the current normalized scrape settings.
func (c *Collector) Settings() metrics.ScrapeSettings {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.settings
}

// UpdateSettings updates polling settings at runtime and wakes all workers immediately.
func (c *Collector) UpdateSettings(s metrics.ScrapeSettings) {
	norm := NormalizeScrapeSettings(s)
	c.mu.Lock()
	c.settings = norm
	for _, ch := range c.wakeChans {
		select {
		case ch <- wakeRequest{}:
		default:
		}
	}
	c.mu.Unlock()
}

// TriggerNow immediately triggers a scrape for nodeID (or all nodes when nodeID is "" or "all")
// and waits for completion (bounded by ctx and scrape timeout). Adaptive idle tracking is preserved:
// active traffic resumes active polling automatically, while still-idle nodes remain in idle mode.
func (c *Collector) TriggerNow(ctx context.Context, nodeID string) int {
	c.mu.Lock()
	targets := make([]chan wakeRequest, 0, len(c.wakeChans))
	if nodeID == "" || nodeID == "all" {
		for _, ch := range c.wakeChans {
			targets = append(targets, ch)
		}
	} else if ch, ok := c.wakeChans[nodeID]; ok {
		targets = append(targets, ch)
	}
	c.mu.Unlock()

	if len(targets) == 0 {
		return 0
	}

	waitTimeout := c.timeout + 800*time.Millisecond
	if waitTimeout < 2*time.Second {
		waitTimeout = 2 * time.Second
	}
	waitCtx, cancel := context.WithTimeout(ctx, waitTimeout)
	defer cancel()

	dones := make([]chan struct{}, 0, len(targets))
	for _, ch := range targets {
		done := make(chan struct{})
		select {
		case ch <- wakeRequest{done: done}:
			dones = append(dones, done)
		default:
			// Worker already has a pending wake request queued.
		}
	}

	for _, done := range dones {
		select {
		case <-done:
		case <-waitCtx.Done():
			return len(targets)
		}
	}
	return len(targets)
}

// Start launches independent polling goroutines for all initial nodes.
func (c *Collector) Start(ctx context.Context, nodes []config.NodeConfig) {
	c.mu.Lock()
	c.parentCtx = ctx
	c.mu.Unlock()

	for _, n := range nodes {
		c.startWorker(n)
	}
}

// AddAndStart dynamically registers a new target node and begins polling it immediately.
func (c *Collector) AddAndStart(cfg config.NodeConfig, dynamic bool) (metrics.NodeSummary, error) {
	if _, err := c.registry.AddNode(cfg, dynamic); err != nil {
		return metrics.NodeSummary{}, err
	}
	c.startWorker(cloneNodeConfig(cfg))
	eng, _ := c.registry.Get(cfg.ID)
	return eng.Summary(), nil
}

// UpdateAndRestart updates an existing node's connection config in-place and restarts its worker immediately.
func (c *Collector) UpdateAndRestart(cfg config.NodeConfig) (metrics.NodeSummary, bool) {
	cloned := cloneNodeConfig(cfg)
	if _, ok := c.registry.UpdateNode(cloned.ID, cloned); !ok {
		return metrics.NodeSummary{}, false
	}
	c.startWorker(cloned)
	eng, ok := c.registry.Get(cloned.ID)
	if !ok {
		return metrics.NodeSummary{}, false
	}
	return eng.Summary(), true
}

func cloneNodeConfig(cfg config.NodeConfig) config.NodeConfig {
	out := cfg
	if len(cfg.Headers) > 0 {
		out.Headers = make(map[string]string, len(cfg.Headers))
		for k, v := range cfg.Headers {
			out.Headers[k] = v
		}
	} else {
		out.Headers = nil
	}
	return out
}

// StopAndRemove stops the polling goroutine for id and removes it from the registry.
func (c *Collector) StopAndRemove(id string) bool {
	c.mu.Lock()
	cancel, ok := c.cancels[id]
	if ok {
		delete(c.cancels, id)
	}
	delete(c.wakeChans, id)
	c.mu.Unlock()

	if ok && cancel != nil {
		cancel()
	}
	return c.registry.RemoveNode(id)
}

func (c *Collector) startWorker(cfg config.NodeConfig) {
	c.mu.Lock()
	parent := c.parentCtx
	if parent == nil {
		parent = context.Background()
	}
	if oldCancel, exists := c.cancels[cfg.ID]; exists && oldCancel != nil {
		oldCancel()
	}
	workerCtx, cancel := context.WithCancel(parent)
	wakeCh := make(chan wakeRequest, 2)
	c.cancels[cfg.ID] = cancel
	c.wakeChans[cfg.ID] = wakeCh
	c.mu.Unlock()

	client := &http.Client{
		Timeout: c.timeout,
	}

	go func() {
		var idleSince time.Time

		runTick := func() time.Duration {
			ok := c.scrapeOnce(workerCtx, client, cfg)
			st := c.Settings()
			eng, exists := c.registry.Get(cfg.ID)
			active := ok && exists && eng.LastTickActive()
			mode, wait := computeNextScrapeWait(st, active, &idleSince, time.Now())
			if exists {
				eng.SetScrapeState(mode, wait.Milliseconds())
			}
			return wait
		}

		wait := runTick()
		timer := time.NewTimer(wait)
		defer timer.Stop()

		for {
			select {
			case <-workerCtx.Done():
				return
			case <-timer.C:
				wait = runTick()
				timer.Reset(wait)
			case req := <-wakeCh:
				if !timer.Stop() {
					select {
					case <-timer.C:
					default:
					}
				}
				wait = runTick()
				if req.done != nil {
					close(req.done)
				}
				timer.Reset(wait)
			}
		}
	}()
}

func (c *Collector) scrapeOnce(ctx context.Context, client *http.Client, cfg config.NodeConfig) bool {
	eng, ok := c.registry.Get(cfg.ID)
	if !ok {
		return false
	}

	start := time.Now()
	reqCtx, cancel := context.WithTimeout(ctx, c.timeout)
	defer cancel()

	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, cfg.URL, nil)
	if err != nil {
		eng.MarkOffline(time.Now().UnixMilli(), time.Since(start).Milliseconds(), err.Error())
		return false
	}
	req.Header.Set("Accept", "text/plain; version=0.0.4, */*;q=0.8")
	for k, v := range cfg.Headers {
		req.Header.Set(k, v)
	}

	resp, err := client.Do(req)
	if err != nil {
		eng.MarkOffline(time.Now().UnixMilli(), time.Since(start).Milliseconds(), err.Error())
		return false
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		// Drain short body for diagnostics.
		_, _ = io.CopyN(io.Discard, resp.Body, 4096)
		eng.MarkOffline(time.Now().UnixMilli(), time.Since(start).Milliseconds(), fmt.Sprintf("HTTP %d", resp.StatusCode))
		return false
	}

	samples, err := promparse.Parse(resp.Body)
	durationMs := time.Since(start).Milliseconds()
	if err != nil {
		eng.MarkOffline(time.Now().UnixMilli(), durationMs, err.Error())
		return false
	}

	_, preemptEv := eng.Ingest(time.Now().UnixMilli(), samples, durationMs)
	if preemptEv != nil && c.onPreempt != nil {
		c.onPreempt(*preemptEv)
	}
	return true
}
