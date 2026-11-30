package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/wade6716/vllm-pulse/internal/collector"
	"github.com/wade6716/vllm-pulse/internal/config"
	"github.com/wade6716/vllm-pulse/internal/hub"
	"github.com/wade6716/vllm-pulse/internal/metrics"
	"github.com/wade6716/vllm-pulse/internal/server"
	"github.com/wade6716/vllm-pulse/internal/storage"
	"github.com/wade6716/vllm-pulse/internal/version"
)

type stringSliceFlag []string

func (s *stringSliceFlag) String() string {
	return strings.Join(*s, ",")
}

func (s *stringSliceFlag) Set(val string) error {
	*s = append(*s, val)
	return nil
}

func main() {
	var (
		configPath      string
		targets         stringSliceFlag
		host            string
		port            int
		interval        time.Duration
		timeout         time.Duration
		retentionHours  int
		dataDir         string
		retentionRaw    string
		cleanupInterval time.Duration
		flushInterval   time.Duration
		maxDiskMB       int
		mockMode        bool
		showVersion     bool
		showVerShort    bool
	)

	flag.StringVar(&configPath, "config", "", "Path to YAML config file")
	flag.Var(&targets, "target", "Remote vLLM /metrics URL (repeatable)")
	flag.StringVar(&host, "host", "", "HTTP listen host (default 0.0.0.0)")
	flag.IntVar(&port, "port", 0, "HTTP listen port (default 8080)")
	flag.DurationVar(&interval, "interval", 0, "Scrape interval (default 1s)")
	flag.DurationVar(&timeout, "timeout", 0, "Per-target scrape timeout (default 2s)")
	flag.IntVar(&retentionHours, "retention-hours", 0, "Legacy retention hours (use --retention instead)")
	flag.StringVar(&dataDir, "data-dir", "", "Directory for persistent history storage (empty = memory-only)")
	flag.StringVar(&retentionRaw, "retention", "", "Max history retention (e.g. 1d, 7d, 24h; default 1d, max 7d)")
	flag.DurationVar(&cleanupInterval, "cleanup-interval", 0, "Expired history cleanup interval (default 1h)")
	flag.DurationVar(&flushInterval, "flush-interval", 0, "State snapshot flush interval (default 30s)")
	flag.IntVar(&maxDiskMB, "max-disk-mb", -1, "Max disk usage in MB for history storage (0 = unlimited, default 512)")
	flag.BoolVar(&mockMode, "mock", false, "Run with built-in 3-node mock vLLM metrics generator")
	flag.BoolVar(&showVersion, "version", false, "Print version information and exit")
	flag.BoolVar(&showVerShort, "v", false, "Print version information and exit")
	flag.Parse()

	if showVersion || showVerShort {
		fmt.Println(version.String())
		os.Exit(0)
	}

	explicitFlags := make(map[string]bool)
	flag.Visit(func(f *flag.Flag) {
		explicitFlags[f.Name] = true
	})

	cfg := config.DefaultConfig()
	if configPath != "" {
		loaded, err := config.LoadFile(configPath)
		if err != nil {
			log.Fatalf("config error: %v", err)
		}
		cfg = loaded
	}

	if err := cfg.ApplyEnv(); err != nil {
		log.Fatalf("env config error: %v", err)
	}

	for _, t := range targets {
		cfg.AddTarget(t)
	}
	if host != "" {
		cfg.Server.Host = host
	}
	if port != 0 {
		cfg.Server.Port = port
	}
	if interval > 0 {
		cfg.Scrape.Interval = interval
	}
	if timeout > 0 {
		cfg.Scrape.Timeout = timeout
	}
	if retentionHours > 0 {
		cfg.RetentionHours = retentionHours
	}
	if explicitFlags["data-dir"] {
		cfg.Storage.Dir = dataDir
	}
	if explicitFlags["retention"] {
		d, err := config.ParseHumanDuration(retentionRaw)
		if err != nil {
			log.Fatalf("invalid --retention %q: %v", retentionRaw, err)
		}
		cfg.Storage.RetentionRaw = retentionRaw
		cfg.Storage.Retention = d
	}
	if cleanupInterval > 0 {
		cfg.Storage.CleanupInterval = cleanupInterval
	}
	if flushInterval > 0 {
		cfg.Storage.FlushInterval = flushInterval
	}
	if explicitFlags["max-disk-mb"] {
		cfg.Storage.MaxDiskMB = maxDiskMB
	}
	if mockMode {
		cfg.Mock = true
	}

	if err := cfg.NormalizeAndValidate(); err != nil {
		log.Fatalf("invalid configuration: %v", err)
	}

	nodes := cfg.Nodes
	if cfg.Mock {
		nodes = collector.MockNodes()
	}

	var store *storage.Store
	var persistence metrics.Persistence
	if cfg.Storage.Dir != "" {
		var err error
		store, err = storage.Open(cfg.Storage)
		if err != nil {
			log.Fatalf("open storage dir %q: %v", cfg.Storage.Dir, err)
		}
		persistence = store
	}

	registry := metrics.NewRegistryWithConfig(nodes, cfg.Storage.Retention, cfg.Scrape.Interval, persistence)

	if store != nil {
		nowMs := time.Now().UnixMilli()
		highCutoffMs := nowMs - int64((15*time.Minute)/time.Millisecond)
		lowCutoffMs := nowMs - int64((24*time.Hour)/time.Millisecond)

		var saved storage.PersistedState
		var hasSaved bool
		if st, ok, err := store.LoadState(); err == nil && ok {
			saved = st
			hasSaved = true
			if !cfg.Mock {
				for _, dyn := range st.DynamicNodes {
					if _, exists := registry.Get(dyn.ID); !exists {
						if _, addErr := registry.AddNode(dyn, true); addErr == nil {
							nodes = append(nodes, dyn)
						}
					}
				}
			}
		}

		for _, n := range nodes {
			eng, ok := registry.Get(n.ID)
			if !ok {
				continue
			}
			var nodeStatePtr *metrics.NodePersistedState
			if hasSaved {
				if ns, found := saved.Nodes[n.ID]; found {
					nsCopy := ns
					nodeStatePtr = &nsCopy
				}
			}
			lowPts, _ := store.ReadHistory(n.ID, lowCutoffMs, nowMs)
			preEvs, _ := store.ReadPreemptions(n.ID, lowCutoffMs, nowMs)
			if nodeStatePtr != nil || len(lowPts) > 0 || len(preEvs) > 0 {
				eng.Hydrate(nodeStatePtr, highCutoffMs, lowPts, preEvs)
			}
		}
		log.Printf("vLLM-Pulse persistent storage enabled at %s (retention=%s, cleanup=%s, maxDisk=%dMB)",
			cfg.Storage.Dir, cfg.Storage.Retention, cfg.Storage.CleanupInterval, cfg.Storage.MaxDiskMB)
	}

	sseHub := hub.NewSSEHub(registry, cfg.Scrape.Interval)

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	go sseHub.Start(ctx)

	flushState := func() {
		if store == nil {
			return
		}
		nowMs := time.Now().UnixMilli()
		nodeStates, dynNodes := registry.ExportStates(nowMs - int64((15*time.Minute)/time.Millisecond))
		if err := store.SaveState(storage.PersistedState{
			SavedAtMs:    nowMs,
			Nodes:        nodeStates,
			DynamicNodes: dynNodes,
		}); err != nil {
			log.Printf("storage flush error: %v", err)
		}
	}

	if store != nil {
		go store.StartBackgroundCleanup(ctx, flushState)
	}

	var col *collector.Collector
	if cfg.Mock {
		mockRunner := collector.NewMockRunner(registry, cfg.Scrape.Interval, sseHub.RecordPreemption)
		go mockRunner.Start(ctx)
		log.Printf("vLLM-Pulse running in MOCK mode (%d simulated nodes)", len(nodes))
	} else {
		col = collector.New(registry, cfg.Scrape.Interval, cfg.Scrape.Timeout, sseHub.RecordPreemption)
		col.Start(ctx, nodes)
		log.Printf("vLLM-Pulse polling %d vLLM target(s) every %s (timeout %s)", len(nodes), cfg.Scrape.Interval, cfg.Scrape.Timeout)
	}

	runtimeInfoFn := func() metrics.RuntimeInfo {
		var st metrics.StorageStats
		if store != nil {
			st = store.Stats()
		} else {
			st = metrics.StorageStats{
				Enabled:            false,
				RetentionSec:       int64(cfg.Storage.Retention.Seconds()),
				CleanupIntervalSec: int64(cfg.Storage.CleanupInterval.Seconds()),
				MaxDiskMB:          cfg.Storage.MaxDiskMB,
			}
		}
		return metrics.RuntimeInfo{
			ScrapeIntervalMs: cfg.Scrape.Interval.Milliseconds(),
			RetentionSec:     int64(cfg.Storage.Retention.Seconds()),
			Storage:          st,
		}
	}

	srv := server.New(registry, col, sseHub, cfg.Mock, runtimeInfoFn, flushState)
	addr := fmt.Sprintf("%s:%d", cfg.Server.Host, cfg.Server.Port)
	httpServer := &http.Server{
		Addr:              addr,
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	go func() {
		log.Printf("vLLM-Pulse %s NOC dashboard listening on http://%s", version.Display(), addr)
		if err := httpServer.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("http server error: %v", err)
		}
	}()

	<-ctx.Done()
	log.Println("shutting down vLLM-Pulse...")
	if store != nil {
		registry.FlushAll()
		flushState()
	}
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = httpServer.Shutdown(shutdownCtx)
}
