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
