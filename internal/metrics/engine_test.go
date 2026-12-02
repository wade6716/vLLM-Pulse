package metrics

import (
	"math"
	"strings"
	"testing"
	"time"

	"github.com/wade6716/vllm-pulse/internal/config"
	"github.com/wade6716/vllm-pulse/internal/promparse"
)

func parseSampleText(t *testing.T, text string) []promparse.Sample {
	t.Helper()
	samples, err := promparse.Parse(strings.NewReader(text))
	if err != nil {
		t.Fatalf("parseSampleText failed: %v", err)
	}
	return samples
}

func TestFirstScrapeBaselineZeroing(t *testing.T) {
	eng := NewNodeEngine(config.NodeConfig{ID: "n1", Name: "n1", URL: "http://n1/metrics"}, 6, false)

	s1 := parseSampleText(t, `
vllm:num_requests_running{engine="0",model_name="Qwen3-27B"} 2.0
vllm:kv_cache_usage_perc{engine="0",model_name="Qwen3-27B"} 0.25
vllm:num_preemptions_total{engine="0",model_name="Qwen3-27B"} 7231.0
vllm:num_preemptions_created{engine="0",model_name="Qwen3-27B"} 1794913047.0
vllm:generation_tokens_total{engine="0",model_name="Qwen3-27B"} 500000.0
`)
	pt1, ev1 := eng.Ingest(1794913100000, s1, 10)
	if pt1.DeltaPreemptions != 0 || ev1 != nil {
		t.Fatalf("first scrape must yield deltaPreemptions=0 and nil event, got delta=%v, ev=%v", pt1.DeltaPreemptions, ev1)
	}
	if pt1.TotalPreemptions != 7231.0 {
		t.Fatalf("expected totalPreemptions=7231.0, got %v", pt1.TotalPreemptions)
	}
	if pt1.GenTokPerSec != 0 {
		t.Fatalf("first scrape throughput must be 0, got %v", pt1.GenTokPerSec)
	}

	s2 := parseSampleText(t, `
vllm:num_requests_running{engine="0",model_name="Qwen3-27B"} 3.0
vllm:kv_cache_usage_perc{engine="0",model_name="Qwen3-27B"} 0.30
vllm:num_preemptions_total{engine="0",model_name="Qwen3-27B"} 7233.0
vllm:num_preemptions_created{engine="0",model_name="Qwen3-27B"} 1794913047.0
vllm:generation_tokens_total{engine="0",model_name="Qwen3-27B"} 500200.0
`)
	pt2, ev2 := eng.Ingest(1794913101000, s2, 12)
	if pt2.DeltaPreemptions != 2 || ev2 == nil || ev2.Delta != 2 {
		t.Fatalf("second scrape expected deltaPreemptions=2, got delta=%v, ev=%+v", pt2.DeltaPreemptions, ev2)
	}
	if math.Abs(pt2.GenTokPerSec-100.0) > 0.5 {
		t.Fatalf("expected 200 tokens over 2 ticks (~100 tok/s), got %v", pt2.GenTokPerSec)
	}
}

func TestContainerRestartResetProtection(t *testing.T) {
	eng := NewNodeEngine(config.NodeConfig{ID: "n1", Name: "n1", URL: "http://n1/metrics"}, 6, false)

	// Scrape 1: baseline
	eng.Ingest(1700000000000, parseSampleText(t, `
vllm:num_preemptions_total{engine="0"} 100.0
vllm:num_preemptions_created{engine="0"} 1700000000.0
vllm:generation_tokens_total{engine="0"} 10000.0
`), 5)

	// Scrape 2: normal increment
	pt2, _ := eng.Ingest(1700000001000, parseSampleText(t, `
vllm:num_preemptions_total{engine="0"} 101.0
vllm:num_preemptions_created{engine="0"} 1700000000.0
vllm:generation_tokens_total{engine="0"} 10100.0
`), 5)
	if pt2.DeltaPreemptions != 1 {
		t.Fatalf("expected delta=1 before restart, got %v", pt2.DeltaPreemptions)
	}

	// Case A: Restart detected by curr < prev
	pt3, ev3 := eng.Ingest(1700000002000, parseSampleText(t, `
vllm:num_preemptions_total{engine="0"} 2.0
vllm:num_preemptions_created{engine="0"} 1700000000.0
vllm:generation_tokens_total{engine="0"} 50.0
`), 5)
	if pt3.DeltaPreemptions != 0 || ev3 != nil {
		t.Fatalf("restart (curr < prev) must reset delta to 0, got %v", pt3.DeltaPreemptions)
	}

	// Scrape 4: normal increment after restart
	pt4, ev4 := eng.Ingest(1700000003000, parseSampleText(t, `
vllm:num_preemptions_total{engine="0"} 5.0
vllm:num_preemptions_created{engine="0"} 1700000000.0
vllm:generation_tokens_total{engine="0"} 150.0
`), 5)
	if pt4.DeltaPreemptions != 3 || ev4 == nil || ev4.Delta != 3 {
		t.Fatalf("expected delta=3 after restart recovery, got %v", pt4.DeltaPreemptions)
	}

	// Case B: Restart detected purely by *_created timestamp change even when curr >= prev!
	pt5, ev5 := eng.Ingest(1700000004000, parseSampleText(t, `
vllm:num_preemptions_total{engine="0"} 10.0
vllm:num_preemptions_created{engine="0"} 1700000004.0
vllm:generation_tokens_total{engine="0"} 200.0
`), 5)
	if pt5.DeltaPreemptions != 0 || ev5 != nil {
		t.Fatalf("restart (*_created change) must reset delta to 0, got %v", pt5.DeltaPreemptions)
	}
}

func TestPrefixCacheIdleAndWindowHitRate(t *testing.T) {
	eng := NewNodeEngine(config.NodeConfig{ID: "n1", Name: "n1", URL: "http://n1/metrics"}, 6, false)

	// Scrape 1: baseline -> delta queries == 0 -> idle
	pt1, _ := eng.Ingest(1700000000000, parseSampleText(t, `
vllm:prefix_cache_hits_total{engine="0"} 500
vllm:prefix_cache_queries_total{engine="0"} 1000
`), 5)
	if !pt1.PrefixCacheIdle || pt1.PrefixCacheHitRate != nil {
		t.Fatalf("expected idle prefix cache when Δqueries=0, got idle=%v rate=%v", pt1.PrefixCacheIdle, pt1.PrefixCacheHitRate)
	}

	// Scrape 2: +75 hits / +100 queries -> 75%
	pt2, _ := eng.Ingest(1700000001000, parseSampleText(t, `
vllm:prefix_cache_hits_total{engine="0"} 575
vllm:prefix_cache_queries_total{engine="0"} 1100
`), 5)
	if pt2.PrefixCacheIdle || pt2.PrefixCacheHitRate == nil || math.Abs(*pt2.PrefixCacheHitRate-75.0) > 0.01 {
		t.Fatalf("expected 75%% prefix cache hit rate, got idle=%v rate=%v", pt2.PrefixCacheIdle, pt2.PrefixCacheHitRate)
	}

	// Advance 35s with zero new queries so the 30s window becomes completely idle again.
	pt3, _ := eng.Ingest(1700000036000, parseSampleText(t, `
vllm:prefix_cache_hits_total{engine="0"} 575
vllm:prefix_cache_queries_total{engine="0"} 1100
`), 5)
	if !pt3.PrefixCacheIdle || pt3.PrefixCacheHitRate != nil {
		t.Fatalf("expected idle prefix cache after 30s window expires, got idle=%v rate=%v", pt3.PrefixCacheIdle, pt3.PrefixCacheHitRate)
	}
}

func TestV0FallbacksMultiEngineAndSpecDecode(t *testing.T) {
	eng := NewNodeEngine(config.NodeConfig{ID: "n1", Name: "n1", URL: "http://n1/metrics"}, 6, false)

	base := `
vllm:num_requests_running{engine="0",model_name="V0-Model"} 2
vllm:num_requests_running{engine="1",model_name="V0-Model"} 3
vllm:gpu_cache_usage_perc{engine="0",model_name="V0-Model"} 0.40
vllm:gpu_cache_usage_perc{engine="1",model_name="V0-Model"} 0.60
vllm:gpu_prefix_cache_hits_total{engine="0"} 100
vllm:gpu_prefix_cache_queries_total{engine="0"} 200
vllm:time_per_output_token_seconds_bucket{engine="0",le="0.02"} 10
vllm:time_per_output_token_seconds_bucket{engine="0",le="0.04"} 20
vllm:time_per_output_token_seconds_bucket{engine="0",le="+Inf"} 20
vllm:spec_decode_num_drafts_total{engine="0"} 100
vllm:spec_decode_num_draft_tokens_total{engine="0"} 300
vllm:spec_decode_num_accepted_tokens_total{engine="0"} 200
vllm:spec_decode_num_accepted_tokens_per_pos_total{engine="0",position="0"} 100
vllm:spec_decode_num_accepted_tokens_per_pos_total{engine="0",position="1"} 80
`
	eng.Ingest(1700000000000, parseSampleText(t, base), 8)

	next := `
vllm:num_requests_running{engine="0",model_name="V0-Model"} 2
vllm:num_requests_running{engine="1",model_name="V0-Model"} 3
vllm:gpu_cache_usage_perc{engine="0",model_name="V0-Model"} 0.40
vllm:gpu_cache_usage_perc{engine="1",model_name="V0-Model"} 0.60
vllm:gpu_prefix_cache_hits_total{engine="0"} 140
vllm:gpu_prefix_cache_queries_total{engine="0"} 250
vllm:time_per_output_token_seconds_bucket{engine="0",le="0.02"} 60
vllm:time_per_output_token_seconds_bucket{engine="0",le="0.04"} 120
vllm:time_per_output_token_seconds_bucket{engine="0",le="+Inf"} 120
vllm:spec_decode_num_drafts_total{engine="0"} 200
vllm:spec_decode_num_draft_tokens_total{engine="0"} 600
vllm:spec_decode_num_accepted_tokens_total{engine="0"} 350
vllm:spec_decode_num_accepted_tokens_per_pos_total{engine="0",position="0"} 190
vllm:spec_decode_num_accepted_tokens_per_pos_total{engine="0",position="1"} 140
`
	pt, _ := eng.Ingest(1700000001000, parseSampleText(t, next), 8)

	if pt.Running != 5 {
		t.Fatalf("expected multi-engine running=5, got %v", pt.Running)
	}
	if math.Abs(pt.KvCachePct-50.0) > 0.01 || math.Abs(pt.MaxKvCachePct-60.0) > 0.01 {
		t.Fatalf("expected mean KV=50%% and max KV=60%%, got mean=%v max=%v", pt.KvCachePct, pt.MaxKvCachePct)
	}
	if pt.PrefixCacheHitRate == nil || math.Abs(*pt.PrefixCacheHitRate-80.0) > 0.01 {
		t.Fatalf("expected V0 gpu_prefix_cache hit rate=80%%, got %v", pt.PrefixCacheHitRate)
	}
	// ITL delta buckets: le=0.02 -> 50, le=0.04 -> 100, +Inf -> 100 => P50 = 20ms, P95 = 38ms
	if pt.ItlP50Ms == nil || math.Abs(*pt.ItlP50Ms-20.0) > 0.1 {
		t.Fatalf("expected ITL P50=20ms, got %v", pt.ItlP50Ms)
	}
	if pt.ItlP95Ms == nil || math.Abs(*pt.ItlP95Ms-38.0) > 0.1 {
		t.Fatalf("expected ITL P95=38ms, got %v", pt.ItlP95Ms)
	}
	if pt.SpecDecode == nil || !pt.SpecDecode.Enabled {
		t.Fatalf("expected spec decode enabled")
	}
	// Δdrafts=100, ΔdraftTokens=300, Δaccepted=150 => acceptanceRate=50%, meanLen=1+150/100=2.5
	if math.Abs(pt.SpecDecode.AcceptanceRate-50.0) > 0.01 {
		t.Fatalf("expected spec decode acceptance rate 50%%, got %v", pt.SpecDecode.AcceptanceRate)
	}
	if math.Abs(pt.SpecDecode.MeanAcceptanceLength-2.5) > 0.01 {
		t.Fatalf("expected mean acceptance length 2.5, got %v", pt.SpecDecode.MeanAcceptanceLength)
	}
	if len(pt.SpecDecode.PerPosition) != 2 || math.Abs(pt.SpecDecode.PerPosition[0].AcceptanceRate-90.0) > 0.01 || math.Abs(pt.SpecDecode.PerPosition[1].AcceptanceRate-60.0) > 0.01 {
		t.Fatalf("unexpected per-position rates: %+v", pt.SpecDecode.PerPosition)
	}
}

func TestSnapshotTimeRangeSlicing(t *testing.T) {
	reg := NewRegistry([]config.NodeConfig{{ID: "n1", Name: "n1", URL: "http://n1/metrics"}}, 24)
	eng, ok := reg.Get("n1")
	if !ok {
		t.Fatal("missing n1 engine")
	}

	baseTs := int64(1700000000000)
	// Push 10 minutes (600 seconds) of samples
	for i := 0; i < 600; i++ {
		ts := baseTs + int64(i)*1000
		pre := 0.0
		if i == 100 || i == 580 {
			pre = float64(i)
		}
		eng.Ingest(ts, []promparse.Sample{
			{Name: "vllm:num_requests_running", Labels: map[string]string{"engine": "0"}, Value: 4},
			{Name: "vllm:kv_cache_usage_perc", Labels: map[string]string{"engine": "0"}, Value: 0.4},
			{Name: "vllm:num_preemptions_total", Labels: map[string]string{"engine": "0"}, Value: 10 + pre},
		}, 5)
	}

	snap1m, ok := reg.Snapshot("n1", "1m")
	if !ok || snap1m.Range != "1m" || len(snap1m.Points) != 61 {
		t.Fatalf("expected 1m range with 61 points (0..60s inclusive), got ok=%v range=%s len=%d", ok, snap1m.Range, len(snap1m.Points))
	}
	if len(snap1m.Preemptions) != 1 {
		t.Fatalf("expected only recent preemption event inside 1m window, got %d", len(snap1m.Preemptions))
	}

	snap5m, _ := reg.Snapshot("n1", "5m")
	if snap5m.Range != "5m" || len(snap5m.Points) != 301 {
		t.Fatalf("expected 5m range with 301 points, got range=%s len=%d", snap5m.Range, len(snap5m.Points))
	}

	snap15m, _ := reg.Snapshot("all", "15m")
	if snap15m.Range != "15m" || len(snap15m.Points) != 600 {
		t.Fatalf("expected cluster 15m range with 600 points, got range=%s len=%d", snap15m.Range, len(snap15m.Points))
	}

	snap24h, _ := reg.Snapshot("n1", "24h")
	if snap24h.Range != "24h" || len(snap24h.Points) < 10 {
		t.Fatalf("expected 24h low-freq range >= 10 minute buckets, got range=%s len=%d", snap24h.Range, len(snap24h.Points))
	}

	snap7d, _ := reg.Snapshot("n1", "7d")
	if snap7d.Range != "7d" || len(snap7d.Points) < 10 {
		t.Fatalf("expected 7d range >= 10 points, got range=%s len=%d", snap7d.Range, len(snap7d.Points))
	}

	customSnap, ok := reg.SnapshotCustomRange("n1", baseTs+60*1000, baseTs+180*1000)
	if !ok || customSnap.Range != "custom" || len(customSnap.Points) == 0 {
		t.Fatalf("expected custom range points, got ok=%v len=%d", ok, len(customSnap.Points))
	}
	if len(customSnap.Preemptions) != 1 {
		t.Fatalf("expected 1 preemption inside [60s, 180s] custom window, got %d", len(customSnap.Preemptions))
	}
}

type mockPersistence struct {
	hist map[string][]MetricPoint
	evs  map[string][]PreemptionEvent
}

func (m *mockPersistence) AppendMinutePoint(nodeID string, pt MetricPoint) error {
	m.hist[nodeID] = append(m.hist[nodeID], pt)
	return nil
}

func (m *mockPersistence) AppendPreemption(nodeID string, ev PreemptionEvent) error {
	m.evs[nodeID] = append(m.evs[nodeID], ev)
	return nil
}

func (m *mockPersistence) ReadHistory(nodeID string, fromMs, toMs int64) ([]MetricPoint, error) {
	return filterPointsRange(m.hist[nodeID], fromMs, toMs), nil
}

func (m *mockPersistence) ReadPreemptions(nodeID string, fromMs, toMs int64) ([]PreemptionEvent, error) {
	return filterPreemptionsRange(m.evs[nodeID], fromMs, toMs), nil
}

func TestHydrateAndCustomRangeFromPersistence(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Minute)
	oldTs := now.Add(-48 * time.Hour).UnixMilli()
	recentTs := now.Add(-2 * time.Minute).UnixMilli()

	mp := &mockPersistence{
		hist: map[string][]MetricPoint{
			"n1": {
				{TimestampMs: oldTs, GenTokPerSec: 120, KvCachePct: 35},
			},
		},
		evs: map[string][]PreemptionEvent{
			"n1": {
				{TimestampMs: oldTs, NodeID: "n1", NodeName: "n1", Delta: 3, Total: 10, KvCachePct: 88},
			},
		},
	}

	reg := NewRegistryWithConfig([]config.NodeConfig{{ID: "n1", Name: "n1", URL: "http://n1/metrics"}}, 7*24*time.Hour, 5*time.Second, mp)
	eng, _ := reg.Get("n1")
	eng.Hydrate(&NodePersistedState{
		ID:             "n1",
		ModelName:      "Qwen3-27B",
		HighFreqPoints: []MetricPoint{{TimestampMs: recentTs, GenTokPerSec: 250, KvCachePct: 45}},
	}, now.Add(-15*time.Minute).UnixMilli(), mp.hist["n1"], mp.evs["n1"])

	snap7d, ok := reg.Snapshot("n1", "7d")
	if !ok || len(snap7d.Points) == 0 {
		t.Fatalf("expected hydrated 7d points, got ok=%v len=%d", ok, len(snap7d.Points))
	}

	custom, ok := reg.SnapshotCustomRange("all", oldTs-60000, oldTs+60000)
	if !ok || len(custom.Points) != 1 || len(custom.Preemptions) != 1 {
		t.Fatalf("expected persisted custom range data across restart, got pts=%d evs=%d", len(custom.Points), len(custom.Preemptions))
	}
}

func TestExtendedMetricsAndClusterAggregation(t *testing.T) {
	reg := NewRegistry([]config.NodeConfig{
		{ID: "n1", Name: "node-1", URL: "http://n1/metrics"},
		{ID: "n2", Name: "node-2", URL: "http://n2/metrics"},
	}, 6)
	e1, _ := reg.Get("n1")
	e2, _ := reg.Get("n2")

	scrape1 := `
python_info{implementation="CPython",major="3",minor="12",patchlevel="3",version="3.12.3"} 1.0
python_gc_objects_collected_total{generation="0"} 1000.0
python_gc_objects_uncollectable_total{generation="0"} 0.0
python_gc_collections_total{generation="0"} 100.0
process_resident_memory_bytes 2754494464.0
process_virtual_memory_bytes 27518246912.0
process_start_time_seconds 1794912942.0
process_cpu_seconds_total 9200.0
process_open_fds 146.0
process_max_fds 65535.0
vllm:engine_sleep_state{engine="0",model_name="Qwen3___8-27B-FP8",sleep_state="awake"} 1.0
vllm:engine_sleep_state{engine="0",model_name="Qwen3___8-27B-FP8",sleep_state="weights_offloaded"} 0.0
vllm:engine_sleep_state{engine="0",model_name="Qwen3___8-27B-FP8",sleep_state="discard_all"} 0.0
vllm:cache_config_info{block_size="800",cache_dtype="auto",enable_prefix_caching="True",engine="0",gpu_memory_utilization="0.95",kv_cache_max_concurrency="1.05",kv_cache_size_tokens="275251",kv_offloading_backend="native",num_gpu_blocks="357"} 1.0
vllm:num_requests_running{engine="0",model_name="Qwen3___8-27B-FP8"} 26.0
vllm:num_requests_waiting{engine="0",model_name="Qwen3___8-27B-FP8"} 54.0
vllm:num_requests_waiting_by_reason{engine="0",model_name="Qwen3___8-27B-FP8",reason="capacity"} 54.0
vllm:kv_cache_usage_perc{engine="0",model_name="Qwen3___8-27B-FP8"} 0.90
vllm:num_preemptions_total{engine="0",model_name="Qwen3___8-27B-FP8"} 100.0
vllm:num_preemptions_created{engine="0",model_name="Qwen3___8-27B-FP8"} 1794913047.0
vllm:generation_tokens_total{engine="0",model_name="Qwen3___8-27B-FP8"} 10000.0
vllm:prompt_tokens_total{engine="0",model_name="Qwen3___8-27B-FP8"} 20000.0
vllm:prompt_tokens_by_source_total{engine="0",model_name="Qwen3___8-27B-FP8",source="local_compute"} 12000.0
vllm:prompt_tokens_by_source_total{engine="0",model_name="Qwen3___8-27B-FP8",source="local_cache_hit"} 8000.0
vllm:prompt_tokens_by_source_total{engine="0",model_name="Qwen3___8-27B-FP8",source="external_kv_transfer"} 0.0
vllm:prompt_tokens_cached_total{engine="0",model_name="Qwen3___8-27B-FP8"} 8000.0
vllm:request_success_total{engine="0",finished_reason="stop",model_name="Qwen3___8-27B-FP8"} 100.0
vllm:request_success_total{engine="0",finished_reason="length",model_name="Qwen3___8-27B-FP8"} 5.0
vllm:request_time_per_output_token_seconds_bucket{engine="0",le="0.025",model_name="Qwen3___8-27B-FP8"} 100.0
vllm:request_time_per_output_token_seconds_bucket{engine="0",le="+Inf",model_name="Qwen3___8-27B-FP8"} 100.0
vllm:request_time_per_output_token_seconds_count{engine="0",model_name="Qwen3___8-27B-FP8"} 100.0
vllm:request_time_per_output_token_seconds_sum{engine="0",model_name="Qwen3___8-27B-FP8"} 1.8
vllm:inter_token_latency_seconds_bucket{engine="0",le="0.05",model_name="Qwen3___8-27B-FP8"} 1000.0
vllm:inter_token_latency_seconds_bucket{engine="0",le="+Inf",model_name="Qwen3___8-27B-FP8"} 1000.0
vllm:inter_token_latency_seconds_count{engine="0",model_name="Qwen3___8-27B-FP8"} 1000.0
vllm:inter_token_latency_seconds_sum{engine="0",model_name="Qwen3___8-27B-FP8"} 40.0
vllm:e2e_request_latency_seconds_bucket{engine="0",le="10.0",model_name="Qwen3___8-27B-FP8"} 50.0
vllm:e2e_request_latency_seconds_bucket{engine="0",le="30.0",model_name="Qwen3___8-27B-FP8"} 100.0
vllm:e2e_request_latency_seconds_bucket{engine="0",le="+Inf",model_name="Qwen3___8-27B-FP8"} 100.0
vllm:e2e_request_latency_seconds_count{engine="0",model_name="Qwen3___8-27B-FP8"} 100.0
vllm:e2e_request_latency_seconds_sum{engine="0",model_name="Qwen3___8-27B-FP8"} 1500.0
vllm:request_queue_time_seconds_bucket{engine="0",le="1.0",model_name="Qwen3___8-27B-FP8"} 80.0
vllm:request_queue_time_seconds_bucket{engine="0",le="10.0",model_name="Qwen3___8-27B-FP8"} 100.0
vllm:request_queue_time_seconds_bucket{engine="0",le="+Inf",model_name="Qwen3___8-27B-FP8"} 100.0
vllm:request_queue_time_seconds_count{engine="0",model_name="Qwen3___8-27B-FP8"} 100.0
vllm:request_queue_time_seconds_sum{engine="0",model_name="Qwen3___8-27B-FP8"} 200.0
vllm:request_prefill_time_seconds_bucket{engine="0",le="0.5",model_name="Qwen3___8-27B-FP8"} 100.0
vllm:request_prefill_time_seconds_bucket{engine="0",le="+Inf",model_name="Qwen3___8-27B-FP8"} 100.0
vllm:request_prefill_time_seconds_count{engine="0",model_name="Qwen3___8-27B-FP8"} 100.0
vllm:request_prefill_time_seconds_sum{engine="0",model_name="Qwen3___8-27B-FP8"} 30.0
vllm:request_decode_time_seconds_bucket{engine="0",le="10.0",model_name="Qwen3___8-27B-FP8"} 100.0
vllm:request_decode_time_seconds_bucket{engine="0",le="+Inf",model_name="Qwen3___8-27B-FP8"} 100.0
vllm:request_decode_time_seconds_count{engine="0",model_name="Qwen3___8-27B-FP8"} 100.0
vllm:request_decode_time_seconds_sum{engine="0",model_name="Qwen3___8-27B-FP8"} 800.0
vllm:request_prompt_tokens_bucket{engine="0",le="2000.0",model_name="Qwen3___8-27B-FP8"} 100.0
vllm:request_prompt_tokens_bucket{engine="0",le="+Inf",model_name="Qwen3___8-27B-FP8"} 100.0
vllm:request_prompt_tokens_count{engine="0",model_name="Qwen3___8-27B-FP8"} 100.0
vllm:request_prompt_tokens_sum{engine="0",model_name="Qwen3___8-27B-FP8"} 150000.0
vllm:request_generation_tokens_bucket{engine="0",le="1000.0",model_name="Qwen3___8-27B-FP8"} 100.0
vllm:request_generation_tokens_bucket{engine="0",le="+Inf",model_name="Qwen3___8-27B-FP8"} 100.0
vllm:request_generation_tokens_count{engine="0",model_name="Qwen3___8-27B-FP8"} 100.0
vllm:request_generation_tokens_sum{engine="0",model_name="Qwen3___8-27B-FP8"} 80000.0
vllm:iteration_tokens_total_bucket{engine="0",le="64.0",model_name="Qwen3___8-27B-FP8"} 1000.0
vllm:iteration_tokens_total_bucket{engine="0",le="+Inf",model_name="Qwen3___8-27B-FP8"} 1000.0
vllm:iteration_tokens_total_count{engine="0",model_name="Qwen3___8-27B-FP8"} 1000.0
vllm:iteration_tokens_total_sum{engine="0",model_name="Qwen3___8-27B-FP8"} 50000.0
vllm:tool_call_parser_invocations_total{mode="non_streaming",model_name="Qwen3___8-27B-FP8",outcome="tool_call",request_type="chat_completions"} 10.0
vllm:tool_call_parser_invocations_total{mode="non_streaming",model_name="Qwen3___8-27B-FP8",outcome="no_tool_call",request_type="chat_completions"} 90.0
vllm:estimated_flops_per_gpu_total{engine="0",model_name="Qwen3___8-27B-FP8"} 0.0
http_requests_total{handler="/v1/chat/completions",method="POST",status="2xx"} 100.0
http_requests_created{handler="/v1/chat/completions",method="POST",status="2xx"} 1794913250.0
http_requests_total{handler="none",method="GET",status="4xx"} 2.0
http_requests_created{handler="none",method="GET",status="4xx"} 1794968813.0
http_request_duration_highr_seconds_bucket{le="10.0"} 50.0
http_request_duration_highr_seconds_bucket{le="30.0"} 102.0
http_request_duration_highr_seconds_bucket{le="+Inf"} 102.0
http_request_duration_highr_seconds_count 102.0
http_request_duration_highr_seconds_sum 1500.0
http_request_size_bytes_count{handler="/v1/chat/completions"} 100.0
http_request_size_bytes_sum{handler="/v1/chat/completions"} 100000.0
http_response_size_bytes_count{handler="/v1/chat/completions"} 100.0
http_response_size_bytes_sum{handler="/v1/chat/completions"} 50000.0
`

	scrape2 := `
python_info{implementation="CPython",major="3",minor="12",patchlevel="3",version="3.12.3"} 1.0
python_gc_objects_collected_total{generation="0"} 1200.0
python_gc_objects_uncollectable_total{generation="0"} 0.0
python_gc_collections_total{generation="0"} 106.0
process_resident_memory_bytes 2754494464.0
process_virtual_memory_bytes 27518246912.0
process_start_time_seconds 1794912942.0
process_cpu_seconds_total 9201.5
process_open_fds 148.0
process_max_fds 65535.0
vllm:engine_sleep_state{engine="0",model_name="Qwen3___8-27B-FP8",sleep_state="awake"} 0.0
vllm:engine_sleep_state{engine="0",model_name="Qwen3___8-27B-FP8",sleep_state="weights_offloaded"} 1.0
vllm:engine_sleep_state{engine="0",model_name="Qwen3___8-27B-FP8",sleep_state="discard_all"} 0.0
vllm:cache_config_info{block_size="800",cache_dtype="auto",enable_prefix_caching="True",engine="0",gpu_memory_utilization="0.95",kv_cache_max_concurrency="1.05",kv_cache_size_tokens="275251",kv_offloading_backend="native",num_gpu_blocks="357"} 1.0
vllm:num_requests_running{engine="0",model_name="Qwen3___8-27B-FP8"} 20.0
vllm:num_requests_waiting{engine="0",model_name="Qwen3___8-27B-FP8"} 10.0
vllm:num_requests_waiting_by_reason{engine="0",model_name="Qwen3___8-27B-FP8",reason="capacity"} 10.0
vllm:kv_cache_usage_perc{engine="0",model_name="Qwen3___8-27B-FP8"} 0.50
vllm:num_preemptions_total{engine="0",model_name="Qwen3___8-27B-FP8"} 100.0
vllm:num_preemptions_created{engine="0",model_name="Qwen3___8-27B-FP8"} 1794913047.0
vllm:generation_tokens_total{engine="0",model_name="Qwen3___8-27B-FP8"} 10500.0
vllm:prompt_tokens_total{engine="0",model_name="Qwen3___8-27B-FP8"} 21000.0
vllm:prompt_tokens_by_source_total{engine="0",model_name="Qwen3___8-27B-FP8",source="local_compute"} 12600.0
vllm:prompt_tokens_by_source_total{engine="0",model_name="Qwen3___8-27B-FP8",source="local_cache_hit"} 8400.0
vllm:prompt_tokens_by_source_total{engine="0",model_name="Qwen3___8-27B-FP8",source="external_kv_transfer"} 0.0
vllm:prompt_tokens_cached_total{engine="0",model_name="Qwen3___8-27B-FP8"} 8400.0
vllm:request_success_total{engine="0",finished_reason="stop",model_name="Qwen3___8-27B-FP8"} 103.0
vllm:request_success_total{engine="0",finished_reason="length",model_name="Qwen3___8-27B-FP8"} 6.0
vllm:request_time_per_output_token_seconds_bucket{engine="0",le="0.025",model_name="Qwen3___8-27B-FP8"} 104.0
vllm:request_time_per_output_token_seconds_bucket{engine="0",le="+Inf",model_name="Qwen3___8-27B-FP8"} 104.0
vllm:request_time_per_output_token_seconds_count{engine="0",model_name="Qwen3___8-27B-FP8"} 104.0
vllm:request_time_per_output_token_seconds_sum{engine="0",model_name="Qwen3___8-27B-FP8"} 1.88
vllm:inter_token_latency_seconds_bucket{engine="0",le="0.05",model_name="Qwen3___8-27B-FP8"} 1050.0
vllm:inter_token_latency_seconds_bucket{engine="0",le="+Inf",model_name="Qwen3___8-27B-FP8"} 1050.0
vllm:inter_token_latency_seconds_count{engine="0",model_name="Qwen3___8-27B-FP8"} 1050.0
vllm:inter_token_latency_seconds_sum{engine="0",model_name="Qwen3___8-27B-FP8"} 42.0
vllm:e2e_request_latency_seconds_bucket{engine="0",le="10.0",model_name="Qwen3___8-27B-FP8"} 52.0
vllm:e2e_request_latency_seconds_bucket{engine="0",le="30.0",model_name="Qwen3___8-27B-FP8"} 104.0
vllm:e2e_request_latency_seconds_bucket{engine="0",le="+Inf",model_name="Qwen3___8-27B-FP8"} 104.0
vllm:e2e_request_latency_seconds_count{engine="0",model_name="Qwen3___8-27B-FP8"} 104.0
vllm:e2e_request_latency_seconds_sum{engine="0",model_name="Qwen3___8-27B-FP8"} 1580.0
vllm:request_queue_time_seconds_bucket{engine="0",le="1.0",model_name="Qwen3___8-27B-FP8"} 84.0
vllm:request_queue_time_seconds_bucket{engine="0",le="10.0",model_name="Qwen3___8-27B-FP8"} 104.0
vllm:request_queue_time_seconds_bucket{engine="0",le="+Inf",model_name="Qwen3___8-27B-FP8"} 104.0
vllm:request_queue_time_seconds_count{engine="0",model_name="Qwen3___8-27B-FP8"} 104.0
vllm:request_queue_time_seconds_sum{engine="0",model_name="Qwen3___8-27B-FP8"} 204.0
vllm:request_prefill_time_seconds_bucket{engine="0",le="0.5",model_name="Qwen3___8-27B-FP8"} 104.0
vllm:request_prefill_time_seconds_bucket{engine="0",le="+Inf",model_name="Qwen3___8-27B-FP8"} 104.0
vllm:request_prefill_time_seconds_count{engine="0",model_name="Qwen3___8-27B-FP8"} 104.0
vllm:request_prefill_time_seconds_sum{engine="0",model_name="Qwen3___8-27B-FP8"} 32.0
vllm:request_decode_time_seconds_bucket{engine="0",le="10.0",model_name="Qwen3___8-27B-FP8"} 104.0
vllm:request_decode_time_seconds_bucket{engine="0",le="+Inf",model_name="Qwen3___8-27B-FP8"} 104.0
vllm:request_decode_time_seconds_count{engine="0",model_name="Qwen3___8-27B-FP8"} 104.0
vllm:request_decode_time_seconds_sum{engine="0",model_name="Qwen3___8-27B-FP8"} 840.0
vllm:request_prompt_tokens_bucket{engine="0",le="2000.0",model_name="Qwen3___8-27B-FP8"} 104.0
vllm:request_prompt_tokens_bucket{engine="0",le="+Inf",model_name="Qwen3___8-27B-FP8"} 104.0
vllm:request_prompt_tokens_count{engine="0",model_name="Qwen3___8-27B-FP8"} 104.0
vllm:request_prompt_tokens_sum{engine="0",model_name="Qwen3___8-27B-FP8"} 158000.0
vllm:request_generation_tokens_bucket{engine="0",le="1000.0",model_name="Qwen3___8-27B-FP8"} 104.0
vllm:request_generation_tokens_bucket{engine="0",le="+Inf",model_name="Qwen3___8-27B-FP8"} 104.0
vllm:request_generation_tokens_count{engine="0",model_name="Qwen3___8-27B-FP8"} 104.0
vllm:request_generation_tokens_sum{engine="0",model_name="Qwen3___8-27B-FP8"} 82000.0
vllm:iteration_tokens_total_bucket{engine="0",le="64.0",model_name="Qwen3___8-27B-FP8"} 1020.0
vllm:iteration_tokens_total_bucket{engine="0",le="+Inf",model_name="Qwen3___8-27B-FP8"} 1020.0
vllm:iteration_tokens_total_count{engine="0",model_name="Qwen3___8-27B-FP8"} 1020.0
vllm:iteration_tokens_total_sum{engine="0",model_name="Qwen3___8-27B-FP8"} 51200.0
vllm:tool_call_parser_invocations_total{mode="non_streaming",model_name="Qwen3___8-27B-FP8",outcome="tool_call",request_type="chat_completions"} 11.0
vllm:tool_call_parser_invocations_total{mode="non_streaming",model_name="Qwen3___8-27B-FP8",outcome="no_tool_call",request_type="chat_completions"} 93.0
vllm:estimated_flops_per_gpu_total{engine="0",model_name="Qwen3___8-27B-FP8"} 0.0
http_requests_total{handler="/v1/chat/completions",method="POST",status="2xx"} 104.0
http_requests_created{handler="/v1/chat/completions",method="POST",status="2xx"} 1794913250.0
http_requests_total{handler="none",method="GET",status="4xx"} 3.0
http_requests_created{handler="none",method="GET",status="4xx"} 1794968813.0
http_request_duration_highr_seconds_bucket{le="10.0"} 52.0
http_request_duration_highr_seconds_bucket{le="30.0"} 107.0
http_request_duration_highr_seconds_bucket{le="+Inf"} 107.0
http_request_duration_highr_seconds_count 107.0
http_request_duration_highr_seconds_sum 1580.0
http_request_size_bytes_count{handler="/v1/chat/completions"} 104.0
http_request_size_bytes_sum{handler="/v1/chat/completions"} 104000.0
http_response_size_bytes_count{handler="/v1/chat/completions"} 104.0
http_response_size_bytes_sum{handler="/v1/chat/completions"} 54000.0
`

	// First scrape: all deltas must be zero
	pt1, _ := e1.Ingest(1794913300000, parseSampleText(t, scrape1), 8)
	if pt1.ReqPerSec != 0 || pt1.TpotP50Ms != nil || pt1.E2eP50Ms != nil {
		t.Fatalf("first scrape must baseline deltas to 0/nil, got reqPerSec=%v tpot=%v e2e=%v", pt1.ReqPerSec, pt1.TpotP50Ms, pt1.E2eP50Ms)
	}

	// Second scrape 1s later: deltas populated
	pt2, _ := e1.Ingest(1794913301000, parseSampleText(t, scrape2), 8)
	// elapsed = 2.0s (tick1 + tick2), delta requests = 3 (stop) + 1 (length) = 4 => 2.0 req/s
	if math.Abs(pt2.ReqPerSec-2.0) > 0.05 {
		t.Fatalf("expected ReqPerSec=2.0, got %v", pt2.ReqPerSec)
	}
	if pt2.TpotP50Ms == nil || pt2.ItlP50Ms == nil {
		t.Fatalf("expected both TPOT and ITL P50 populated, got tpot=%v itl=%v", pt2.TpotP50Ms, pt2.ItlP50Ms)
	}
	if pt2.E2eP50Ms == nil || pt2.QueueP50Ms == nil || pt2.PrefillP50Ms == nil || pt2.DecodeP50Ms == nil {
		t.Fatalf("expected all stage quantiles populated, got e2e=%v queue=%v prefill=%v decode=%v", pt2.E2eP50Ms, pt2.QueueP50Ms, pt2.PrefillP50Ms, pt2.DecodeP50Ms)
	}

	s1 := e1.Summary()
	if s1.Ext == nil || s1.Ext.CacheConfig == nil || s1.Ext.CacheConfig.KvCacheSizeTokens != "275251" {
		t.Fatalf("expected cache_config_info kvCacheSizeTokens=275251, got %+v", s1.Ext)
	}
	if s1.Ext.SleepState == nil || s1.Ext.SleepState.State != "sleep_l1" || s1.Ext.SleepState.Awake {
		t.Fatalf("expected sleep_l1 state, got %+v", s1.Ext.SleepState)
	}
	if s1.Ext.Requests == nil || s1.Ext.Requests.Total != 109 || s1.Ext.Requests.Length != 6 {
		t.Fatalf("unexpected request stats: %+v", s1.Ext.Requests)
	}
	if s1.Ext.Workload == nil || s1.Ext.Workload.IterStepsPerSec <= 0 || s1.Ext.Workload.AvgPromptTokens == nil {
		t.Fatalf("unexpected workload stats: %+v", s1.Ext.Workload)
	}
	if s1.Ext.ToolCalls == nil || s1.Ext.ToolCalls.TotalToolCalls != 11 {
		t.Fatalf("unexpected tool calls stats: %+v", s1.Ext.ToolCalls)
	}
	if s1.Ext.Http == nil || s1.Ext.Http.Total2xx != 104 || s1.Ext.Http.Total4xx != 3 {
		t.Fatalf("unexpected http stats: %+v", s1.Ext.Http)
	}
	if s1.Ext.Process == nil || s1.Ext.Process.PythonVersion != "3.12.3" || s1.Ext.Process.OpenFds != 148 {
		t.Fatalf("unexpected process stats: %+v", s1.Ext.Process)
	}

	// Feed second node for cluster aggregation test
	e2.Ingest(1794913300000, parseSampleText(t, scrape1), 6)
	e2.Ingest(1794913301000, parseSampleText(t, scrape2), 6)

	cluster := reg.ClusterSummary()
	if cluster.Ext == nil || cluster.Ext.Requests == nil || cluster.Ext.Process == nil {
		t.Fatalf("expected cluster Ext populated, got %+v", cluster.Ext)
	}
	if cluster.Ext.Requests.Total != 218 {
		t.Fatalf("expected cluster total requests=218, got %v", cluster.Ext.Requests.Total)
	}
	if cluster.Ext.Process.OpenFds != 296 {
		t.Fatalf("expected cluster open FDs=296, got %v", cluster.Ext.Process.OpenFds)
	}
	if pt2.DeltaRequests != 4 || pt2.TotalRequests != 109 {
		t.Fatalf("expected DeltaRequests=4 TotalRequests=109, got delta=%v total=%v", pt2.DeltaRequests, pt2.TotalRequests)
	}
	if cluster.Latest == nil || cluster.Latest.DeltaRequests != 8 || cluster.Latest.TotalRequests != 218 {
		t.Fatalf("expected cluster DeltaRequests=8 TotalRequests=218, got %+v", cluster.Latest)
	}
}

func TestVariableIntervalSlidingWindowMath(t *testing.T) {
	eng := NewNodeEngine(config.NodeConfig{ID: "n1", Name: "n1", URL: "http://n1/metrics"}, 6, false)

	// t=0: baseline
	eng.Ingest(1700000000000, parseSampleText(t, `
vllm:generation_tokens_total{engine="0"} 1000
vllm:request_success_total{engine="0",finished_reason="stop"} 10
`), 5)

	// t=+10s (idle interval): 0 tokens
	ptIdle, _ := eng.Ingest(1700000010000, parseSampleText(t, `
vllm:generation_tokens_total{engine="0"} 1000
vllm:request_success_total{engine="0",finished_reason="stop"} 10
`), 5)
	if eng.LastTickActive() {
		t.Fatalf("expected LastTickActive=false when idle")
	}
	if ptIdle.GenTokPerSec != 0 {
		t.Fatalf("expected GenTokPerSec=0 when idle, got %v", ptIdle.GenTokPerSec)
	}

	// t=+11s (instant wake-up at 1s): +110 tokens over (10s + 1s = 11s) -> 10 tok/s
	ptWake, _ := eng.Ingest(1700000011000, parseSampleText(t, `
vllm:generation_tokens_total{engine="0"} 1110
vllm:request_success_total{engine="0",finished_reason="stop"} 11
`), 5)
	if !eng.LastTickActive() {
		t.Fatalf("expected LastTickActive=true when tokens and requests arrive")
	}
	if math.Abs(ptWake.GenTokPerSec-10.0) > 0.2 {
		t.Fatalf("expected variable-interval GenTokPerSec ~10.0 tok/s (110 / 11s), got %v", ptWake.GenTokPerSec)
	}
}

func TestDiagSnapshotAlertingAndClusterHistoryAggregation(t *testing.T) {
	reg := NewRegistry([]config.NodeConfig{
		{ID: "n1", Name: "node-1", URL: "http://n1/metrics"},
		{ID: "n2", Name: "node-2", URL: "http://n2/metrics"},
	}, 6)
	e1, _ := reg.Get("n1")
	e2, _ := reg.Get("n2")

	base := `
vllm:num_requests_running{engine="0",model_name="M"} 2
vllm:kv_cache_usage_perc{engine="0",model_name="M"} 0.30
vllm:request_success_total{engine="0",finished_reason="stop",model_name="M"} 10
vllm:request_success_total{engine="0",finished_reason="error",model_name="M"} 0
vllm:request_success_total{engine="0",finished_reason="abort",model_name="M"} 0
http_requests_total{handler="/v1/chat/completions",method="POST",status="2xx"} 10
http_requests_total{handler="/v1/chat/completions",method="POST",status="5xx"} 0
process_resident_memory_bytes 1000000
process_open_fds 50
process_max_fds 1024
`
	e1.Ingest(1700000000000, parseSampleText(t, base), 5)
	e2.Ingest(1700000000000, parseSampleText(t, base), 5)

	// Trigger error + 5xx on node 1 and abort spike on node 2
	errTick := `
vllm:num_requests_running{engine="0",model_name="M"} 2
vllm:kv_cache_usage_perc{engine="0",model_name="M"} 0.30
vllm:request_success_total{engine="0",finished_reason="stop",model_name="M"} 12
vllm:request_success_total{engine="0",finished_reason="error",model_name="M"} 2
vllm:request_success_total{engine="0",finished_reason="abort",model_name="M"} 0
http_requests_total{handler="/v1/chat/completions",method="POST",status="2xx"} 12
http_requests_total{handler="/v1/chat/completions",method="POST",status="5xx"} 1
process_resident_memory_bytes 1000000
process_open_fds 50
process_max_fds 1024
`
	abortTick := `
vllm:num_requests_running{engine="0",model_name="M"} 2
vllm:kv_cache_usage_perc{engine="0",model_name="M"} 0.30
vllm:request_success_total{engine="0",finished_reason="stop",model_name="M"} 11
vllm:request_success_total{engine="0",finished_reason="error",model_name="M"} 0
vllm:request_success_total{engine="0",finished_reason="abort",model_name="M"} 4
http_requests_total{handler="/v1/chat/completions",method="POST",status="2xx"} 11
http_requests_total{handler="/v1/chat/completions",method="POST",status="5xx"} 0
process_resident_memory_bytes 2000000
process_open_fds 60
process_max_fds 1024
`
	pt1, _ := e1.Ingest(1700000001000, parseSampleText(t, errTick), 5)
	pt2, _ := e2.Ingest(1700000001000, parseSampleText(t, abortTick), 5)

	if pt1.Diag == nil || pt1.Diag.DeltaError != 2 || pt1.Diag.DeltaHttp5xx != 1 {
		t.Fatalf("expected Diag error=2 and 5xx=1 on n1, got %+v", pt1.Diag)
	}
	if s1 := e1.Summary(); s1.AlertLevel != "critical" {
		t.Fatalf("expected critical alert on n1 due to error/5xx, got %s (%v)", s1.AlertLevel, s1.AlertReasons)
	}
	if pt2.Diag == nil || pt2.Diag.DeltaAbort != 4 {
		t.Fatalf("expected Diag abort=4 on n2, got %+v", pt2.Diag)
	}
	if s2 := e2.Summary(); s2.AlertLevel != "warn" {
		t.Fatalf("expected warn alert on n2 due to abort>=3, got %s (%v)", s2.AlertLevel, s2.AlertReasons)
	}

	clusterSnap, ok := reg.Snapshot("all", "5m")
	if !ok || len(clusterSnap.Points) < 2 {
		t.Fatalf("expected cluster snapshot with >= 2 points, got ok=%v len=%d", ok, len(clusterSnap.Points))
	}
	lastPt := clusterSnap.Points[len(clusterSnap.Points)-1]
	if lastPt.Diag == nil {
		t.Fatalf("expected cluster history point Diag to be populated")
	}
	if lastPt.Diag.DeltaStop != 3 || lastPt.Diag.DeltaError != 2 || lastPt.Diag.DeltaAbort != 4 || lastPt.Diag.DeltaHttp5xx != 1 {
		t.Fatalf("unexpected cluster aggregated Diag deltas: %+v", lastPt.Diag)
	}
	if lastPt.Diag.RssBytes != 3000000 || lastPt.Diag.OpenFds != 110 {
		t.Fatalf("expected cluster additive RSS=3000000 OpenFds=110, got rss=%v fds=%v", lastPt.Diag.RssBytes, lastPt.Diag.OpenFds)
	}
	if clusterSnap.Summary.AlertLevel != "critical" {
		t.Fatalf("expected cluster summary critical alert, got %s (%v)", clusterSnap.Summary.AlertLevel, clusterSnap.Summary.AlertReasons)
	}
}
