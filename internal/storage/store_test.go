package storage

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/wade6716/vllm-pulse/internal/config"
	"github.com/wade6716/vllm-pulse/internal/metrics"
)

func TestStoreAppendReadAndStateRoundTrip(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(config.StorageConfig{
		Dir:             dir,
		Retention:       24 * time.Hour,
		CleanupInterval: time.Hour,
		FlushInterval:   30 * time.Second,
		MaxDiskMB:       512,
	})
	if err != nil {
		t.Fatalf("Open failed: %v", err)
	}

	now := time.Now().UTC().Truncate(time.Minute)
	p1 := metrics.MetricPoint{TimestampMs: now.Add(-10 * time.Minute).UnixMilli(), GenTokPerSec: 100, KvCachePct: 40}
	p2 := metrics.MetricPoint{TimestampMs: now.Add(-2 * time.Minute).UnixMilli(), GenTokPerSec: 200, KvCachePct: 55}
	if err := st.AppendMinutePoint("n1", p1); err != nil {
		t.Fatalf("AppendMinutePoint p1: %v", err)
	}
	if err := st.AppendMinutePoint("n1", p2); err != nil {
		t.Fatalf("AppendMinutePoint p2: %v", err)
	}

	ev := metrics.PreemptionEvent{TimestampMs: p2.TimestampMs, NodeID: "n1", NodeName: "node1", Delta: 2, Total: 12, KvCachePct: 55}
	if err := st.AppendPreemption("n1", ev); err != nil {
		t.Fatalf("AppendPreemption: %v", err)
	}

	pts, err := st.ReadHistory("n1", p1.TimestampMs, p2.TimestampMs)
	if err != nil || len(pts) != 2 {
		t.Fatalf("expected 2 points, got %d (err=%v)", len(pts), err)
	}

	evs, err := st.ReadPreemptions("n1", p1.TimestampMs, p2.TimestampMs)
	if err != nil || len(evs) != 1 || evs[0].Delta != 2 {
		t.Fatalf("expected 1 preemption event, got %+v (err=%v)", evs, err)
	}

	err = st.SaveState(PersistedState{
		SavedAtMs: now.UnixMilli(),
		Nodes: map[string]metrics.NodePersistedState{
			"n1": {ID: "n1", ModelName: "Qwen3", TotalGenTokens: 1234, HighFreqPoints: []metrics.MetricPoint{p2}},
		},
		DynamicNodes: []config.NodeConfig{{ID: "dyn1", Name: "dyn", URL: "http://127.0.0.1:9000/metrics"}},
	})
	if err != nil {
		t.Fatalf("SaveState failed: %v", err)
	}

	loaded, ok, err := st.LoadState()
	if err != nil || !ok || len(loaded.DynamicNodes) != 1 || loaded.Nodes["n1"].ModelName != "Qwen3" {
		t.Fatalf("unexpected LoadState: ok=%v err=%v st=%+v", ok, err, loaded)
	}
}

func TestStoreTTLCleanupAndDiskQuota(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(config.StorageConfig{
		Dir:             dir,
		Retention:       24 * time.Hour,
		CleanupInterval: time.Hour,
		FlushInterval:   30 * time.Second,
		MaxDiskMB:       1, // 1 MB limit
	})
	if err != nil {
		t.Fatalf("Open failed: %v", err)
	}

	now := time.Now().UTC()
	oldTs := now.Add(-72 * time.Hour).UnixMilli()
	freshTs := now.Add(-1 * time.Hour).UnixMilli()

	if err := st.AppendMinutePoint("n1", metrics.MetricPoint{TimestampMs: oldTs, GenTokPerSec: 10}); err != nil {
		t.Fatal(err)
	}
	if err := st.AppendMinutePoint("n1", metrics.MetricPoint{TimestampMs: freshTs, GenTokPerSec: 20}); err != nil {
		t.Fatal(err)
	}

	removed, err := st.Cleanup(now)
	if err != nil || removed < 1 {
		t.Fatalf("expected at least 1 expired shard removed, got removed=%d err=%v", removed, err)
	}

	oldDate := time.UnixMilli(oldTs).UTC().Format(dateLayout)
	oldPath := filepath.Join(dir, "history", "n1", oldDate+".jsonl")
	if _, err := os.Stat(oldPath); !os.IsNotExist(err) {
		t.Fatalf("expected expired shard %s to be deleted", oldPath)
	}

	freshPts, err := st.ReadHistory("n1", freshTs-60000, freshTs+60000)
	if err != nil || len(freshPts) != 1 {
		t.Fatalf("expected fresh point retained, got %d (err=%v)", len(freshPts), err)
	}

	// Test MaxDiskMB quota enforcement: write >1MB across 2 recent shards
	yesterday := now.Add(-20 * time.Hour).UTC().Format(dateLayout)
	today := now.UTC().Format(dateLayout)
	bigPayload := make([]byte, 700*1024)
	for i := range bigPayload {
		bigPayload[i] = 'a'
	}
	yPath := filepath.Join(dir, "history", "n1", yesterday+".jsonl")
	tPath := filepath.Join(dir, "history", "n1", today+".jsonl")
	_ = os.WriteFile(yPath, bigPayload, 0o644)
	_ = os.WriteFile(tPath, bigPayload, 0o644)

	removedQuota, err := st.Cleanup(now)
	if err != nil || removedQuota < 1 {
		t.Fatalf("expected quota cleanup to remove oldest shard, got removed=%d err=%v", removedQuota, err)
	}
	stats := st.Stats()
	if stats.DiskUsageBytes > 1024*1024 {
		t.Fatalf("expected disk usage <= 1MB after cleanup, got %d", stats.DiskUsageBytes)
	}
}

func TestStoreNodeOverridesRoundTripAndApply(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(config.StorageConfig{
		Dir:             dir,
		Retention:       24 * time.Hour,
		CleanupInterval: time.Hour,
		FlushInterval:   30 * time.Second,
		MaxDiskMB:       512,
	})
	if err != nil {
		t.Fatalf("Open failed: %v", err)
	}

	baseNode := config.NodeConfig{
		ID:   "static-1",
		Name: "10.0.0.1:8000",
		URL:  "http://10.0.0.1:8000/metrics",
	}
	reg := metrics.NewRegistry([]config.NodeConfig{baseNode}, 1)
	if _, ok := reg.UpdateNode("static-1", config.NodeConfig{
		ID:      "static-1",
		Name:    "GPU-A100-Prod",
		URL:     "http://10.0.0.2:11435/metrics",
		Headers: map[string]string{"Authorization": "Bearer secret-xyz"},
	}); !ok {
		t.Fatal("UpdateNode failed")
	}

	overrides := reg.ExportNodeOverrides()
	if len(overrides) != 1 {
		t.Fatalf("expected 1 static node override, got %d", len(overrides))
	}

	if err := st.SaveState(PersistedState{
		SavedAtMs:     time.Now().UnixMilli(),
		Nodes:         map[string]metrics.NodePersistedState{},
		NodeOverrides: overrides,
	}); err != nil {
		t.Fatalf("SaveState failed: %v", err)
	}

	loaded, ok, err := st.LoadState()
	if err != nil || !ok || len(loaded.NodeOverrides) != 1 {
		t.Fatalf("LoadState unexpected result: ok=%v err=%v overrides=%+v", ok, err, loaded.NodeOverrides)
	}

	// Restart with identical static config -> override applies cleanly.
	regSame := metrics.NewRegistry([]config.NodeConfig{baseNode}, 1)
	engSame, _ := regSame.Get("static-1")
	if !engSame.ApplySavedOverride(loaded.NodeOverrides["static-1"]) {
		t.Fatal("expected ApplySavedOverride to succeed when base config is unchanged")
	}
	gotCfg := engSame.Config()
	if gotCfg.Name != "GPU-A100-Prod" || gotCfg.URL != "http://10.0.0.2:11435/metrics" || gotCfg.Headers["Authorization"] != "Bearer secret-xyz" {
		t.Fatalf("unexpected restored config: %+v", gotCfg)
	}

	// Restart after operator changed static config file URL -> stale UI override is skipped.
	changedBase := config.NodeConfig{
		ID:   "static-1",
		Name: "10.0.0.1:8000",
		URL:  "http://10.0.0.99:8000/metrics",
	}
	regChanged := metrics.NewRegistry([]config.NodeConfig{changedBase}, 1)
	engChanged, _ := regChanged.Get("static-1")
	if engChanged.ApplySavedOverride(loaded.NodeOverrides["static-1"]) {
		t.Fatal("expected ApplySavedOverride to return false when static config URL changed on disk")
	}
	if engChanged.Config().URL != changedBase.URL {
		t.Fatalf("expected new config file URL %q to win, got %q", changedBase.URL, engChanged.Config().URL)
	}
}
