package metrics

import (
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/wade6716/vllm-pulse/internal/config"
	"github.com/wade6716/vllm-pulse/internal/promparse"
)

type counterKey struct {
	metric string
	engine string
	extra  string
}

type counterState struct {
	prev    float64
	created float64
}

// NodeEngine ingests raw Prometheus samples for a single vLLM target,
// handles V0/V1 metric compatibility, baseline/restart safety guards,
// sliding-window math, and stores historical snapshots in a DualRingBuffer.
type NodeEngine struct {
	mu         sync.RWMutex
	cfg        config.NodeConfig
	baseCfg    config.NodeConfig
	dynamic    bool
	overridden bool

	ring        *DualRingBuffer
	persistence Persistence

	counters            map[counterKey]counterState
	status              string
	lastError           string
	scrapeDurationMs    int64
	scrapeMode          string
	effectiveIntervalMs int64
	lastTickActive      bool
	modelName           string
	uptimeSec           int64
	hasSpecDecode       bool
	lastPreemptionTs    int64
	totalGenTokens      float64
	totalPromptTokens   float64
	totalPreemptions    float64
	lastIngestMs        int64
	lastAlertLevel      string
	lastAlertReasons    []string
	ext                 *ExtendedMetrics
}

// NewNodeEngine initializes a NodeEngine for the given node configuration.
func NewNodeEngine(cfg config.NodeConfig, retentionHours int, dynamic bool) *NodeEngine {
	return NewNodeEngineWithConfig(cfg, time.Duration(retentionHours)*time.Hour, time.Second, dynamic, nil)
}

func cloneHeaders(h map[string]string) map[string]string {
	if len(h) == 0 {
		return nil
	}
	out := make(map[string]string, len(h))
	for k, v := range h {
		out[k] = v
	}
	return out
}

func hasAuthHeader(h map[string]string) bool {
	for k, v := range h {
		if strings.EqualFold(k, "Authorization") && strings.TrimSpace(v) != "" {
			return true
		}
	}
	return false
}

// NewNodeEngineWithConfig initializes a NodeEngine with exact retention, scrape interval, and optional persistence.
func NewNodeEngineWithConfig(cfg config.NodeConfig, retention time.Duration, interval time.Duration, dynamic bool, persistence Persistence) *NodeEngine {
	cfgCopy := config.NodeConfig{
		ID:      cfg.ID,
		Name:    cfg.Name,
		URL:     cfg.URL,
		Headers: cloneHeaders(cfg.Headers),
	}
	baseCopy := config.NodeConfig{
		ID:      cfg.ID,
		Name:    cfg.Name,
		URL:     cfg.URL,
		Headers: cloneHeaders(cfg.Headers),
	}
	return &NodeEngine{
		cfg:                 cfgCopy,
		baseCfg:             baseCopy,
		dynamic:             dynamic,
		ring:                NewDualRingBufferWithInterval(retention, interval),
		persistence:         persistence,
		counters:            make(map[counterKey]counterState, 64),
		status:              "OFFLINE",
		scrapeMode:          "active",
		effectiveIntervalMs: interval.Milliseconds(),
		lastAlertLevel:      "normal",
	}
}

// Config returns a concurrency-safe copy of the node's current connection config.
func (e *NodeEngine) Config() config.NodeConfig {
	e.mu.RLock()
	defer e.mu.RUnlock()
	return config.NodeConfig{
		ID:      e.cfg.ID,
		Name:    e.cfg.Name,
		URL:     e.cfg.URL,
		Headers: cloneHeaders(e.cfg.Headers),
	}
}

// UpdateConfig updates the node's connection config in-place while keeping node ID and history intact.
// When the target URL changes, counter baselines and transient endpoint metadata are reset to prevent
// false counter/preemption spikes against a different vLLM instance.
func (e *NodeEngine) UpdateConfig(next config.NodeConfig) {
	e.mu.Lock()
	defer e.mu.Unlock()

	next.ID = e.cfg.ID
	next.Headers = cloneHeaders(next.Headers)
	urlChanged := next.URL != e.cfg.URL
	e.cfg = next
	if !e.dynamic {
		e.overridden = true
	}
	e.lastError = ""

	if urlChanged {
		e.counters = make(map[counterKey]counterState, 64)
		e.status = "OFFLINE"
		e.modelName = ""
		e.hasSpecDecode = false
		e.uptimeSec = 0
		e.ext = nil
		e.lastIngestMs = 0
		e.lastTickActive = false
		e.lastAlertLevel = "normal"
		e.lastAlertReasons = nil
	}
}

// ApplySavedOverride restores a persisted runtime edit for a static node when its base static
// configuration has not changed since the override was saved.
func (e *NodeEngine) ApplySavedOverride(ov NodeOverride) bool {
	e.mu.Lock()
	defer e.mu.Unlock()

	if e.dynamic || ov.BaseURL != e.baseCfg.URL || ov.BaseName != e.baseCfg.Name {
		return false
	}
	normalizedURL, _, err := config.ValidateNodeURL(ov.Config.URL)
	if err != nil {
		return false
	}
	name := strings.TrimSpace(ov.Config.Name)
	if name == "" {
		name = e.baseCfg.Name
	}
	e.cfg = config.NodeConfig{
		ID:      e.cfg.ID,
		Name:    name,
		URL:     normalizedURL,
		Headers: cloneHeaders(ov.Config.Headers),
	}
	e.overridden = true
	return true
}

// ExportOverride returns the static-node override record if this static node was edited at runtime.
func (e *NodeEngine) ExportOverride() (NodeOverride, bool) {
	e.mu.RLock()
	defer e.mu.RUnlock()

	if e.dynamic || !e.overridden {
		return NodeOverride{}, false
	}
	return NodeOverride{
		Config: config.NodeConfig{
			ID:      e.cfg.ID,
			Name:    e.cfg.Name,
			URL:     e.cfg.URL,
			Headers: cloneHeaders(e.cfg.Headers),
		},
		BaseName: e.baseCfg.Name,
		BaseURL:  e.baseCfg.URL,
	}, true
}

// SetScrapeState updates the current adaptive polling mode and effective interval for this node.
func (e *NodeEngine) SetScrapeState(mode string, intervalMs int64) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if mode != "" {
		e.scrapeMode = mode
	}
	if intervalMs > 0 {
		e.effectiveIntervalMs = intervalMs
	}
}

// LastTickActive reports whether the most recent scrape observed active or pending work.
func (e *NodeEngine) LastTickActive() bool {
	e.mu.RLock()
	defer e.mu.RUnlock()
	return e.lastTickActive
}

// Ingest processes one scrape of Prometheus samples at timestampMs (epoch ms).
// Returns the computed MetricPoint and an optional PreemptionEvent if deltaPreemptions > 0.
func (e *NodeEngine) Ingest(timestampMs int64, samples []promparse.Sample, scrapeDurationMs int64) (MetricPoint, *PreemptionEvent) {
	e.mu.Lock()
	defer e.mu.Unlock()

	e.status = "ONLINE"
	e.lastError = ""
	e.scrapeDurationMs = scrapeDurationMs

	intervalSec := 1.0
	if e.lastIngestMs > 0 && timestampMs > e.lastIngestMs {
		diff := float64(timestampMs-e.lastIngestMs) / 1000.0
		if diff >= 0.2 && diff <= 120.0 {
			intervalSec = diff
		}
	}
	e.lastIngestMs = timestampMs

	// 1. Collect *_created timestamps per (metricBase, engine/labelSig) and process_start_time_seconds.
	createdMap := make(map[string]map[string]float64)   // canonicalMetric -> engine -> createdSec
	createdExact := make(map[string]map[string]float64) // canonicalMetric -> exactLabelSig -> createdSec
	var processStart float64
	var minPreemptCreated float64

	for _, s := range samples {
		if mName := s.Labels["model_name"]; mName != "" && strings.HasPrefix(s.Name, "vllm:") {
			e.modelName = mName
		}
		if strings.HasPrefix(s.Name, "vllm:spec_decode_") {
			e.hasSpecDecode = true
		}
		if s.Name == "process_start_time_seconds" && !math.IsNaN(s.Value) && s.Value > 0 {
			if processStart == 0 || s.Value < processStart {
				processStart = s.Value
			}
		}
		if strings.HasSuffix(s.Name, "_created") && !math.IsNaN(s.Value) && s.Value > 0 {
			base := strings.TrimSuffix(s.Name, "_created")
			eng := engineLabel(s.Labels)
			if createdMap[base] == nil {
				createdMap[base] = make(map[string]float64)
			}
			if prev, exists := createdMap[base][eng]; !exists || s.Value < prev {
				createdMap[base][eng] = s.Value
			}
			if sig := seriesLabelSig(s.Labels); sig != "" {
				if createdExact[base] == nil {
					createdExact[base] = make(map[string]float64)
				}
				createdExact[base][sig] = s.Value
			}
			if base == "vllm:num_preemptions" {
				if minPreemptCreated == 0 || s.Value < minPreemptCreated {
					minPreemptCreated = s.Value
				}
			}
		}
	}

	nowSec := float64(timestampMs) / 1000.0
	if minPreemptCreated > 0 && nowSec >= minPreemptCreated {
		e.uptimeSec = int64(nowSec - minPreemptCreated)
	} else if processStart > 0 && nowSec >= processStart {
		e.uptimeSec = int64(nowSec - processStart)
	}

	// 2. Aggregate gauges & resolve V0/V1 canonical series.
	var (
		runningSum          float64
		waitingSum          float64
		waitingCapSum       float64
		waitingDefSum       float64
		hasWaitingByReason  bool
		kvPrimary           = make(map[string]float64)
		kvFallback          = make(map[string]float64)
		preemptTotalSum     float64
		preemptDeltaSum     float64
		genTotalSum         float64
		genDeltaSum         float64
		promptTotalSum      float64
		promptDeltaSum      float64
		hasPrimaryPrefixHit bool
		hasPrimaryPrefixQ   bool
		hasPrimaryITL       bool
	)

	// First pass to detect whether primary V1 metrics exist so we don't mix V0 & V1.
	for _, s := range samples {
		switch s.Name {
		case "vllm:prefix_cache_hits_total":
			hasPrimaryPrefixHit = true
		case "vllm:prefix_cache_queries_total":
			hasPrimaryPrefixQ = true
		case "vllm:inter_token_latency_seconds_bucket", "vllm:inter_token_latency_seconds_sum", "vllm:inter_token_latency_seconds_count":
			hasPrimaryITL = true
		}
	}

	prefixHitName := "vllm:gpu_prefix_cache_hits_total"
	if hasPrimaryPrefixHit {
		prefixHitName = "vllm:prefix_cache_hits_total"
	}
	prefixQueryName := "vllm:gpu_prefix_cache_queries_total"
	if hasPrimaryPrefixQ {
		prefixQueryName = "vllm:prefix_cache_queries_total"
	}
	itlBase := "vllm:time_per_output_token_seconds"
	if hasPrimaryITL {
		itlBase = "vllm:inter_token_latency_seconds"
	}
	itlBucketName := itlBase + "_bucket"
	itlSumName := itlBase + "_sum"
	itlCountName := itlBase + "_count"

	var (
		deltaPrefixHits   float64
		deltaPrefixQ      float64
		prefixHitsTotal   float64
		prefixQTotal      float64
		ttftDeltaBuckets  = make(map[float64]float64)
		itlDeltaBuckets   = make(map[float64]float64)
		deltaSpecDrafts   float64
		deltaSpecDraftTok float64
		deltaSpecAccTok   float64
		deltaSpecPerPos   = make(map[int]float64)
		v0SpecAccRate     float64
		hasV0SpecAccRate  bool
		v0SpecEfficiency  float64
		hasV0SpecEff      bool
	)

	// Extended telemetry accumulators for this scrape.
	var (
		hasSleepState    bool
		sleepAwake       float64
		sleepOffloaded   float64
		sleepDiscard     float64
		cacheConfig      *CacheConfigInfo

		hasReqSuccess                                                            bool
		reqStopTotal, reqLengthTotal, reqAbortTotal, reqErrorTotal, reqRepTotal  float64
		deltaReqStop, deltaReqLength, deltaReqAbort, deltaReqError, deltaReqRep  float64

		hasPromptSource                                   bool
		localComputeTotal, localCacheTotal, extKvTotal    float64
		deltaLocalCompute, deltaLocalCache, deltaExtKv    float64
		promptCachedTotal                                 float64
		hasExtPrefix                                      bool
		extPrefixQTotal, extPrefixHitsTotal               float64
		deltaExtPrefixQ, deltaExtPrefixHits               float64
		hasMmCache                                        bool
		mmQTotal, mmHitsTotal                             float64
		deltaMmQ, deltaMmHits                             float64

		tpotDeltaBuckets, e2eDeltaBuckets, queueDeltaBuckets          map[float64]float64
		prefillDeltaBuckets, decodeDeltaBuckets, inferenceDeltaBuckets map[float64]float64
		promptTokDeltaBuckets, genTokDeltaBuckets                     map[float64]float64
		prefillKvDeltaBuckets, iterTokDeltaBuckets, httpDurDeltaBuckets map[float64]float64

		deltaTtftSum, deltaTtftCount, ttftCumSum, ttftCumCount                 float64
		deltaItlSum, deltaItlCount, itlCumSum, itlCumCount                     float64
		deltaTpotSum, deltaTpotCount, tpotCumSum, tpotCumCount                 float64
		deltaE2eSum, deltaE2eCount, e2eCumSum, e2eCumCount                     float64
		deltaQueueSum, deltaQueueCount, queueCumSum, queueCumCount             float64
		deltaPrefillSum, deltaPrefillCount, prefillCumSum, prefillCumCount     float64
		deltaDecodeSum, deltaDecodeCount, decodeCumSum, decodeCumCount         float64
		deltaInferSum, deltaInferCount, inferCumSum, inferCumCount             float64
		deltaPromptHistSum, deltaPromptHistCount, promptHistCumSum, promptHistCumCount float64
		deltaGenHistSum, deltaGenHistCount, genHistCumSum, genHistCumCount             float64
		deltaPrefillKvSum, deltaPrefillKvCount, prefillKvCumSum, prefillKvCumCount     float64
		deltaIterTokSum, deltaIterTokCount, iterTokCumSum, iterTokCumCount             float64
		maxGenCumSum, maxGenCumCount                                           float64
		paramsMaxCumSum, paramsMaxCumCount                                     float64
		paramsNCumSum, paramsNCumCount                                         float64

		hasToolCalls                                                                            bool
		tcStreamHit, tcStreamMiss, tcNonStreamHit, tcNonStreamMiss, deltaToolCalls, deltaToolInv float64

		hasMfu                                                      bool
		mfuFlopsTotal, mfuReadTotal, mfuWriteTotal                  float64
		deltaMfuFlops, deltaMfuRead, deltaMfuWrite                  float64

		hasHttp                                                            bool
		http2xxTotal, http4xxTotal, http5xxTotal                           float64
		deltaHttp2xx, deltaHttp4xx, deltaHttp5xx                           float64
		deltaHttpDurSum, deltaHttpDurCount, httpDurCumSum, httpDurCumCount float64
		deltaHttpReqBytes, httpReqBytesCumSum, httpReqBytesCumCount        float64
		deltaHttpRespBytes, httpRespBytesCumSum, httpRespBytesCumCount     float64
		httpHandlersMap                                                    = make(map[string]*HttpHandlerStat)
		httpHandlerDurSum                                                  = make(map[string]float64)
		httpHandlerDurCnt                                                  = make(map[string]float64)

		hasProcess                                                   bool
		rssBytes, vmsBytes, cpuSecTotal, deltaCpuSec                 float64
		openFds, maxFds                                              float64
		pythonVersion                                                string
		gcCollectionsTotal, deltaGcCollections                       float64
		gcObjectsCollectedTotal, gcUncollectableTotal                float64
	)

	for _, s := range samples {
		if math.IsNaN(s.Value) || math.IsInf(s.Value, 0) {
			continue
		}
		eng := engineLabel(s.Labels)

		switch s.Name {
		case "vllm:num_requests_running":
			runningSum += s.Value
		case "vllm:num_requests_waiting":
			waitingSum += s.Value
		case "vllm:num_requests_waiting_by_reason":
			hasWaitingByReason = true
			switch s.Labels["reason"] {
			case "capacity":
				waitingCapSum += s.Value
			case "deferred":
				waitingDefSum += s.Value
			}
		case "vllm:kv_cache_usage_perc":
			kvPrimary[eng] = s.Value
		case "vllm:gpu_cache_usage_perc":
			kvFallback[eng] = s.Value

		case "vllm:num_preemptions_total":
			created := lookupSeriesCreated(createdExact, createdMap, "vllm:num_preemptions", eng, s.Labels)
			delta := e.updateCounter(counterKey{metric: "preemptions", engine: eng}, s.Value, created)
			preemptDeltaSum += delta
			preemptTotalSum += s.Value

		case "vllm:generation_tokens_total":
			created := lookupSeriesCreated(createdExact, createdMap, "vllm:generation_tokens", eng, s.Labels)
			delta := e.updateCounter(counterKey{metric: "gen_tokens", engine: eng}, s.Value, created)
			genDeltaSum += delta
			genTotalSum += s.Value

		case "vllm:prompt_tokens_total":
			created := lookupSeriesCreated(createdExact, createdMap, "vllm:prompt_tokens", eng, s.Labels)
			delta := e.updateCounter(counterKey{metric: "prompt_tokens", engine: eng}, s.Value, created)
			promptDeltaSum += delta
			promptTotalSum += s.Value

		case prefixHitName:
			created := lookupSeriesCreated(createdExact, createdMap, strings.TrimSuffix(prefixHitName, "_total"), eng, s.Labels)
			delta := e.updateCounter(counterKey{metric: "prefix_hits", engine: eng}, s.Value, created)
			deltaPrefixHits += delta
			prefixHitsTotal += s.Value

		case prefixQueryName:
			created := lookupSeriesCreated(createdExact, createdMap, strings.TrimSuffix(prefixQueryName, "_total"), eng, s.Labels)
			delta := e.updateCounter(counterKey{metric: "prefix_queries", engine: eng}, s.Value, created)
			deltaPrefixQ += delta
			prefixQTotal += s.Value

		case "vllm:time_to_first_token_seconds_bucket":
			le, ok := parseLE(s.Labels["le"])
			if ok {
				created := lookupSeriesCreated(createdExact, createdMap, "vllm:time_to_first_token_seconds", eng, s.Labels)
				delta := e.updateCounter(counterKey{metric: "ttft_bucket", engine: eng, extra: s.Labels["le"]}, s.Value, created)
				if delta > 0 {
					ttftDeltaBuckets[le] += delta
				}
			}
		case "vllm:time_to_first_token_seconds_sum":
			created := lookupSeriesCreated(createdExact, createdMap, "vllm:time_to_first_token_seconds", eng, s.Labels)
			deltaTtftSum += e.updateCounter(counterKey{metric: "ttft_sum", engine: eng}, s.Value, created)
			ttftCumSum += s.Value
		case "vllm:time_to_first_token_seconds_count":
			created := lookupSeriesCreated(createdExact, createdMap, "vllm:time_to_first_token_seconds", eng, s.Labels)
			deltaTtftCount += e.updateCounter(counterKey{metric: "ttft_count", engine: eng}, s.Value, created)
			ttftCumCount += s.Value

		case itlBucketName:
			le, ok := parseLE(s.Labels["le"])
			if ok {
				created := lookupSeriesCreated(createdExact, createdMap, itlBase, eng, s.Labels)
				delta := e.updateCounter(counterKey{metric: "itl_bucket", engine: eng, extra: s.Labels["le"]}, s.Value, created)
				if delta > 0 {
					itlDeltaBuckets[le] += delta
				}
			}
		case itlSumName:
			created := lookupSeriesCreated(createdExact, createdMap, itlBase, eng, s.Labels)
			deltaItlSum += e.updateCounter(counterKey{metric: "itl_sum", engine: eng}, s.Value, created)
			itlCumSum += s.Value
		case itlCountName:
			created := lookupSeriesCreated(createdExact, createdMap, itlBase, eng, s.Labels)
			deltaItlCount += e.updateCounter(counterKey{metric: "itl_count", engine: eng}, s.Value, created)
			itlCumCount += s.Value

		// True per-request TPOT (V1)
		case "vllm:request_time_per_output_token_seconds_bucket":
			if le, ok := parseLE(s.Labels["le"]); ok {
				created := lookupSeriesCreated(createdExact, createdMap, "vllm:request_time_per_output_token_seconds", eng, s.Labels)
				delta := e.updateCounter(counterKey{metric: "tpot_bucket", engine: eng, extra: s.Labels["le"]}, s.Value, created)
				addBucketDelta(&tpotDeltaBuckets, le, delta)
			}
		case "vllm:request_time_per_output_token_seconds_sum":
			created := lookupSeriesCreated(createdExact, createdMap, "vllm:request_time_per_output_token_seconds", eng, s.Labels)
			deltaTpotSum += e.updateCounter(counterKey{metric: "tpot_sum", engine: eng}, s.Value, created)
			tpotCumSum += s.Value
		case "vllm:request_time_per_output_token_seconds_count":
			created := lookupSeriesCreated(createdExact, createdMap, "vllm:request_time_per_output_token_seconds", eng, s.Labels)
			deltaTpotCount += e.updateCounter(counterKey{metric: "tpot_count", engine: eng}, s.Value, created)
			tpotCumCount += s.Value

		// E2E & Pipeline Phase Latencies
		case "vllm:e2e_request_latency_seconds_bucket":
			if le, ok := parseLE(s.Labels["le"]); ok {
				created := lookupSeriesCreated(createdExact, createdMap, "vllm:e2e_request_latency_seconds", eng, s.Labels)
				delta := e.updateCounter(counterKey{metric: "e2e_bucket", engine: eng, extra: s.Labels["le"]}, s.Value, created)
				addBucketDelta(&e2eDeltaBuckets, le, delta)
			}
		case "vllm:e2e_request_latency_seconds_sum":
			created := lookupSeriesCreated(createdExact, createdMap, "vllm:e2e_request_latency_seconds", eng, s.Labels)
			deltaE2eSum += e.updateCounter(counterKey{metric: "e2e_sum", engine: eng}, s.Value, created)
			e2eCumSum += s.Value
		case "vllm:e2e_request_latency_seconds_count":
			created := lookupSeriesCreated(createdExact, createdMap, "vllm:e2e_request_latency_seconds", eng, s.Labels)
			deltaE2eCount += e.updateCounter(counterKey{metric: "e2e_count", engine: eng}, s.Value, created)
			e2eCumCount += s.Value

		case "vllm:request_queue_time_seconds_bucket":
			if le, ok := parseLE(s.Labels["le"]); ok {
				created := lookupSeriesCreated(createdExact, createdMap, "vllm:request_queue_time_seconds", eng, s.Labels)
				delta := e.updateCounter(counterKey{metric: "queue_bucket", engine: eng, extra: s.Labels["le"]}, s.Value, created)
				addBucketDelta(&queueDeltaBuckets, le, delta)
			}
		case "vllm:request_queue_time_seconds_sum":
			created := lookupSeriesCreated(createdExact, createdMap, "vllm:request_queue_time_seconds", eng, s.Labels)
			deltaQueueSum += e.updateCounter(counterKey{metric: "queue_sum", engine: eng}, s.Value, created)
			queueCumSum += s.Value
		case "vllm:request_queue_time_seconds_count":
			created := lookupSeriesCreated(createdExact, createdMap, "vllm:request_queue_time_seconds", eng, s.Labels)
			deltaQueueCount += e.updateCounter(counterKey{metric: "queue_count", engine: eng}, s.Value, created)
			queueCumCount += s.Value

		case "vllm:request_inference_time_seconds_bucket":
			if le, ok := parseLE(s.Labels["le"]); ok {
				created := lookupSeriesCreated(createdExact, createdMap, "vllm:request_inference_time_seconds", eng, s.Labels)
				delta := e.updateCounter(counterKey{metric: "infer_bucket", engine: eng, extra: s.Labels["le"]}, s.Value, created)
				addBucketDelta(&inferenceDeltaBuckets, le, delta)
			}
		case "vllm:request_inference_time_seconds_sum":
			created := lookupSeriesCreated(createdExact, createdMap, "vllm:request_inference_time_seconds", eng, s.Labels)
			deltaInferSum += e.updateCounter(counterKey{metric: "infer_sum", engine: eng}, s.Value, created)
			inferCumSum += s.Value
		case "vllm:request_inference_time_seconds_count":
			created := lookupSeriesCreated(createdExact, createdMap, "vllm:request_inference_time_seconds", eng, s.Labels)
			deltaInferCount += e.updateCounter(counterKey{metric: "infer_count", engine: eng}, s.Value, created)
			inferCumCount += s.Value

		case "vllm:request_prefill_time_seconds_bucket":
			if le, ok := parseLE(s.Labels["le"]); ok {
				created := lookupSeriesCreated(createdExact, createdMap, "vllm:request_prefill_time_seconds", eng, s.Labels)
				delta := e.updateCounter(counterKey{metric: "prefill_bucket", engine: eng, extra: s.Labels["le"]}, s.Value, created)
				addBucketDelta(&prefillDeltaBuckets, le, delta)
			}
		case "vllm:request_prefill_time_seconds_sum":
			created := lookupSeriesCreated(createdExact, createdMap, "vllm:request_prefill_time_seconds", eng, s.Labels)
			deltaPrefillSum += e.updateCounter(counterKey{metric: "prefill_sum", engine: eng}, s.Value, created)
			prefillCumSum += s.Value
		case "vllm:request_prefill_time_seconds_count":
			created := lookupSeriesCreated(createdExact, createdMap, "vllm:request_prefill_time_seconds", eng, s.Labels)
			deltaPrefillCount += e.updateCounter(counterKey{metric: "prefill_count", engine: eng}, s.Value, created)
			prefillCumCount += s.Value

		case "vllm:request_decode_time_seconds_bucket":
			if le, ok := parseLE(s.Labels["le"]); ok {
				created := lookupSeriesCreated(createdExact, createdMap, "vllm:request_decode_time_seconds", eng, s.Labels)
				delta := e.updateCounter(counterKey{metric: "decode_bucket", engine: eng, extra: s.Labels["le"]}, s.Value, created)
				addBucketDelta(&decodeDeltaBuckets, le, delta)
			}
		case "vllm:request_decode_time_seconds_sum":
			created := lookupSeriesCreated(createdExact, createdMap, "vllm:request_decode_time_seconds", eng, s.Labels)
			deltaDecodeSum += e.updateCounter(counterKey{metric: "decode_sum", engine: eng}, s.Value, created)
			decodeCumSum += s.Value
		case "vllm:request_decode_time_seconds_count":
			created := lookupSeriesCreated(createdExact, createdMap, "vllm:request_decode_time_seconds", eng, s.Labels)
			deltaDecodeCount += e.updateCounter(counterKey{metric: "decode_count", engine: eng}, s.Value, created)
			decodeCumCount += s.Value

		// Request finish reasons
		case "vllm:request_success_total":
			hasReqSuccess = true
			reason := s.Labels["finished_reason"]
			created := lookupSeriesCreated(createdExact, createdMap, "vllm:request_success", eng, s.Labels)
			delta := e.updateCounter(counterKey{metric: "req_success", engine: eng, extra: reason}, s.Value, created)
			switch reason {
			case "stop":
				reqStopTotal += s.Value
				deltaReqStop += delta
			case "length":
				reqLengthTotal += s.Value
				deltaReqLength += delta
			case "abort":
				reqAbortTotal += s.Value
				deltaReqAbort += delta
			case "error":
				reqErrorTotal += s.Value
				deltaReqError += delta
			case "repetition":
				reqRepTotal += s.Value
				deltaReqRep += delta
			}

		// Workload & batch distributions
		case "vllm:request_prompt_tokens_bucket":
			if le, ok := parseLE(s.Labels["le"]); ok {
				created := lookupSeriesCreated(createdExact, createdMap, "vllm:request_prompt_tokens", eng, s.Labels)
				delta := e.updateCounter(counterKey{metric: "req_prompt_bucket", engine: eng, extra: s.Labels["le"]}, s.Value, created)
				addBucketDelta(&promptTokDeltaBuckets, le, delta)
			}
		case "vllm:request_prompt_tokens_sum":
			created := lookupSeriesCreated(createdExact, createdMap, "vllm:request_prompt_tokens", eng, s.Labels)
			deltaPromptHistSum += e.updateCounter(counterKey{metric: "req_prompt_sum", engine: eng}, s.Value, created)
			promptHistCumSum += s.Value
		case "vllm:request_prompt_tokens_count":
			created := lookupSeriesCreated(createdExact, createdMap, "vllm:request_prompt_tokens", eng, s.Labels)
			deltaPromptHistCount += e.updateCounter(counterKey{metric: "req_prompt_count", engine: eng}, s.Value, created)
			promptHistCumCount += s.Value

		case "vllm:request_generation_tokens_bucket":
			if le, ok := parseLE(s.Labels["le"]); ok {
				created := lookupSeriesCreated(createdExact, createdMap, "vllm:request_generation_tokens", eng, s.Labels)
				delta := e.updateCounter(counterKey{metric: "req_gen_bucket", engine: eng, extra: s.Labels["le"]}, s.Value, created)
				addBucketDelta(&genTokDeltaBuckets, le, delta)
			}
		case "vllm:request_generation_tokens_sum":
			created := lookupSeriesCreated(createdExact, createdMap, "vllm:request_generation_tokens", eng, s.Labels)
			deltaGenHistSum += e.updateCounter(counterKey{metric: "req_gen_sum", engine: eng}, s.Value, created)
			genHistCumSum += s.Value
		case "vllm:request_generation_tokens_count":
			created := lookupSeriesCreated(createdExact, createdMap, "vllm:request_generation_tokens", eng, s.Labels)
			deltaGenHistCount += e.updateCounter(counterKey{metric: "req_gen_count", engine: eng}, s.Value, created)
			genHistCumCount += s.Value

		case "vllm:request_prefill_kv_computed_tokens_bucket":
			if le, ok := parseLE(s.Labels["le"]); ok {
				created := lookupSeriesCreated(createdExact, createdMap, "vllm:request_prefill_kv_computed_tokens", eng, s.Labels)
				delta := e.updateCounter(counterKey{metric: "prefill_kv_bucket", engine: eng, extra: s.Labels["le"]}, s.Value, created)
				addBucketDelta(&prefillKvDeltaBuckets, le, delta)
			}
		case "vllm:request_prefill_kv_computed_tokens_sum":
			created := lookupSeriesCreated(createdExact, createdMap, "vllm:request_prefill_kv_computed_tokens", eng, s.Labels)
			deltaPrefillKvSum += e.updateCounter(counterKey{metric: "prefill_kv_sum", engine: eng}, s.Value, created)
			prefillKvCumSum += s.Value
		case "vllm:request_prefill_kv_computed_tokens_count":
			created := lookupSeriesCreated(createdExact, createdMap, "vllm:request_prefill_kv_computed_tokens", eng, s.Labels)
			deltaPrefillKvCount += e.updateCounter(counterKey{metric: "prefill_kv_count", engine: eng}, s.Value, created)
			prefillKvCumCount += s.Value

		case "vllm:iteration_tokens_total_bucket":
			if le, ok := parseLE(s.Labels["le"]); ok {
				created := lookupSeriesCreated(createdExact, createdMap, "vllm:iteration_tokens_total", eng, s.Labels)
				delta := e.updateCounter(counterKey{metric: "iter_tok_bucket", engine: eng, extra: s.Labels["le"]}, s.Value, created)
				addBucketDelta(&iterTokDeltaBuckets, le, delta)
			}
		case "vllm:iteration_tokens_total_sum":
			created := lookupSeriesCreated(createdExact, createdMap, "vllm:iteration_tokens_total", eng, s.Labels)
			deltaIterTokSum += e.updateCounter(counterKey{metric: "iter_tok_sum", engine: eng}, s.Value, created)
			iterTokCumSum += s.Value
		case "vllm:iteration_tokens_total_count":
			created := lookupSeriesCreated(createdExact, createdMap, "vllm:iteration_tokens_total", eng, s.Labels)
			deltaIterTokCount += e.updateCounter(counterKey{metric: "iter_tok_count", engine: eng}, s.Value, created)
			iterTokCumCount += s.Value

		case "vllm:request_max_num_generation_tokens_sum":
			maxGenCumSum += s.Value
		case "vllm:request_max_num_generation_tokens_count":
			maxGenCumCount += s.Value
		case "vllm:request_params_max_tokens_sum":
			paramsMaxCumSum += s.Value
		case "vllm:request_params_max_tokens_count":
			paramsMaxCumCount += s.Value
		case "vllm:request_params_n_sum":
			paramsNCumSum += s.Value
		case "vllm:request_params_n_count":
			paramsNCumCount += s.Value

		// Prompt source & extra caches
		case "vllm:prompt_tokens_by_source_total":
			hasPromptSource = true
			src := s.Labels["source"]
			created := lookupSeriesCreated(createdExact, createdMap, "vllm:prompt_tokens_by_source", eng, s.Labels)
			delta := e.updateCounter(counterKey{metric: "prompt_source", engine: eng, extra: src}, s.Value, created)
			switch src {
			case "local_compute":
				localComputeTotal += s.Value
				deltaLocalCompute += delta
			case "local_cache_hit":
				localCacheTotal += s.Value
				deltaLocalCache += delta
			case "external_kv_transfer":
				extKvTotal += s.Value
				deltaExtKv += delta
			}
		case "vllm:prompt_tokens_cached_total":
			hasPromptSource = true
			promptCachedTotal += s.Value

		case "vllm:external_prefix_cache_queries_total":
			hasExtPrefix = true
			created := lookupSeriesCreated(createdExact, createdMap, "vllm:external_prefix_cache_queries", eng, s.Labels)
			deltaExtPrefixQ += e.updateCounter(counterKey{metric: "ext_prefix_q", engine: eng}, s.Value, created)
			extPrefixQTotal += s.Value
		case "vllm:external_prefix_cache_hits_total":
			hasExtPrefix = true
			created := lookupSeriesCreated(createdExact, createdMap, "vllm:external_prefix_cache_hits", eng, s.Labels)
			deltaExtPrefixHits += e.updateCounter(counterKey{metric: "ext_prefix_h", engine: eng}, s.Value, created)
			extPrefixHitsTotal += s.Value

		case "vllm:mm_cache_queries_total":
			hasMmCache = true
			created := lookupSeriesCreated(createdExact, createdMap, "vllm:mm_cache_queries", eng, s.Labels)
			deltaMmQ += e.updateCounter(counterKey{metric: "mm_q", engine: eng}, s.Value, created)
			mmQTotal += s.Value
		case "vllm:mm_cache_hits_total":
			hasMmCache = true
			created := lookupSeriesCreated(createdExact, createdMap, "vllm:mm_cache_hits", eng, s.Labels)
			deltaMmHits += e.updateCounter(counterKey{metric: "mm_h", engine: eng}, s.Value, created)
			mmHitsTotal += s.Value

		// Cache config & sleep state
		case "vllm:cache_config_info":
			cacheConfig = &CacheConfigInfo{
				BlockSize:             cleanOptLabel(s.Labels["block_size"]),
				NumGpuBlocks:          cleanOptLabel(s.Labels["num_gpu_blocks"]),
				KvCacheSizeTokens:     cleanOptLabel(s.Labels["kv_cache_size_tokens"]),
				GpuMemoryUtilization:  cleanOptLabel(s.Labels["gpu_memory_utilization"]),
				CacheDtype:            cleanOptLabel(s.Labels["cache_dtype"]),
				EnablePrefixCaching:   cleanOptLabel(s.Labels["enable_prefix_caching"]),
				KvCacheMaxConcurrency: cleanOptLabel(s.Labels["kv_cache_max_concurrency"]),
				KvOffloadingBackend:   cleanOptLabel(s.Labels["kv_offloading_backend"]),
				MambaBlockSize:        cleanOptLabel(s.Labels["mamba_block_size"]),
				MambaSsmCacheDtype:    cleanOptLabel(s.Labels["mamba_ssm_cache_dtype"]),
				PrefixCachingHashAlgo: cleanOptLabel(s.Labels["prefix_caching_hash_algo"]),
				SlidingWindow:         cleanOptLabel(s.Labels["sliding_window"]),
			}

		case "vllm:engine_sleep_state":
			hasSleepState = true
			switch s.Labels["sleep_state"] {
			case "awake":
				sleepAwake += s.Value
			case "weights_offloaded":
				sleepOffloaded += s.Value
			case "discard_all":
				sleepDiscard += s.Value
			}

		// Spec decode
		case "vllm:spec_decode_num_drafts_total":
			created := lookupSeriesCreated(createdExact, createdMap, "vllm:spec_decode_num_drafts", eng, s.Labels)
			deltaSpecDrafts += e.updateCounter(counterKey{metric: "spec_drafts", engine: eng}, s.Value, created)

		case "vllm:spec_decode_num_draft_tokens_total":
			created := lookupSeriesCreated(createdExact, createdMap, "vllm:spec_decode_num_draft_tokens", eng, s.Labels)
			deltaSpecDraftTok += e.updateCounter(counterKey{metric: "spec_draft_tokens", engine: eng}, s.Value, created)

		case "vllm:spec_decode_num_accepted_tokens_total":
			created := lookupSeriesCreated(createdExact, createdMap, "vllm:spec_decode_num_accepted_tokens", eng, s.Labels)
			deltaSpecAccTok += e.updateCounter(counterKey{metric: "spec_accepted_tokens", engine: eng}, s.Value, created)

		case "vllm:spec_decode_num_accepted_tokens_per_pos_total":
			posStr := s.Labels["position"]
			if posStr == "" {
				posStr = s.Labels["pos"]
			}
			if pos, err := strconv.Atoi(posStr); err == nil && pos >= 0 {
				created := lookupSeriesCreated(createdExact, createdMap, "vllm:spec_decode_num_accepted_tokens_per_pos", eng, s.Labels)
				delta := e.updateCounter(counterKey{metric: "spec_accepted_pos", engine: eng, extra: posStr}, s.Value, created)
				if delta > 0 {
					deltaSpecPerPos[pos] += delta
				}
			}

		case "vllm:spec_decode_draft_acceptance_rate":
			v0SpecAccRate = s.Value
			hasV0SpecAccRate = true

		case "vllm:spec_decode_efficiency":
			v0SpecEfficiency = s.Value
			hasV0SpecEff = true

		// Tool call parser
		case "vllm:tool_call_parser_invocations_total":
			hasToolCalls = true
			mode := s.Labels["mode"]
			outcome := s.Labels["outcome"]
			reqType := s.Labels["request_type"]
			created := lookupSeriesCreated(createdExact, createdMap, "vllm:tool_call_parser_invocations", eng, s.Labels)
			delta := e.updateCounter(counterKey{metric: "tool_inv", engine: eng, extra: mode + "|" + outcome + "|" + reqType}, s.Value, created)
			deltaToolInv += delta
			if outcome == "tool_call" {
				deltaToolCalls += delta
			}
			switch {
			case mode == "streaming" && outcome == "tool_call":
				tcStreamHit += s.Value
			case mode == "streaming" && outcome == "no_tool_call":
				tcStreamMiss += s.Value
			case mode == "non_streaming" && outcome == "tool_call":
				tcNonStreamHit += s.Value
			case mode == "non_streaming" && outcome == "no_tool_call":
				tcNonStreamMiss += s.Value
			}

		// MFU estimates
		case "vllm:estimated_flops_per_gpu_total":
			hasMfu = true
			created := lookupSeriesCreated(createdExact, createdMap, "vllm:estimated_flops_per_gpu", eng, s.Labels)
			deltaMfuFlops += e.updateCounter(counterKey{metric: "mfu_flops", engine: eng}, s.Value, created)
			mfuFlopsTotal += s.Value
		case "vllm:estimated_read_bytes_per_gpu_total":
			hasMfu = true
			created := lookupSeriesCreated(createdExact, createdMap, "vllm:estimated_read_bytes_per_gpu", eng, s.Labels)
			deltaMfuRead += e.updateCounter(counterKey{metric: "mfu_read", engine: eng}, s.Value, created)
			mfuReadTotal += s.Value
		case "vllm:estimated_write_bytes_per_gpu_total":
			hasMfu = true
			created := lookupSeriesCreated(createdExact, createdMap, "vllm:estimated_write_bytes_per_gpu", eng, s.Labels)
			deltaMfuWrite += e.updateCounter(counterKey{metric: "mfu_write", engine: eng}, s.Value, created)
			mfuWriteTotal += s.Value

		// HTTP Gateway metrics
		case "http_requests_total":
			hasHttp = true
			handler := s.Labels["handler"]
			method := s.Labels["method"]
			status := s.Labels["status"]
			keyStr := handler + "|" + method + "|" + status
			created := lookupSeriesCreated(createdExact, createdMap, "http_requests", eng, s.Labels)
			delta := e.updateCounter(counterKey{metric: "http_req", engine: eng, extra: keyStr}, s.Value, created)
			switch {
			case strings.HasPrefix(status, "2"):
				http2xxTotal += s.Value
				deltaHttp2xx += delta
			case strings.HasPrefix(status, "4"):
				http4xxTotal += s.Value
				deltaHttp4xx += delta
			case strings.HasPrefix(status, "5"):
				http5xxTotal += s.Value
				deltaHttp5xx += delta
			}
			if s.Value > 0 {
				hStat := httpHandlersMap[keyStr]
				if hStat == nil {
					hStat = &HttpHandlerStat{Handler: handler, Method: method, Status: status}
					httpHandlersMap[keyStr] = hStat
				}
				hStat.Total += s.Value
			}

		case "http_request_duration_highr_seconds_bucket":
			hasHttp = true
			if le, ok := parseLE(s.Labels["le"]); ok {
				created := lookupSeriesCreated(createdExact, createdMap, "http_request_duration_highr_seconds", eng, s.Labels)
				delta := e.updateCounter(counterKey{metric: "http_dur_bucket", engine: eng, extra: s.Labels["le"]}, s.Value, created)
				addBucketDelta(&httpDurDeltaBuckets, le, delta)
			}
		case "http_request_duration_highr_seconds_sum":
			hasHttp = true
			created := lookupSeriesCreated(createdExact, createdMap, "http_request_duration_highr_seconds", eng, s.Labels)
			deltaHttpDurSum += e.updateCounter(counterKey{metric: "http_dur_sum", engine: eng}, s.Value, created)
			httpDurCumSum += s.Value
		case "http_request_duration_highr_seconds_count":
			hasHttp = true
			created := lookupSeriesCreated(createdExact, createdMap, "http_request_duration_highr_seconds", eng, s.Labels)
			deltaHttpDurCount += e.updateCounter(counterKey{metric: "http_dur_count", engine: eng}, s.Value, created)
			httpDurCumCount += s.Value

		case "http_request_duration_seconds_sum":
			hasHttp = true
			hKey := s.Labels["handler"] + "|" + s.Labels["method"]
			httpHandlerDurSum[hKey] += s.Value
		case "http_request_duration_seconds_count":
			hasHttp = true
			hKey := s.Labels["handler"] + "|" + s.Labels["method"]
			httpHandlerDurCnt[hKey] += s.Value

		case "http_request_size_bytes_sum":
			hasHttp = true
			hKey := s.Labels["handler"]
			created := lookupSeriesCreated(createdExact, createdMap, "http_request_size_bytes", eng, s.Labels)
			deltaHttpReqBytes += e.updateCounter(counterKey{metric: "http_req_bytes", engine: eng, extra: hKey}, s.Value, created)
			httpReqBytesCumSum += s.Value
		case "http_request_size_bytes_count":
			hasHttp = true
			httpReqBytesCumCount += s.Value

		case "http_response_size_bytes_sum":
			hasHttp = true
			hKey := s.Labels["handler"]
			created := lookupSeriesCreated(createdExact, createdMap, "http_response_size_bytes", eng, s.Labels)
			deltaHttpRespBytes += e.updateCounter(counterKey{metric: "http_resp_bytes", engine: eng, extra: hKey}, s.Value, created)
			httpRespBytesCumSum += s.Value
		case "http_response_size_bytes_count":
			hasHttp = true
			httpRespBytesCumCount += s.Value

		// Process & Python runtime
		case "process_resident_memory_bytes":
			hasProcess = true
			rssBytes = s.Value
		case "process_virtual_memory_bytes":
			hasProcess = true
			vmsBytes = s.Value
		case "process_cpu_seconds_total":
			hasProcess = true
			deltaCpuSec += e.updateCounter(counterKey{metric: "proc_cpu", engine: eng}, s.Value, processStart)
			cpuSecTotal = s.Value
		case "process_open_fds":
			hasProcess = true
			openFds = s.Value
		case "process_max_fds":
			hasProcess = true
			maxFds = s.Value
		case "python_info":
			hasProcess = true
			if ver := s.Labels["version"]; ver != "" {
				pythonVersion = ver
			}
		case "python_gc_collections_total":
			hasProcess = true
			gen := s.Labels["generation"]
			deltaGcCollections += e.updateCounter(counterKey{metric: "py_gc_col", engine: eng, extra: gen}, s.Value, processStart)
			gcCollectionsTotal += s.Value
		case "python_gc_objects_collected_total":
			hasProcess = true
			gcObjectsCollectedTotal += s.Value
		case "python_gc_objects_uncollectable_total":
			hasProcess = true
			gcUncollectableTotal += s.Value
		}
	}

	if genTotalSum > 0 || e.totalGenTokens == 0 {
		e.totalGenTokens = genTotalSum
	}
	if promptTotalSum > 0 || e.totalPromptTokens == 0 {
		e.totalPromptTokens = promptTotalSum
	}
	e.totalPreemptions = preemptTotalSum

	kvMean, kvMax := computeKVPct(kvPrimary, kvFallback)

	// 3. Build current tick and compute sliding windows including current tick!
	curTick := rawTick{
		Point: MetricPoint{
			TimestampMs:        timestampMs,
			Running:            round2(runningSum),
			Waiting:            round2(waitingSum),
			WaitingCapacity:    round2(waitingCapSum),
			WaitingDeferred:    round2(waitingDefSum),
			HasWaitingByReason: hasWaitingByReason,
			KvCachePct:         kvMean,
			MaxKvCachePct:      kvMax,
			DeltaPreemptions:   preemptDeltaSum,
			TotalPreemptions:   preemptTotalSum,
		},
		DurationSec:             intervalSec,
		DeltaGenTokens:          genDeltaSum,
		DeltaPromptTokens:       promptDeltaSum,
		DeltaPrefixHits:         deltaPrefixHits,
		DeltaPrefixQueries:      deltaPrefixQ,
		TtftDeltaBuckets:        ttftDeltaBuckets,
		ItlDeltaBuckets:         itlDeltaBuckets,
		DeltaSpecDrafts:         deltaSpecDrafts,
		DeltaSpecDraftTokens:    deltaSpecDraftTok,
		DeltaSpecAcceptedTokens: deltaSpecAccTok,
		DeltaSpecAcceptedPerPos: deltaSpecPerPos,

		DeltaReqStop:            deltaReqStop,
		DeltaReqLength:          deltaReqLength,
		DeltaReqAbort:           deltaReqAbort,
		DeltaReqError:           deltaReqError,
		DeltaReqRepetition:      deltaReqRep,
		DeltaPromptLocalCompute: deltaLocalCompute,
		DeltaPromptLocalCache:   deltaLocalCache,
		DeltaPromptExtKv:        deltaExtKv,
		DeltaExtPrefixHits:      deltaExtPrefixHits,
		DeltaExtPrefixQueries:   deltaExtPrefixQ,
		DeltaMmHits:             deltaMmHits,
		DeltaMmQueries:          deltaMmQ,
		DeltaToolCalls:          deltaToolCalls,
		DeltaToolInvocations:    deltaToolInv,
		DeltaMfuFlops:           deltaMfuFlops,
		DeltaMfuReadBytes:       deltaMfuRead,
		DeltaMfuWriteBytes:      deltaMfuWrite,
		DeltaHttp2xx:            deltaHttp2xx,
		DeltaHttp4xx:            deltaHttp4xx,
		DeltaHttp5xx:            deltaHttp5xx,
		DeltaHttpReqBytes:       deltaHttpReqBytes,
		DeltaHttpRespBytes:      deltaHttpRespBytes,
		DeltaProcessCpuSec:      deltaCpuSec,
		DeltaGcCollections:      deltaGcCollections,

		TpotDeltaBuckets:      tpotDeltaBuckets,
		E2eDeltaBuckets:       e2eDeltaBuckets,
		QueueDeltaBuckets:     queueDeltaBuckets,
		PrefillDeltaBuckets:   prefillDeltaBuckets,
		DecodeDeltaBuckets:    decodeDeltaBuckets,
		InferenceDeltaBuckets: inferenceDeltaBuckets,
		PromptTokDeltaBuckets: promptTokDeltaBuckets,
		GenTokDeltaBuckets:    genTokDeltaBuckets,
		PrefillKvDeltaBuckets: prefillKvDeltaBuckets,
		IterTokDeltaBuckets:   iterTokDeltaBuckets,
		HttpDurDeltaBuckets:   httpDurDeltaBuckets,

		DeltaTtftSum:            deltaTtftSum,
		DeltaTtftCount:          deltaTtftCount,
		DeltaItlSum:             deltaItlSum,
		DeltaItlCount:           deltaItlCount,
		DeltaTpotSum:            deltaTpotSum,
		DeltaTpotCount:          deltaTpotCount,
		DeltaE2eSum:             deltaE2eSum,
		DeltaE2eCount:           deltaE2eCount,
		DeltaQueueSum:           deltaQueueSum,
		DeltaQueueCount:         deltaQueueCount,
		DeltaPrefillSum:         deltaPrefillSum,
		DeltaPrefillCount:       deltaPrefillCount,
		DeltaDecodeSum:          deltaDecodeSum,
		DeltaDecodeCount:        deltaDecodeCount,
		DeltaInferenceSum:       deltaInferSum,
		DeltaInferenceCount:     deltaInferCount,
		DeltaPromptTokHistSum:   deltaPromptHistSum,
		DeltaPromptTokHistCount: deltaPromptHistCount,
		DeltaGenTokHistSum:      deltaGenHistSum,
		DeltaGenTokHistCount:    deltaGenHistCount,
		DeltaPrefillKvSum:       deltaPrefillKvSum,
		DeltaPrefillKvCount:     deltaPrefillKvCount,
		DeltaIterTokSum:         deltaIterTokSum,
		DeltaIterTokCount:       deltaIterTokCount,
		DeltaHttpDurSum:         deltaHttpDurSum,
		DeltaHttpDurCount:       deltaHttpDurCount,
	}

	// Compute 5s throughput window (previous ticks in [now-5000ms, now) + current tick).
	win5 := e.ring.aggregateWindowLocked(timestampMs - 5000)
	total5Gen := win5.GenTokens + curTick.DeltaGenTokens
	total5Prompt := win5.PromptTokens + curTick.DeltaPromptTokens
	elapsed5 := win5.ElapsedSec + intervalSec
	if elapsed5 < 1.0 {
		elapsed5 = 1.0
	}
	curTick.Point.GenTokPerSec = round2(total5Gen / elapsed5)
	curTick.Point.PromptTokPerSec = round2(total5Prompt / elapsed5)

	// Compute 30s sliding window for Prefix Cache, latency quantiles, QPS, and extended telemetry.
	win30 := e.ring.aggregateWindowLocked(timestampMs - 30000)
	elapsed30 := win30.ElapsedSec + intervalSec
	if elapsed30 < 1.0 {
		elapsed30 = 1.0
	}

	sumHits := win30.PrefixHits + deltaPrefixHits
	sumQueries := win30.PrefixQueries + deltaPrefixQ
	if sumQueries <= 0 {
		curTick.Point.PrefixCacheIdle = true
		curTick.Point.PrefixCacheHitRate = nil
	} else {
		rate := clampPct(sumHits / sumQueries * 100.0)
		curTick.Point.PrefixCacheIdle = false
		curTick.Point.PrefixCacheHitRate = &rate
	}

	mergeBucketsInto(win30.TtftBuckets, ttftDeltaBuckets)
	mergeBucketsInto(win30.ItlBuckets, itlDeltaBuckets)
	mergeBucketsInto(win30.TpotBuckets, tpotDeltaBuckets)
	mergeBucketsInto(win30.E2eBuckets, e2eDeltaBuckets)
	mergeBucketsInto(win30.QueueBuckets, queueDeltaBuckets)
	mergeBucketsInto(win30.PrefillBuckets, prefillDeltaBuckets)
	mergeBucketsInto(win30.DecodeBuckets, decodeDeltaBuckets)
	mergeBucketsInto(win30.InferenceBuckets, inferenceDeltaBuckets)
	mergeBucketsInto(win30.PromptTokBuckets, promptTokDeltaBuckets)
	mergeBucketsInto(win30.GenTokBuckets, genTokDeltaBuckets)
	mergeBucketsInto(win30.PrefillKvBuckets, prefillKvDeltaBuckets)
	mergeBucketsInto(win30.IterTokBuckets, iterTokDeltaBuckets)
	mergeBucketsInto(win30.HttpDurBuckets, httpDurDeltaBuckets)

	curTick.Point.TtftP50Ms = HistogramQuantileMs(0.50, win30.TtftBuckets)
	curTick.Point.TtftP95Ms = HistogramQuantileMs(0.95, win30.TtftBuckets)
	curTick.Point.ItlP50Ms = HistogramQuantileMs(0.50, win30.ItlBuckets)
	curTick.Point.ItlP95Ms = HistogramQuantileMs(0.95, win30.ItlBuckets)
	curTick.Point.TpotP50Ms = HistogramQuantileMs(0.50, win30.TpotBuckets)
	curTick.Point.TpotP95Ms = HistogramQuantileMs(0.95, win30.TpotBuckets)
	curTick.Point.E2eP50Ms = HistogramQuantileMs(0.50, win30.E2eBuckets)
	curTick.Point.E2eP95Ms = HistogramQuantileMs(0.95, win30.E2eBuckets)
	curTick.Point.QueueP50Ms = HistogramQuantileMs(0.50, win30.QueueBuckets)
	curTick.Point.QueueP95Ms = HistogramQuantileMs(0.95, win30.QueueBuckets)
	curTick.Point.PrefillP50Ms = HistogramQuantileMs(0.50, win30.PrefillBuckets)
	curTick.Point.PrefillP95Ms = HistogramQuantileMs(0.95, win30.PrefillBuckets)
	curTick.Point.DecodeP50Ms = HistogramQuantileMs(0.50, win30.DecodeBuckets)
	curTick.Point.DecodeP95Ms = HistogramQuantileMs(0.95, win30.DecodeBuckets)
	curTick.Point.InferenceP50Ms = HistogramQuantileMs(0.50, win30.InferenceBuckets)
	curTick.Point.InferenceP95Ms = HistogramQuantileMs(0.95, win30.InferenceBuckets)

	winReqStop := win30.ReqStop + deltaReqStop
	winReqLength := win30.ReqLength + deltaReqLength
	winReqAbort := win30.ReqAbort + deltaReqAbort
	winReqError := win30.ReqError + deltaReqError
	winReqRep := win30.ReqRepetition + deltaReqRep
	winReqTotal := winReqStop + winReqLength + winReqAbort + winReqError + winReqRep
	deltaReqTotal := deltaReqStop + deltaReqLength + deltaReqAbort + deltaReqError + deltaReqRep
	cumReqTotal := reqStopTotal + reqLengthTotal + reqAbortTotal + reqErrorTotal + reqRepTotal
	curTick.Point.ReqPerSec = round2(winReqTotal / elapsed30)
	curTick.Point.DeltaRequests = deltaReqTotal
	curTick.Point.TotalRequests = cumReqTotal
	e.lastTickActive = runningSum > 0 || waitingSum > 0 || genDeltaSum > 0 || promptDeltaSum > 0 || deltaReqTotal > 0 || preemptDeltaSum > 0

	if e.hasSpecDecode {
		win30.SpecDrafts += deltaSpecDrafts
		win30.SpecDraftTokens += deltaSpecDraftTok
		win30.SpecAcceptedTokens += deltaSpecAccTok
		for pos, val := range deltaSpecPerPos {
			win30.SpecAcceptedPerPos[pos] += val
		}
		curTick.Point.SpecDecode = buildSpecDecodeSnapshot(win30, elapsed30, hasV0SpecAccRate, v0SpecAccRate, hasV0SpecEff, v0SpecEfficiency)
	}

	// Build immutable ExtendedMetrics snapshot for this scrape.
	ext := &ExtendedMetrics{
		CacheConfig: cacheConfig,
	}
	if hasSleepState {
		awake := sleepAwake >= 0.5
		offloaded := sleepOffloaded >= 0.5
		discard := sleepDiscard >= 0.5
		st := "awake"
		if !awake {
			switch {
			case discard:
				st = "sleep_l2"
			case offloaded:
				st = "sleep_l1"
			default:
				st = "sleeping"
			}
		}
		ext.SleepState = &EngineSleepState{
			State:            st,
			Awake:            awake,
			WeightsOffloaded: offloaded,
			DiscardAll:       discard,
		}
	}

	if hasReqSuccess {
		ext.Requests = &RequestStats{
			Qps:              curTick.Point.ReqPerSec,
			Total:            reqStopTotal + reqLengthTotal + reqAbortTotal + reqErrorTotal + reqRepTotal,
			Stop:             reqStopTotal,
			Length:           reqLengthTotal,
			Abort:            reqAbortTotal,
			Error:            reqErrorTotal,
			Repetition:       reqRepTotal,
			WindowStop:       winReqStop,
			WindowLength:     winReqLength,
			WindowAbort:      winReqAbort,
			WindowError:      winReqError,
			WindowRepetition: winReqRep,
		}
	}

	if hasPromptSource || hasExtPrefix || hasMmCache || prefixQTotal > 0 {
		cb := &CacheBreakdownStats{
			LocalComputeTotal:          localComputeTotal,
			LocalCacheHitTotal:         localCacheTotal,
			ExternalKvTransferTotal:    extKvTotal,
			PromptCachedTotal:          promptCachedTotal,
			LocalComputeRate:           round2((win30.PromptLocalCompute + deltaLocalCompute) / elapsed30),
			LocalCacheHitRate:          round2((win30.PromptLocalCache + deltaLocalCache) / elapsed30),
			ExternalKvTransferRate:     round2((win30.PromptExtKv + deltaExtKv) / elapsed30),
			PrefixHitsTotal:            prefixHitsTotal,
			PrefixQueriesTotal:         prefixQTotal,
			HasExternalPrefix:          hasExtPrefix,
			ExternalPrefixQueriesTotal: extPrefixQTotal,
			ExternalPrefixHitsTotal:    extPrefixHitsTotal,
			ExternalPrefixHitRate:      pctOrNil(win30.ExtPrefixHits+deltaExtPrefixHits, win30.ExtPrefixQueries+deltaExtPrefixQ),
			HasMmCache:                 hasMmCache,
			MmCacheQueriesTotal:        mmQTotal,
			MmCacheHitsTotal:           mmHitsTotal,
			MmCacheHitRate:             pctOrNil(win30.MmHits+deltaMmHits, win30.MmQueries+deltaMmQ),
		}
		ext.CacheBreakdown = cb
	}

	ext.LatencyDetail = &LatencyDetailStats{
		Ttft:      buildStageStatMs(win30.TtftSum+deltaTtftSum, win30.TtftCount+deltaTtftCount, ttftCumSum, ttftCumCount, curTick.Point.TtftP50Ms, curTick.Point.TtftP95Ms),
		Itl:       buildStageStatMs(win30.ItlSum+deltaItlSum, win30.ItlCount+deltaItlCount, itlCumSum, itlCumCount, curTick.Point.ItlP50Ms, curTick.Point.ItlP95Ms),
		Tpot:      buildStageStatMs(win30.TpotSum+deltaTpotSum, win30.TpotCount+deltaTpotCount, tpotCumSum, tpotCumCount, curTick.Point.TpotP50Ms, curTick.Point.TpotP95Ms),
		E2e:       buildStageStatMs(win30.E2eSum+deltaE2eSum, win30.E2eCount+deltaE2eCount, e2eCumSum, e2eCumCount, curTick.Point.E2eP50Ms, curTick.Point.E2eP95Ms),
		Queue:     buildStageStatMs(win30.QueueSum+deltaQueueSum, win30.QueueCount+deltaQueueCount, queueCumSum, queueCumCount, curTick.Point.QueueP50Ms, curTick.Point.QueueP95Ms),
		Inference: buildStageStatMs(win30.InferenceSum+deltaInferSum, win30.InferenceCount+deltaInferCount, inferCumSum, inferCumCount, curTick.Point.InferenceP50Ms, curTick.Point.InferenceP95Ms),
		Prefill:   buildStageStatMs(win30.PrefillSum+deltaPrefillSum, win30.PrefillCount+deltaPrefillCount, prefillCumSum, prefillCumCount, curTick.Point.PrefillP50Ms, curTick.Point.PrefillP95Ms),
		Decode:    buildStageStatMs(win30.DecodeSum+deltaDecodeSum, win30.DecodeCount+deltaDecodeCount, decodeCumSum, decodeCumCount, curTick.Point.DecodeP50Ms, curTick.Point.DecodeP95Ms),
	}

	if promptHistCumCount > 0 || genHistCumCount > 0 || prefillKvCumCount > 0 || iterTokCumCount > 0 || maxGenCumCount > 0 || paramsMaxCumCount > 0 || paramsNCumCount > 0 {
		iterCnt := win30.IterTokCount + deltaIterTokCount
		ext.Workload = &WorkloadStats{
			AvgPromptTokens:         avgFromSumCount(win30.PromptTokHistSum+deltaPromptHistSum, win30.PromptTokHistCount+deltaPromptHistCount),
			CumAvgPromptTokens:      avgFromSumCount(promptHistCumSum, promptHistCumCount),
			PromptTokensP50:         HistogramQuantileValue(0.50, win30.PromptTokBuckets),
			PromptTokensP95:         HistogramQuantileValue(0.95, win30.PromptTokBuckets),
			AvgGenTokens:            avgFromSumCount(win30.GenTokHistSum+deltaGenHistSum, win30.GenTokHistCount+deltaGenHistCount),
			CumAvgGenTokens:         avgFromSumCount(genHistCumSum, genHistCumCount),
			GenTokensP50:            HistogramQuantileValue(0.50, win30.GenTokBuckets),
			GenTokensP95:            HistogramQuantileValue(0.95, win30.GenTokBuckets),
			AvgPrefillKvComputed:    avgFromSumCount(win30.PrefillKvSum+deltaPrefillKvSum, win30.PrefillKvCount+deltaPrefillKvCount),
			CumAvgPrefillKvComputed: avgFromSumCount(prefillKvCumSum, prefillKvCumCount),
			PrefillKvComputedP50:    HistogramQuantileValue(0.50, win30.PrefillKvBuckets),
			PrefillKvComputedP95:    HistogramQuantileValue(0.95, win30.PrefillKvBuckets),
			AvgIterTokens:           avgFromSumCount(win30.IterTokSum+deltaIterTokSum, iterCnt),
			CumAvgIterTokens:        avgFromSumCount(iterTokCumSum, iterTokCumCount),
			IterTokensP50:           HistogramQuantileValue(0.50, win30.IterTokBuckets),
			IterTokensP95:           HistogramQuantileValue(0.95, win30.IterTokBuckets),
			IterStepsPerSec:         round2(iterCnt / elapsed30),
			AvgMaxGenTokens:         avgFromSumCount(maxGenCumSum, maxGenCumCount),
			AvgParamsMaxTokens:      avgFromSumCount(paramsMaxCumSum, paramsMaxCumCount),
			AvgParamsN:              avgFromSumCount(paramsNCumSum, paramsNCumCount),
		}
	}

	if hasToolCalls {
		totalCalls := tcStreamHit + tcNonStreamHit
		totalInv := totalCalls + tcStreamMiss + tcNonStreamMiss
		ratePct := 0.0
		if totalInv > 0 {
			ratePct = clampPct(totalCalls / totalInv * 100.0)
		}
		ext.ToolCalls = &ToolCallStats{
			StreamingToolCall:      tcStreamHit,
			StreamingNoToolCall:    tcStreamMiss,
			NonStreamingToolCall:   tcNonStreamHit,
			NonStreamingNoToolCall: tcNonStreamMiss,
			TotalInvocations:       totalInv,
			TotalToolCalls:         totalCalls,
			ToolCallRatePct:        ratePct,
			InvocationsPerSec:      round2((win30.ToolInvocations + deltaToolInv) / elapsed30),
		}
	}

	if hasMfu {
		ext.Mfu = &MfuStats{
			HasMetrics:      mfuFlopsTotal > 0 || mfuReadTotal > 0 || mfuWriteTotal > 0,
			TflopsPerGpu:    round2((win30.MfuFlops + deltaMfuFlops) / elapsed30 / 1e12),
			ReadGBPerSec:    round2((win30.MfuReadBytes + deltaMfuRead) / elapsed30 / 1e9),
			WriteGBPerSec:   round2((win30.MfuWriteBytes + deltaMfuWrite) / elapsed30 / 1e9),
			TotalFlops:      mfuFlopsTotal,
			TotalReadBytes:  mfuReadTotal,
			TotalWriteBytes: mfuWriteTotal,
		}
	}

	if hasHttp {
		handlers := make([]HttpHandlerStat, 0, len(httpHandlersMap))
		for _, h := range httpHandlersMap {
			hKey := h.Handler + "|" + h.Method
			if cnt := httpHandlerDurCnt[hKey]; cnt > 0 {
				ms := round2((httpHandlerDurSum[hKey] / cnt) * 1000.0)
				h.AvgDurationMs = &ms
			}
			handlers = append(handlers, *h)
		}
		sort.Slice(handlers, func(i, j int) bool {
			if handlers[i].Total != handlers[j].Total {
				return handlers[i].Total > handlers[j].Total
			}
			return handlers[i].Handler < handlers[j].Handler
		})
		if len(handlers) > 8 {
			handlers = handlers[:8]
		}
		winH2 := win30.Http2xx + deltaHttp2xx
		winH4 := win30.Http4xx + deltaHttp4xx
		winH5 := win30.Http5xx + deltaHttp5xx
		ext.Http = &HttpStats{
			Total2xx:         http2xxTotal,
			Total4xx:         http4xxTotal,
			Total5xx:         http5xxTotal,
			ReqPerSec:        round2((winH2 + winH4 + winH5) / elapsed30),
			Err4xxPerSec:     round2(winH4 / elapsed30),
			Err5xxPerSec:     round2(winH5 / elapsed30),
			DurationP50Ms:    HistogramQuantileMs(0.50, win30.HttpDurBuckets),
			DurationP95Ms:    HistogramQuantileMs(0.95, win30.HttpDurBuckets),
			DurationAvgMs:    avgMsFromSumCount(win30.HttpDurSum+deltaHttpDurSum, win30.HttpDurCount+deltaHttpDurCount),
			DurationCumAvgMs: avgMsFromSumCount(httpDurCumSum, httpDurCumCount),
			ReqBytesPerSec:   round2((win30.HttpReqBytes + deltaHttpReqBytes) / elapsed30),
			RespBytesPerSec:  round2((win30.HttpRespBytes + deltaHttpRespBytes) / elapsed30),
			AvgReqBytes:      avgFromSumCount(httpReqBytesCumSum, httpReqBytesCumCount),
			AvgRespBytes:     avgFromSumCount(httpRespBytesCumSum, httpRespBytesCumCount),
			Handlers:         handlers,
		}
	}

	if hasProcess {
		var cpuPctPtr *float64
		if win30.TickCount > 0 || deltaCpuSec > 0 {
			pct := round2((win30.ProcessCpuSec + deltaCpuSec) / elapsed30 * 100.0)
			cpuPctPtr = &pct
		}
		ext.Process = &ProcessStats{
			RssBytes:                rssBytes,
			VmsBytes:                vmsBytes,
			CpuPercent:              cpuPctPtr,
			CpuSecondsTotal:         round2(cpuSecTotal),
			OpenFds:                 openFds,
			MaxFds:                  maxFds,
			PythonVersion:           pythonVersion,
			GcCollectionsTotal:      gcCollectionsTotal,
			GcCollectionsPerMin:     round2((win30.GcCollections + deltaGcCollections) / elapsed30 * 60.0),
			GcObjectsCollectedTotal: gcObjectsCollectedTotal,
			GcUncollectableTotal:    gcUncollectableTotal,
		}
	}

	e.ext = ext

	// Attach compact per-tick diagnostic snapshot to MetricPoint for historical replay.
	if hasReqSuccess || hasPromptSource || hasToolCalls || hasMfu || hasHttp || hasProcess || ext.Workload != nil {
		d := &DiagSnapshot{
			DeltaStop:            deltaReqStop,
			DeltaLength:          deltaReqLength,
			DeltaAbort:           deltaReqAbort,
			DeltaError:           deltaReqError,
			DeltaRepetition:      deltaReqRep,
			DeltaLocalCompute:    deltaLocalCompute,
			DeltaLocalCacheHit:   deltaLocalCache,
			DeltaExtKvTransfer:   deltaExtKv,
			DeltaToolCalls:       deltaToolCalls,
			DeltaToolInvocations: deltaToolInv,
		}
		if ext.Workload != nil {
			d.AvgPromptTokens = ext.Workload.AvgPromptTokens
			d.PromptTokensP95 = ext.Workload.PromptTokensP95
			d.AvgGenTokens = ext.Workload.AvgGenTokens
			d.GenTokensP95 = ext.Workload.GenTokensP95
			d.AvgPrefillKvComputed = ext.Workload.AvgPrefillKvComputed
			d.AvgIterTokens = ext.Workload.AvgIterTokens
			d.IterStepsPerSec = ext.Workload.IterStepsPerSec
		}
		if ext.Mfu != nil && ext.Mfu.HasMetrics {
			d.MfuTflopsPerGpu = ext.Mfu.TflopsPerGpu
			d.MfuReadGBPerSec = ext.Mfu.ReadGBPerSec
			d.MfuWriteGBPerSec = ext.Mfu.WriteGBPerSec
		}
		if ext.Http != nil {
			d.DeltaHttp2xx = deltaHttp2xx
			d.DeltaHttp4xx = deltaHttp4xx
			d.DeltaHttp5xx = deltaHttp5xx
			d.HttpReqPerSec = ext.Http.ReqPerSec
			d.HttpDurationP50Ms = ext.Http.DurationP50Ms
			d.HttpDurationP95Ms = ext.Http.DurationP95Ms
			d.HttpReqBytesPerSec = ext.Http.ReqBytesPerSec
			d.HttpRespBytesPerSec = ext.Http.RespBytesPerSec
		}
		if ext.Process != nil {
			d.RssBytes = ext.Process.RssBytes
			d.CpuPercent = ext.Process.CpuPercent
			d.OpenFds = ext.Process.OpenFds
			d.MaxFds = ext.Process.MaxFds
			d.GcCollectionsPerMin = ext.Process.GcCollectionsPerMin
		}
		curTick.Point.Diag = d
	}

	var preemptEvent *PreemptionEvent
	if preemptDeltaSum > 0 {
		e.lastPreemptionTs = timestampMs
		preemptEvent = &PreemptionEvent{
			TimestampMs: timestampMs,
			NodeID:      e.cfg.ID,
			NodeName:    e.cfg.Name,
			Delta:       preemptDeltaSum,
			Total:       preemptTotalSum,
			KvCachePct:  kvMean,
		}
	}

	e.lastAlertLevel, e.lastAlertReasons = classifyAlert("ONLINE", curTick.Point)

	// Append directly under e.mu while locking ring.
	completedMin := e.ring.AppendTick(curTick, preemptEvent)
	if e.persistence != nil {
		if completedMin != nil {
			_ = e.persistence.AppendMinutePoint(e.cfg.ID, *completedMin)
		}
		if preemptEvent != nil {
			_ = e.persistence.AppendPreemption(e.cfg.ID, *preemptEvent)
		}
	}

	return curTick.Point, preemptEvent
}

// ExportState returns a snapshot of the node's recent high-freq points and cumulative counters for persistence.
func (e *NodeEngine) ExportState(cutoffMs int64) NodePersistedState {
	e.mu.RLock()
	defer e.mu.RUnlock()

	var recent []MetricPoint
	for _, pt := range e.ring.HighFreqPoints() {
		if pt.TimestampMs >= cutoffMs {
			recent = append(recent, pt)
		}
	}

	return NodePersistedState{
		ID:                e.cfg.ID,
		ModelName:         e.modelName,
		HasSpecDecode:     e.hasSpecDecode,
		TotalGenTokens:    e.totalGenTokens,
		TotalPromptTokens: e.totalPromptTokens,
		TotalPreemptions:  e.totalPreemptions,
		LastPreemptionTs:  e.lastPreemptionTs,
		UptimeSec:         e.uptimeSec,
		HighFreqPoints:    recent,
	}
}

// FlushCurrentMinute persists any in-progress minute bucket on graceful shutdown.
func (e *NodeEngine) FlushCurrentMinute() {
	e.mu.RLock()
	p := e.persistence
	id := e.cfg.ID
	ring := e.ring
	e.mu.RUnlock()

	if p == nil {
		return
	}
	if pt := ring.CurrentMinuteSnapshot(); pt != nil {
		_ = p.AppendMinutePoint(id, *pt)
	}
}

// Hydrate restores persisted metadata, high-frequency points, minute history, and preemption events.
func (e *NodeEngine) Hydrate(st *NodePersistedState, highCutoffMs int64, lowPts []MetricPoint, preemptions []PreemptionEvent) {
	e.mu.Lock()
	defer e.mu.Unlock()

	var validHigh []MetricPoint
	if st != nil {
		if st.ModelName != "" {
			e.modelName = st.ModelName
		}
		e.hasSpecDecode = st.HasSpecDecode
		e.totalGenTokens = st.TotalGenTokens
		e.totalPromptTokens = st.TotalPromptTokens
		e.totalPreemptions = st.TotalPreemptions
		e.lastPreemptionTs = st.LastPreemptionTs
		e.uptimeSec = st.UptimeSec
		for _, pt := range st.HighFreqPoints {
			if pt.TimestampMs >= highCutoffMs {
				validHigh = append(validHigh, pt)
			}
		}
	}
	e.ring.Hydrate(validHigh, lowPts, preemptions)
}

// MarkOffline records a failed scrape attempt without blocking other nodes.
func (e *NodeEngine) MarkOffline(timestampMs int64, scrapeDurationMs int64, errMsg string) {
	e.mu.Lock()
	defer e.mu.Unlock()

	e.status = "OFFLINE"
	e.scrapeDurationMs = scrapeDurationMs
	e.lastError = errMsg
	e.lastTickActive = false
	e.lastAlertLevel = "critical"
	e.lastAlertReasons = []string{"node offline"}
}

// Summary returns a snapshot of the node's current metadata and latest MetricPoint.
func (e *NodeEngine) Summary() NodeSummary {
	e.mu.RLock()
	defer e.mu.RUnlock()

	var latestPtr *MetricPoint
	if tick, ok := e.ring.LatestTick(); ok {
		pt := tick.Point
		latestPtr = &pt
	}

	reasons := make([]string, len(e.lastAlertReasons))
	copy(reasons, e.lastAlertReasons)

	model := e.modelName
	if model == "" {
		model = "unknown"
	}

	return NodeSummary{
		ID:                  e.cfg.ID,
		Name:                e.cfg.Name,
		URL:                 e.cfg.URL,
		ModelName:           model,
		Status:              e.status,
		ScrapeDurationMs:    e.scrapeDurationMs,
		ScrapeMode:          e.scrapeMode,
		EffectiveIntervalMs: e.effectiveIntervalMs,
		UptimeSec:           e.uptimeSec,
		LastError:         e.lastError,
		HasSpecDecode:     e.hasSpecDecode,
		Dynamic:           e.dynamic,
		HasAuth:           hasAuthHeader(e.cfg.Headers),
		AlertLevel:        e.lastAlertLevel,
		AlertReasons:      reasons,
		LastPreemptionTs:  e.lastPreemptionTs,
		TotalGenTokens:    e.totalGenTokens,
		TotalPromptTokens: e.totalPromptTokens,
		Latest:            latestPtr,
		Ext:               e.ext,
	}
}

// updateCounter implements the two mandatory safety guards:
// 1. First observation sets baseline and returns delta = 0.
// 2. Restart detection (curr < prev OR *_created timestamp changed) resets baseline and returns delta = 0.
func (e *NodeEngine) updateCounter(key counterKey, curr float64, created float64) float64 {
	st, exists := e.counters[key]
	if !exists {
		e.counters[key] = counterState{prev: curr, created: created}
		return 0
	}
	if curr < st.prev || (created > 0 && st.created > 0 && created != st.created) {
		e.counters[key] = counterState{prev: curr, created: created}
		return 0
	}
	delta := curr - st.prev
	st.prev = curr
	if created > 0 {
		st.created = created
	}
	e.counters[key] = st
	return delta
}

func engineLabel(labels map[string]string) string {
	if eng, ok := labels["engine"]; ok && eng != "" {
		return eng
	}
	return "0"
}

func lookupCreated(createdMap map[string]map[string]float64, base, engine string) float64 {
	if m, ok := createdMap[base]; ok {
		if v, ok := m[engine]; ok {
			return v
		}
	}
	return 0
}

func seriesLabelSig(labels map[string]string) string {
	if len(labels) == 0 {
		return ""
	}
	keys := make([]string, 0, len(labels))
	for k := range labels {
		if k == "le" || k == "model_name" {
			continue
		}
		keys = append(keys, k)
	}
	if len(keys) == 0 {
		return ""
	}
	sort.Strings(keys)
	var b strings.Builder
	for i, k := range keys {
		if i > 0 {
			b.WriteByte('|')
		}
		b.WriteString(k)
		b.WriteByte('=')
		b.WriteString(labels[k])
	}
	return b.String()
}

func lookupSeriesCreated(createdExact, createdMap map[string]map[string]float64, base, engine string, labels map[string]string) float64 {
	if m, ok := createdExact[base]; ok {
		if sig := seriesLabelSig(labels); sig != "" {
			if v, ok := m[sig]; ok {
				return v
			}
		}
	}
	return lookupCreated(createdMap, base, engine)
}

func addBucketDelta(m *map[float64]float64, le, delta float64) {
	if delta <= 0 {
		return
	}
	if *m == nil {
		*m = make(map[float64]float64, 16)
	}
	(*m)[le] += delta
}

func cleanOptLabel(v string) string {
	if v == "" || v == "None" {
		return ""
	}
	return v
}

func avgFromSumCount(sum, count float64) *float64 {
	if count <= 0 || math.IsNaN(sum) || math.IsInf(sum, 0) {
		return nil
	}
	v := round2(sum / count)
	return &v
}

func avgMsFromSumCount(sumSec, count float64) *float64 {
	if count <= 0 || math.IsNaN(sumSec) || math.IsInf(sumSec, 0) {
		return nil
	}
	v := round2((sumSec / count) * 1000.0)
	return &v
}

func pctOrNil(hits, queries float64) *float64 {
	if queries <= 0 {
		return nil
	}
	v := clampPct(hits / queries * 100.0)
	return &v
}

func buildStageStatMs(winSum, winCount, cumSum, cumCount float64, p50Ms, p95Ms *float64) *LatencyStageStat {
	winAvg := avgMsFromSumCount(winSum, winCount)
	cumAvg := avgMsFromSumCount(cumSum, cumCount)
	if winAvg == nil && cumAvg == nil && p50Ms == nil && p95Ms == nil {
		return nil
	}
	return &LatencyStageStat{
		WindowAvgMs: winAvg,
		CumAvgMs:    cumAvg,
		P50Ms:       p50Ms,
		P95Ms:       p95Ms,
	}
}

func parseLE(raw string) (float64, bool) {
	if raw == "" {
		return 0, false
	}
	if strings.EqualFold(raw, "+Inf") || strings.EqualFold(raw, "inf") {
		return math.Inf(1), true
	}
	v, err := strconv.ParseFloat(raw, 64)
	if err != nil || math.IsNaN(v) {
		return 0, false
	}
	return v, true
}

func computeKVPct(primary, fallback map[string]float64) (meanPct float64, maxPct float64) {
	src := primary
	if len(src) == 0 {
		src = fallback
	}
	if len(src) == 0 {
		return 0, 0
	}
	sum := 0.0
	maxVal := 0.0
	for _, v := range src {
		pct := clampPct(v * 100.0)
		sum += pct
		if pct > maxVal {
			maxVal = pct
		}
	}
	return round2(sum / float64(len(src))), round2(maxVal)
}

func buildSpecDecodeSnapshot(win WindowStats, elapsedSec float64, hasV0Acc bool, v0Acc float64, hasV0Eff bool, v0Eff float64) *SpecDecodeSnapshot {
	snap := &SpecDecodeSnapshot{
		Enabled:              true,
		MeanAcceptanceLength: 1.0,
		DraftTokensPerSec:    round2(win.SpecDraftTokens / elapsedSec),
		AcceptedTokensPerSec: round2(win.SpecAcceptedTokens / elapsedSec),
	}

	if win.SpecDraftTokens > 0 {
		snap.AcceptanceRate = clampPct(win.SpecAcceptedTokens / win.SpecDraftTokens * 100.0)
	} else if hasV0Acc {
		rate := v0Acc
		if rate <= 1.0 {
			rate *= 100.0
		}
		snap.AcceptanceRate = clampPct(rate)
	}

	if win.SpecDrafts > 0 {
		snap.MeanAcceptanceLength = round2(1.0 + win.SpecAcceptedTokens/win.SpecDrafts)
	} else if hasV0Eff {
		snap.MeanAcceptanceLength = round2(1.0 + v0Eff)
	}

	if len(win.SpecAcceptedPerPos) > 0 && win.SpecDrafts > 0 {
		positions := make([]int, 0, len(win.SpecAcceptedPerPos))
		for pos := range win.SpecAcceptedPerPos {
			positions = append(positions, pos)
		}
		sort.Ints(positions)
		snap.PerPosition = make([]SpecDecodePosRate, 0, len(positions))
		for _, pos := range positions {
			rate := clampPct(win.SpecAcceptedPerPos[pos] / win.SpecDrafts * 100.0)
			snap.PerPosition = append(snap.PerPosition, SpecDecodePosRate{
				Position:       pos,
				AcceptanceRate: rate,
			})
		}
	}

	return snap
}

func classifyAlert(status string, pt MetricPoint) (string, []string) {
	if status == "OFFLINE" {
		return "critical", []string{"node offline"}
	}
	reasons := make([]string, 0, 3)
	level := "normal"

	if pt.DeltaPreemptions > 0 {
		level = "critical"
		reasons = append(reasons, fmt.Sprintf("preemption +%g", pt.DeltaPreemptions))
	}
	if pt.KvCachePct >= 85 || pt.MaxKvCachePct >= 85 {
		level = "critical"
		reasons = append(reasons, fmt.Sprintf("KV %.1f%% >= 85%%", math.Max(pt.KvCachePct, pt.MaxKvCachePct)))
	} else if pt.KvCachePct >= 70 || pt.MaxKvCachePct >= 70 {
		if level != "critical" {
			level = "warn"
		}
		reasons = append(reasons, fmt.Sprintf("KV %.1f%% >= 70%%", math.Max(pt.KvCachePct, pt.MaxKvCachePct)))
	}

	if pt.WaitingCapacity > 0 {
		if level != "critical" {
			level = "warn"
		}
		reasons = append(reasons, fmt.Sprintf("waiting(capacity)=%.0f", pt.WaitingCapacity))
	}

	if pt.Diag != nil {
		if pt.Diag.DeltaError > 0 {
			level = "critical"
			reasons = append(reasons, fmt.Sprintf("req error +%g", pt.Diag.DeltaError))
		}
		if pt.Diag.DeltaHttp5xx > 0 {
			level = "critical"
			reasons = append(reasons, fmt.Sprintf("HTTP 5xx +%g", pt.Diag.DeltaHttp5xx))
		}
		if pt.Diag.DeltaAbort >= 3 {
			if level != "critical" {
				level = "warn"
			}
			reasons = append(reasons, fmt.Sprintf("req abort +%g", pt.Diag.DeltaAbort))
		}
	}
	return level, reasons
}

// Registry coordinates all monitored NodeEngines and provides cluster-wide snapshots.
type Registry struct {
	mu             sync.RWMutex
	retention      time.Duration
	scrapeInterval time.Duration
	persistence    Persistence
	engines        map[string]*NodeEngine
	order          []string
}

// NewRegistry creates a Registry initialized with the configured nodes.
func NewRegistry(nodes []config.NodeConfig, retentionHours int) *Registry {
	return NewRegistryWithConfig(nodes, time.Duration(retentionHours)*time.Hour, time.Second, nil)
}

// NewRegistryWithConfig creates a Registry with exact retention, scrape interval, and optional persistence.
func NewRegistryWithConfig(nodes []config.NodeConfig, retention time.Duration, interval time.Duration, persistence Persistence) *Registry {
	if retention <= 0 {
		retention = config.DefaultRetention
	}
	if interval <= 0 {
		interval = time.Second
	}
	reg := &Registry{
		retention:      retention,
		scrapeInterval: interval,
		persistence:    persistence,
		engines:        make(map[string]*NodeEngine, len(nodes)),
		order:          make([]string, 0, len(nodes)),
	}
	for _, n := range nodes {
		reg.engines[n.ID] = NewNodeEngineWithConfig(n, retention, interval, false, persistence)
		reg.order = append(reg.order, n.ID)
	}
	return reg
}

// AddNode registers a new node engine at runtime and returns it.
func (r *Registry) AddNode(cfg config.NodeConfig, dynamic bool) (*NodeEngine, error) {
	r.mu.Lock()
	defer r.mu.Unlock()

	if _, exists := r.engines[cfg.ID]; exists {
		return nil, fmt.Errorf("node %q already exists", cfg.ID)
	}
	eng := NewNodeEngineWithConfig(cfg, r.retention, r.scrapeInterval, dynamic, r.persistence)
	r.engines[cfg.ID] = eng
	r.order = append(r.order, cfg.ID)
	return eng, nil
}

// ExportStates returns per-node persisted state (including recent 15m points) and dynamic node configs.
func (r *Registry) ExportStates(highCutoffMs int64) (map[string]NodePersistedState, []config.NodeConfig) {
	r.mu.RLock()
	engines := make([]*NodeEngine, 0, len(r.order))
	for _, id := range r.order {
		if e, ok := r.engines[id]; ok {
			engines = append(engines, e)
		}
	}
	r.mu.RUnlock()

	states := make(map[string]NodePersistedState, len(engines))
	var dyn []config.NodeConfig
	for _, e := range engines {
		cfg := e.Config()
		states[cfg.ID] = e.ExportState(highCutoffMs)
		if e.dynamic {
			dyn = append(dyn, cfg)
		}
	}
	return states, dyn
}

// GetConfig returns a copy of the connection configuration for id.
func (r *Registry) GetConfig(id string) (config.NodeConfig, bool) {
	eng, ok := r.Get(id)
	if !ok {
		return config.NodeConfig{}, false
	}
	return eng.Config(), true
}

// UpdateNode updates an existing node's connection config in-place and returns its updated summary.
func (r *Registry) UpdateNode(id string, next config.NodeConfig) (NodeSummary, bool) {
	eng, ok := r.Get(id)
	if !ok {
		return NodeSummary{}, false
	}
	eng.UpdateConfig(next)
	return eng.Summary(), true
}

// NodeConfigs returns the current connection configs of all registered nodes in order.
func (r *Registry) NodeConfigs() []config.NodeConfig {
	r.mu.RLock()
	engines := make([]*NodeEngine, 0, len(r.order))
	for _, id := range r.order {
		if e, ok := r.engines[id]; ok {
			engines = append(engines, e)
		}
	}
	r.mu.RUnlock()

	out := make([]config.NodeConfig, 0, len(engines))
	for _, e := range engines {
		out = append(out, e.Config())
	}
	return out
}

// ExportNodeOverrides returns runtime UI overrides made to static nodes for state.json persistence.
func (r *Registry) ExportNodeOverrides() map[string]NodeOverride {
	r.mu.RLock()
	engines := make([]*NodeEngine, 0, len(r.order))
	for _, id := range r.order {
		if e, ok := r.engines[id]; ok {
			engines = append(engines, e)
		}
	}
	r.mu.RUnlock()

	var overrides map[string]NodeOverride
	for _, e := range engines {
		if ov, ok := e.ExportOverride(); ok {
			if overrides == nil {
				overrides = make(map[string]NodeOverride)
			}
			overrides[ov.Config.ID] = ov
		}
	}
	return overrides
}

// FlushAll persists any in-progress minute buckets across all registered nodes.
func (r *Registry) FlushAll() {
	r.mu.RLock()
	engines := make([]*NodeEngine, 0, len(r.order))
	for _, id := range r.order {
		if e, ok := r.engines[id]; ok {
			engines = append(engines, e)
		}
	}
	r.mu.RUnlock()

	for _, e := range engines {
		e.FlushCurrentMinute()
	}
}

// RemoveNode removes a dynamically added node engine.
func (r *Registry) RemoveNode(id string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()

	if _, exists := r.engines[id]; !exists {
		return false
	}
	delete(r.engines, id)
	next := make([]string, 0, len(r.order)-1)
	for _, oid := range r.order {
		if oid != id {
			next = append(next, oid)
		}
	}
	r.order = next
	return true
}

// Get returns the NodeEngine for id.
func (r *Registry) Get(id string) (*NodeEngine, bool) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	eng, ok := r.engines[id]
	return eng, ok
}

// ListSummaries returns summaries for all nodes in registration order.
func (r *Registry) ListSummaries() []NodeSummary {
	r.mu.RLock()
	engines := make([]*NodeEngine, 0, len(r.order))
	for _, id := range r.order {
		if e, ok := r.engines[id]; ok {
			engines = append(engines, e)
		}
	}
	r.mu.RUnlock()

	out := make([]NodeSummary, 0, len(engines))
	for _, e := range engines {
		out = append(out, e.Summary())
	}
	return out
}

// ClusterSummary computes the aggregated summary across all nodes.
func (r *Registry) ClusterSummary() NodeSummary {
	summaries := r.ListSummaries()

	r.mu.RLock()
	engines := make([]*NodeEngine, 0, len(r.order))
	for _, id := range r.order {
		if e, ok := r.engines[id]; ok {
			engines = append(engines, e)
		}
	}
	r.mu.RUnlock()

	cluster := NodeSummary{
		ID:         "all",
		Name:       "All Cluster",
		ModelName:  "Multi-Node Cluster",
		Status:     "OFFLINE",
		AlertLevel: "normal",
	}

	models := make(map[string]struct{})
	onlineCount := 0
	var (
		sumScrapeMs     int64
		maxUptime       int64
		sumGenTok       float64
		sumPromptTok    float64
		lastPreTs       int64
		anyActiveMode   bool
		minEffectiveMs  int64
	)

	var (
		aggPoint         MetricPoint
		sumKV            float64
		maxKV            float64
		sumPrefixHits    float64
		sumPrefixQueries float64
		ttftBuckets      = make(map[float64]float64)
		itlBuckets       = make(map[float64]float64)
		tpotBuckets      = make(map[float64]float64)
		e2eBuckets       = make(map[float64]float64)
		queueBuckets     = make(map[float64]float64)
		prefillBuckets   = make(map[float64]float64)
		decodeBuckets    = make(map[float64]float64)
		inferBuckets     = make(map[float64]float64)
		promptTokBuckets = make(map[float64]float64)
		genTokBuckets    = make(map[float64]float64)
		prefillKvBuckets = make(map[float64]float64)
		iterTokBuckets   = make(map[float64]float64)
		httpDurBuckets   = make(map[float64]float64)
		clusterWin       WindowStats
		clusterElapsed   float64
		newestTs         int64
		clusterDiagAcc   diagAccum
	)

	// Cluster-wide ExtendedMetrics accumulators across online nodes
	var (
		sleepTotalNodes, sleepAwakeNodes int
		sleepOffloaded, sleepDiscard     bool
		firstCacheCfg                    *CacheConfigInfo

		hasReq                                bool
		reqAcc                                RequestStats
		hasCache                              bool
		cacheAcc                              CacheBreakdownStats
		hasWorkload                           bool
		workAcc                               WorkloadStats
		maxGenSum, maxGenCnt                  float64
		paramsMaxSum, paramsMaxCnt            float64
		paramsNSum, paramsNCnt                float64
		hasTool                               bool
		toolAcc                               ToolCallStats
		hasMfu                                bool
		mfuAcc                                MfuStats
		hasHttp                               bool
		httpAcc                               HttpStats
		httpHandlerAgg                        = make(map[string]*HttpHandlerStat)
		hasProc                               bool
		procAcc                               ProcessStats
		cpuPctSum                             float64
		cpuPctCnt                             int
		// Cumulative latency sum*weight accumulators
		latStageCum = make(map[string][2]float64) // stage -> [weightedSum, count]
	)

	for i, s := range summaries {
		if s.ModelName != "" && s.ModelName != "unknown" {
			models[s.ModelName] = struct{}{}
		}
		if s.UptimeSec > maxUptime {
			maxUptime = s.UptimeSec
		}
		sumGenTok += s.TotalGenTokens
		sumPromptTok += s.TotalPromptTokens
		if s.LastPreemptionTs > lastPreTs {
			lastPreTs = s.LastPreemptionTs
		}
		if s.Status == "ONLINE" && s.Latest != nil {
			onlineCount++
			sumScrapeMs += s.ScrapeDurationMs
			if s.ScrapeMode != "idle" {
				anyActiveMode = true
			}
			if s.EffectiveIntervalMs > 0 && (minEffectiveMs == 0 || s.EffectiveIntervalMs < minEffectiveMs) {
				minEffectiveMs = s.EffectiveIntervalMs
			}
			pt := *s.Latest
			if pt.TimestampMs > newestTs {
				newestTs = pt.TimestampMs
			}
			aggPoint.GenTokPerSec = round2(aggPoint.GenTokPerSec + pt.GenTokPerSec)
			aggPoint.PromptTokPerSec = round2(aggPoint.PromptTokPerSec + pt.PromptTokPerSec)
			aggPoint.ReqPerSec = round2(aggPoint.ReqPerSec + pt.ReqPerSec)
			aggPoint.DeltaRequests += pt.DeltaRequests
			aggPoint.TotalRequests += pt.TotalRequests
			aggPoint.Running = round2(aggPoint.Running + pt.Running)
			aggPoint.Waiting = round2(aggPoint.Waiting + pt.Waiting)
			aggPoint.WaitingCapacity = round2(aggPoint.WaitingCapacity + pt.WaitingCapacity)
			aggPoint.WaitingDeferred = round2(aggPoint.WaitingDeferred + pt.WaitingDeferred)
			if pt.HasWaitingByReason {
				aggPoint.HasWaitingByReason = true
			}
			aggPoint.DeltaPreemptions += pt.DeltaPreemptions
			aggPoint.TotalPreemptions += pt.TotalPreemptions
			sumKV += pt.KvCachePct
			if pt.KvCachePct > maxKV {
				maxKV = pt.KvCachePct
			}
			clusterDiagAcc.add(pt.Diag)

			// Merge exact 30s deltas for true cluster prefix hit rate, quantiles, and window stats.
			if i < len(engines) {
				win30 := engines[i].ring.AggregateWindow(pt.TimestampMs - 30000)
				sumPrefixHits += win30.PrefixHits
				sumPrefixQueries += win30.PrefixQueries
				mergeBucketsInto(ttftBuckets, win30.TtftBuckets)
				mergeBucketsInto(itlBuckets, win30.ItlBuckets)
				mergeBucketsInto(tpotBuckets, win30.TpotBuckets)
				mergeBucketsInto(e2eBuckets, win30.E2eBuckets)
				mergeBucketsInto(queueBuckets, win30.QueueBuckets)
				mergeBucketsInto(prefillBuckets, win30.PrefillBuckets)
				mergeBucketsInto(decodeBuckets, win30.DecodeBuckets)
				mergeBucketsInto(inferBuckets, win30.InferenceBuckets)
				mergeBucketsInto(promptTokBuckets, win30.PromptTokBuckets)
				mergeBucketsInto(genTokBuckets, win30.GenTokBuckets)
				mergeBucketsInto(prefillKvBuckets, win30.PrefillKvBuckets)
				mergeBucketsInto(iterTokBuckets, win30.IterTokBuckets)
				mergeBucketsInto(httpDurBuckets, win30.HttpDurBuckets)

				if win30.ElapsedSec > clusterElapsed {
					clusterElapsed = win30.ElapsedSec
				}
				clusterWin.ReqStop += win30.ReqStop
				clusterWin.ReqLength += win30.ReqLength
				clusterWin.ReqAbort += win30.ReqAbort
				clusterWin.ReqError += win30.ReqError
				clusterWin.ReqRepetition += win30.ReqRepetition
				clusterWin.PromptLocalCompute += win30.PromptLocalCompute
				clusterWin.PromptLocalCache += win30.PromptLocalCache
				clusterWin.PromptExtKv += win30.PromptExtKv
				clusterWin.ExtPrefixHits += win30.ExtPrefixHits
				clusterWin.ExtPrefixQueries += win30.ExtPrefixQueries
				clusterWin.MmHits += win30.MmHits
				clusterWin.MmQueries += win30.MmQueries
				clusterWin.ToolInvocations += win30.ToolInvocations
				clusterWin.MfuFlops += win30.MfuFlops
				clusterWin.MfuReadBytes += win30.MfuReadBytes
				clusterWin.MfuWriteBytes += win30.MfuWriteBytes
				clusterWin.Http2xx += win30.Http2xx
				clusterWin.Http4xx += win30.Http4xx
				clusterWin.Http5xx += win30.Http5xx
				clusterWin.HttpReqBytes += win30.HttpReqBytes
				clusterWin.HttpRespBytes += win30.HttpRespBytes
				clusterWin.ProcessCpuSec += win30.ProcessCpuSec
				clusterWin.GcCollections += win30.GcCollections

				clusterWin.TtftSum += win30.TtftSum
				clusterWin.TtftCount += win30.TtftCount
				clusterWin.ItlSum += win30.ItlSum
				clusterWin.ItlCount += win30.ItlCount
				clusterWin.TpotSum += win30.TpotSum
				clusterWin.TpotCount += win30.TpotCount
				clusterWin.E2eSum += win30.E2eSum
				clusterWin.E2eCount += win30.E2eCount
				clusterWin.QueueSum += win30.QueueSum
				clusterWin.QueueCount += win30.QueueCount
				clusterWin.PrefillSum += win30.PrefillSum
				clusterWin.PrefillCount += win30.PrefillCount
				clusterWin.DecodeSum += win30.DecodeSum
				clusterWin.DecodeCount += win30.DecodeCount
				clusterWin.InferenceSum += win30.InferenceSum
				clusterWin.InferenceCount += win30.InferenceCount
				clusterWin.PromptTokHistSum += win30.PromptTokHistSum
				clusterWin.PromptTokHistCount += win30.PromptTokHistCount
				clusterWin.GenTokHistSum += win30.GenTokHistSum
				clusterWin.GenTokHistCount += win30.GenTokHistCount
				clusterWin.PrefillKvSum += win30.PrefillKvSum
				clusterWin.PrefillKvCount += win30.PrefillKvCount
				clusterWin.IterTokSum += win30.IterTokSum
				clusterWin.IterTokCount += win30.IterTokCount
				clusterWin.HttpDurSum += win30.HttpDurSum
				clusterWin.HttpDurCount += win30.HttpDurCount
			}

			if s.Ext != nil {
				if s.Ext.CacheConfig != nil && firstCacheCfg == nil {
					firstCacheCfg = s.Ext.CacheConfig
				}
				if s.Ext.SleepState != nil {
					sleepTotalNodes++
					if s.Ext.SleepState.Awake {
						sleepAwakeNodes++
					}
					if s.Ext.SleepState.WeightsOffloaded {
						sleepOffloaded = true
					}
					if s.Ext.SleepState.DiscardAll {
						sleepDiscard = true
					}
				}
				if s.Ext.Requests != nil {
					hasReq = true
					reqAcc.Total += s.Ext.Requests.Total
					reqAcc.Stop += s.Ext.Requests.Stop
					reqAcc.Length += s.Ext.Requests.Length
					reqAcc.Abort += s.Ext.Requests.Abort
					reqAcc.Error += s.Ext.Requests.Error
					reqAcc.Repetition += s.Ext.Requests.Repetition
				}
				if s.Ext.CacheBreakdown != nil {
					hasCache = true
					cb := s.Ext.CacheBreakdown
					cacheAcc.LocalComputeTotal += cb.LocalComputeTotal
					cacheAcc.LocalCacheHitTotal += cb.LocalCacheHitTotal
					cacheAcc.ExternalKvTransferTotal += cb.ExternalKvTransferTotal
					cacheAcc.PromptCachedTotal += cb.PromptCachedTotal
					cacheAcc.PrefixHitsTotal += cb.PrefixHitsTotal
					cacheAcc.PrefixQueriesTotal += cb.PrefixQueriesTotal
					if cb.HasExternalPrefix {
						cacheAcc.HasExternalPrefix = true
					}
					cacheAcc.ExternalPrefixQueriesTotal += cb.ExternalPrefixQueriesTotal
					cacheAcc.ExternalPrefixHitsTotal += cb.ExternalPrefixHitsTotal
					if cb.HasMmCache {
						cacheAcc.HasMmCache = true
					}
					cacheAcc.MmCacheQueriesTotal += cb.MmCacheQueriesTotal
					cacheAcc.MmCacheHitsTotal += cb.MmCacheHitsTotal
				}
				if s.Ext.LatencyDetail != nil {
					ld := s.Ext.LatencyDetail
					addStageCum(latStageCum, "ttft", ld.Ttft, 1)
					addStageCum(latStageCum, "itl", ld.Itl, 1)
					addStageCum(latStageCum, "tpot", ld.Tpot, 1)
					addStageCum(latStageCum, "e2e", ld.E2e, 1)
					addStageCum(latStageCum, "queue", ld.Queue, 1)
					addStageCum(latStageCum, "infer", ld.Inference, 1)
					addStageCum(latStageCum, "prefill", ld.Prefill, 1)
					addStageCum(latStageCum, "decode", ld.Decode, 1)
				}
				if s.Ext.Workload != nil {
					hasWorkload = true
					w := s.Ext.Workload
					if w.AvgMaxGenTokens != nil {
						maxGenSum += *w.AvgMaxGenTokens
						maxGenCnt++
					}
					if w.AvgParamsMaxTokens != nil {
						paramsMaxSum += *w.AvgParamsMaxTokens
						paramsMaxCnt++
					}
					if w.AvgParamsN != nil {
						paramsNSum += *w.AvgParamsN
						paramsNCnt++
					}
				}
				if s.Ext.ToolCalls != nil {
					hasTool = true
					tc := s.Ext.ToolCalls
					toolAcc.StreamingToolCall += tc.StreamingToolCall
					toolAcc.StreamingNoToolCall += tc.StreamingNoToolCall
					toolAcc.NonStreamingToolCall += tc.NonStreamingToolCall
					toolAcc.NonStreamingNoToolCall += tc.NonStreamingNoToolCall
					toolAcc.TotalInvocations += tc.TotalInvocations
					toolAcc.TotalToolCalls += tc.TotalToolCalls
				}
				if s.Ext.Mfu != nil {
					hasMfu = true
					if s.Ext.Mfu.HasMetrics {
						mfuAcc.HasMetrics = true
					}
					mfuAcc.TotalFlops += s.Ext.Mfu.TotalFlops
					mfuAcc.TotalReadBytes += s.Ext.Mfu.TotalReadBytes
					mfuAcc.TotalWriteBytes += s.Ext.Mfu.TotalWriteBytes
				}
				if s.Ext.Http != nil {
					hasHttp = true
					h := s.Ext.Http
					httpAcc.Total2xx += h.Total2xx
					httpAcc.Total4xx += h.Total4xx
					httpAcc.Total5xx += h.Total5xx
					for _, hd := range h.Handlers {
						k := hd.Handler + "|" + hd.Method + "|" + hd.Status
						cur := httpHandlerAgg[k]
						if cur == nil {
							copyHd := hd
							httpHandlerAgg[k] = &copyHd
						} else {
							cur.Total += hd.Total
						}
					}
				}
				if s.Ext.Process != nil {
					hasProc = true
					p := s.Ext.Process
					procAcc.RssBytes += p.RssBytes
					procAcc.VmsBytes += p.VmsBytes
					procAcc.CpuSecondsTotal += p.CpuSecondsTotal
					procAcc.OpenFds += p.OpenFds
					procAcc.MaxFds += p.MaxFds
					if procAcc.PythonVersion == "" && p.PythonVersion != "" {
						procAcc.PythonVersion = p.PythonVersion
					}
					procAcc.GcCollectionsTotal += p.GcCollectionsTotal
					procAcc.GcObjectsCollectedTotal += p.GcObjectsCollectedTotal
					procAcc.GcUncollectableTotal += p.GcUncollectableTotal
					if p.CpuPercent != nil {
						cpuPctSum += *p.CpuPercent
						cpuPctCnt++
					}
				}
			}
		}
	}

	if len(models) == 1 {
		for m := range models {
			cluster.ModelName = m
		}
	} else if len(models) > 1 {
		cluster.ModelName = fmt.Sprintf("%d Models Active", len(models))
	}

	cluster.UptimeSec = maxUptime
	cluster.TotalGenTokens = sumGenTok
	cluster.TotalPromptTokens = sumPromptTok
	cluster.LastPreemptionTs = lastPreTs

	if onlineCount > 0 {
		if clusterElapsed < 1.0 {
			clusterElapsed = 1.0
		}
		cluster.Status = "ONLINE"
		cluster.ScrapeDurationMs = sumScrapeMs / int64(onlineCount)
		if anyActiveMode {
			cluster.ScrapeMode = "active"
		} else {
			cluster.ScrapeMode = "idle"
		}
		cluster.EffectiveIntervalMs = minEffectiveMs
		aggPoint.TimestampMs = newestTs
		aggPoint.KvCachePct = round2(sumKV / float64(onlineCount))
		aggPoint.MaxKvCachePct = round2(maxKV)
		if sumPrefixQueries <= 0 {
			aggPoint.PrefixCacheIdle = true
		} else {
			rate := clampPct(sumPrefixHits / sumPrefixQueries * 100.0)
			aggPoint.PrefixCacheHitRate = &rate
		}
		aggPoint.TtftP50Ms = HistogramQuantileMs(0.50, ttftBuckets)
		aggPoint.TtftP95Ms = HistogramQuantileMs(0.95, ttftBuckets)
		aggPoint.ItlP50Ms = HistogramQuantileMs(0.50, itlBuckets)
		aggPoint.ItlP95Ms = HistogramQuantileMs(0.95, itlBuckets)
		aggPoint.TpotP50Ms = HistogramQuantileMs(0.50, tpotBuckets)
		aggPoint.TpotP95Ms = HistogramQuantileMs(0.95, tpotBuckets)
		aggPoint.E2eP50Ms = HistogramQuantileMs(0.50, e2eBuckets)
		aggPoint.E2eP95Ms = HistogramQuantileMs(0.95, e2eBuckets)
		aggPoint.QueueP50Ms = HistogramQuantileMs(0.50, queueBuckets)
		aggPoint.QueueP95Ms = HistogramQuantileMs(0.95, queueBuckets)
		aggPoint.PrefillP50Ms = HistogramQuantileMs(0.50, prefillBuckets)
		aggPoint.PrefillP95Ms = HistogramQuantileMs(0.95, prefillBuckets)
		aggPoint.DecodeP50Ms = HistogramQuantileMs(0.50, decodeBuckets)
		aggPoint.DecodeP95Ms = HistogramQuantileMs(0.95, decodeBuckets)
		aggPoint.InferenceP50Ms = HistogramQuantileMs(0.50, inferBuckets)
		aggPoint.InferenceP95Ms = HistogramQuantileMs(0.95, inferBuckets)
		aggPoint.Diag = clusterDiagAcc.build(true)

		cluster.Latest = &aggPoint
		cluster.AlertLevel, cluster.AlertReasons = classifyAlert("ONLINE", aggPoint)

		ext := &ExtendedMetrics{
			CacheConfig: firstCacheCfg,
		}
		if sleepTotalNodes > 0 {
			allAwake := sleepAwakeNodes == sleepTotalNodes
			st := "awake"
			if !allAwake {
				switch {
				case sleepDiscard:
					st = "sleep_l2"
				case sleepOffloaded:
					st = "sleep_l1"
				default:
					st = "sleeping"
				}
			}
			ext.SleepState = &EngineSleepState{
				State:            st,
				Awake:            allAwake,
				WeightsOffloaded: sleepOffloaded,
				DiscardAll:       sleepDiscard,
				AwakeNodes:       sleepAwakeNodes,
				TotalNodes:       sleepTotalNodes,
			}
		}
		if hasReq {
			reqAcc.WindowStop = clusterWin.ReqStop
			reqAcc.WindowLength = clusterWin.ReqLength
			reqAcc.WindowAbort = clusterWin.ReqAbort
			reqAcc.WindowError = clusterWin.ReqError
			reqAcc.WindowRepetition = clusterWin.ReqRepetition
			reqAcc.Qps = aggPoint.ReqPerSec
			ext.Requests = &reqAcc
		}
		if hasCache {
			cacheAcc.LocalComputeRate = round2(clusterWin.PromptLocalCompute / clusterElapsed)
			cacheAcc.LocalCacheHitRate = round2(clusterWin.PromptLocalCache / clusterElapsed)
			cacheAcc.ExternalKvTransferRate = round2(clusterWin.PromptExtKv / clusterElapsed)
			cacheAcc.ExternalPrefixHitRate = pctOrNil(clusterWin.ExtPrefixHits, clusterWin.ExtPrefixQueries)
			cacheAcc.MmCacheHitRate = pctOrNil(clusterWin.MmHits, clusterWin.MmQueries)
			ext.CacheBreakdown = &cacheAcc
		}
		ext.LatencyDetail = &LatencyDetailStats{
			Ttft:      buildClusterStageStat(clusterWin.TtftSum, clusterWin.TtftCount, latStageCum["ttft"], aggPoint.TtftP50Ms, aggPoint.TtftP95Ms),
			Itl:       buildClusterStageStat(clusterWin.ItlSum, clusterWin.ItlCount, latStageCum["itl"], aggPoint.ItlP50Ms, aggPoint.ItlP95Ms),
			Tpot:      buildClusterStageStat(clusterWin.TpotSum, clusterWin.TpotCount, latStageCum["tpot"], aggPoint.TpotP50Ms, aggPoint.TpotP95Ms),
			E2e:       buildClusterStageStat(clusterWin.E2eSum, clusterWin.E2eCount, latStageCum["e2e"], aggPoint.E2eP50Ms, aggPoint.E2eP95Ms),
			Queue:     buildClusterStageStat(clusterWin.QueueSum, clusterWin.QueueCount, latStageCum["queue"], aggPoint.QueueP50Ms, aggPoint.QueueP95Ms),
			Inference: buildClusterStageStat(clusterWin.InferenceSum, clusterWin.InferenceCount, latStageCum["infer"], aggPoint.InferenceP50Ms, aggPoint.InferenceP95Ms),
			Prefill:   buildClusterStageStat(clusterWin.PrefillSum, clusterWin.PrefillCount, latStageCum["prefill"], aggPoint.PrefillP50Ms, aggPoint.PrefillP95Ms),
			Decode:    buildClusterStageStat(clusterWin.DecodeSum, clusterWin.DecodeCount, latStageCum["decode"], aggPoint.DecodeP50Ms, aggPoint.DecodeP95Ms),
		}
		if hasWorkload {
			workAcc.AvgPromptTokens = avgFromSumCount(clusterWin.PromptTokHistSum, clusterWin.PromptTokHistCount)
			workAcc.PromptTokensP50 = HistogramQuantileValue(0.50, promptTokBuckets)
			workAcc.PromptTokensP95 = HistogramQuantileValue(0.95, promptTokBuckets)
			workAcc.AvgGenTokens = avgFromSumCount(clusterWin.GenTokHistSum, clusterWin.GenTokHistCount)
			workAcc.GenTokensP50 = HistogramQuantileValue(0.50, genTokBuckets)
			workAcc.GenTokensP95 = HistogramQuantileValue(0.95, genTokBuckets)
			workAcc.AvgPrefillKvComputed = avgFromSumCount(clusterWin.PrefillKvSum, clusterWin.PrefillKvCount)
			workAcc.PrefillKvComputedP50 = HistogramQuantileValue(0.50, prefillKvBuckets)
			workAcc.PrefillKvComputedP95 = HistogramQuantileValue(0.95, prefillKvBuckets)
			workAcc.AvgIterTokens = avgFromSumCount(clusterWin.IterTokSum, clusterWin.IterTokCount)
			workAcc.IterTokensP50 = HistogramQuantileValue(0.50, iterTokBuckets)
			workAcc.IterTokensP95 = HistogramQuantileValue(0.95, iterTokBuckets)
			workAcc.IterStepsPerSec = round2(clusterWin.IterTokCount / clusterElapsed)
			workAcc.AvgMaxGenTokens = avgFromSumCount(maxGenSum, maxGenCnt)
			workAcc.AvgParamsMaxTokens = avgFromSumCount(paramsMaxSum, paramsMaxCnt)
			workAcc.AvgParamsN = avgFromSumCount(paramsNSum, paramsNCnt)
			ext.Workload = &workAcc
		}
		if hasTool {
			if toolAcc.TotalInvocations > 0 {
				toolAcc.ToolCallRatePct = clampPct(toolAcc.TotalToolCalls / toolAcc.TotalInvocations * 100.0)
			}
			toolAcc.InvocationsPerSec = round2(clusterWin.ToolInvocations / clusterElapsed)
			ext.ToolCalls = &toolAcc
		}
		if hasMfu {
			mfuAcc.TflopsPerGpu = round2(clusterWin.MfuFlops / clusterElapsed / 1e12 / float64(onlineCount))
			mfuAcc.ReadGBPerSec = round2(clusterWin.MfuReadBytes / clusterElapsed / 1e9 / float64(onlineCount))
			mfuAcc.WriteGBPerSec = round2(clusterWin.MfuWriteBytes / clusterElapsed / 1e9 / float64(onlineCount))
			ext.Mfu = &mfuAcc
		}
		if hasHttp {
			httpAcc.ReqPerSec = round2((clusterWin.Http2xx + clusterWin.Http4xx + clusterWin.Http5xx) / clusterElapsed)
			httpAcc.Err4xxPerSec = round2(clusterWin.Http4xx / clusterElapsed)
			httpAcc.Err5xxPerSec = round2(clusterWin.Http5xx / clusterElapsed)
			httpAcc.DurationP50Ms = HistogramQuantileMs(0.50, httpDurBuckets)
			httpAcc.DurationP95Ms = HistogramQuantileMs(0.95, httpDurBuckets)
			httpAcc.DurationAvgMs = avgMsFromSumCount(clusterWin.HttpDurSum, clusterWin.HttpDurCount)
			httpAcc.ReqBytesPerSec = round2(clusterWin.HttpReqBytes / clusterElapsed)
			httpAcc.RespBytesPerSec = round2(clusterWin.HttpRespBytes / clusterElapsed)
			handlers := make([]HttpHandlerStat, 0, len(httpHandlerAgg))
			for _, h := range httpHandlerAgg {
				handlers = append(handlers, *h)
			}
			sort.Slice(handlers, func(i, j int) bool { return handlers[i].Total > handlers[j].Total })
			if len(handlers) > 8 {
				handlers = handlers[:8]
			}
			httpAcc.Handlers = handlers
			ext.Http = &httpAcc
		}
		if hasProc {
			if cpuPctCnt > 0 {
				v := round2(cpuPctSum)
				procAcc.CpuPercent = &v
			}
			procAcc.CpuSecondsTotal = round2(procAcc.CpuSecondsTotal)
			procAcc.GcCollectionsPerMin = round2(clusterWin.GcCollections / clusterElapsed * 60.0)
			ext.Process = &procAcc
		}
		cluster.Ext = ext
	} else if len(summaries) > 0 {
		cluster.AlertLevel = "critical"
		cluster.AlertReasons = []string{"all nodes offline"}
	}

	return cluster
}

func addStageCum(m map[string][2]float64, key string, st *LatencyStageStat, weight float64) {
	if st == nil || st.CumAvgMs == nil {
		return
	}
	cur := m[key]
	cur[0] += *st.CumAvgMs * weight
	cur[1] += weight
	m[key] = cur
}

func buildClusterStageStat(winSum, winCount float64, cum [2]float64, p50Ms, p95Ms *float64) *LatencyStageStat {
	winAvg := avgMsFromSumCount(winSum, winCount)
	var cumAvg *float64
	if cum[1] > 0 {
		v := round2(cum[0] / cum[1])
		cumAvg = &v
	}
	if winAvg == nil && cumAvg == nil && p50Ms == nil && p95Ms == nil {
		return nil
	}
	return &LatencyStageStat{
		WindowAvgMs: winAvg,
		CumAvgMs:    cumAvg,
		P50Ms:       p50Ms,
		P95Ms:       p95Ms,
	}
}

func parseTimeRange(rangeStr string) (canonical string, useLowFreq bool, windowMs int64) {
	switch rangeStr {
	case "1m":
		return "1m", false, 60 * 1000
	case "5m":
		return "5m", false, 5 * 60 * 1000
	case "15m", "":
		return "15m", false, 15 * 60 * 1000
	case "1h":
		return "1h", true, 60 * 60 * 1000
	case "6h":
		return "6h", true, 6 * 60 * 60 * 1000
	case "24h":
		return "24h", true, 24 * 60 * 60 * 1000
	case "7d":
		return "7d", true, 7 * 24 * 60 * 60 * 1000
	default:
		return "15m", false, 15 * 60 * 1000
	}
}

func slicePointsByWindow(pts []MetricPoint, windowMs int64) []MetricPoint {
	if len(pts) == 0 || windowMs <= 0 {
		return pts
	}
	cutoff := pts[len(pts)-1].TimestampMs - windowMs
	start := 0
	for start < len(pts) && pts[start].TimestampMs < cutoff {
		start++
	}
	if start == 0 {
		return pts
	}
	return pts[start:]
}

func filterPointsRange(pts []MetricPoint, fromMs, toMs int64) []MetricPoint {
	out := make([]MetricPoint, 0, len(pts))
	for _, p := range pts {
		if p.TimestampMs >= fromMs && p.TimestampMs <= toMs {
			out = append(out, p)
		}
	}
	return out
}

func mergeSortedPoints(a, b []MetricPoint) []MetricPoint {
	byTs := make(map[int64]MetricPoint, len(a)+len(b))
	for _, p := range a {
		byTs[p.TimestampMs] = p
	}
	for _, p := range b {
		byTs[p.TimestampMs] = p
	}
	out := make([]MetricPoint, 0, len(byTs))
	for _, p := range byTs {
		out = append(out, p)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].TimestampMs < out[j].TimestampMs })
	return out
}

func mergeSortedPreemptions(a, b []PreemptionEvent) []PreemptionEvent {
	seen := make(map[string]struct{}, len(a)+len(b))
	out := make([]PreemptionEvent, 0, len(a)+len(b))
	add := func(ev PreemptionEvent) {
		k := fmt.Sprintf("%s-%d", ev.NodeID, ev.TimestampMs)
		if _, ok := seen[k]; !ok {
			seen[k] = struct{}{}
			out = append(out, ev)
		}
	}
	for _, ev := range a {
		add(ev)
	}
	for _, ev := range b {
		add(ev)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].TimestampMs < out[j].TimestampMs })
	return out
}

type optMean struct {
	sum float64
	cnt float64
}

func (o *optMean) add(v *float64) {
	if v != nil {
		o.sum += *v
		o.cnt++
	}
}

func (o optMean) avg() *float64 {
	if o.cnt <= 0 {
		return nil
	}
	v := round2(o.sum / o.cnt)
	return &v
}

type pointLatAccum struct {
	ttft50, ttft95   optMean
	itl50, itl95     optMean
	tpot50, tpot95   optMean
	e2e50, e2e95     optMean
	queue50, queue95 optMean
	pre50, pre95     optMean
	dec50, dec95     optMean
	inf50, inf95     optMean
}

func (a *pointLatAccum) addPoint(p MetricPoint) {
	a.ttft50.add(p.TtftP50Ms)
	a.ttft95.add(p.TtftP95Ms)
	a.itl50.add(p.ItlP50Ms)
	a.itl95.add(p.ItlP95Ms)
	a.tpot50.add(p.TpotP50Ms)
	a.tpot95.add(p.TpotP95Ms)
	a.e2e50.add(p.E2eP50Ms)
	a.e2e95.add(p.E2eP95Ms)
	a.queue50.add(p.QueueP50Ms)
	a.queue95.add(p.QueueP95Ms)
	a.pre50.add(p.PrefillP50Ms)
	a.pre95.add(p.PrefillP95Ms)
	a.dec50.add(p.DecodeP50Ms)
	a.dec95.add(p.DecodeP95Ms)
	a.inf50.add(p.InferenceP50Ms)
	a.inf95.add(p.InferenceP95Ms)
}

func (a pointLatAccum) applyTo(pt *MetricPoint) {
	pt.TtftP50Ms = a.ttft50.avg()
	pt.TtftP95Ms = a.ttft95.avg()
	pt.ItlP50Ms = a.itl50.avg()
	pt.ItlP95Ms = a.itl95.avg()
	pt.TpotP50Ms = a.tpot50.avg()
	pt.TpotP95Ms = a.tpot95.avg()
	pt.E2eP50Ms = a.e2e50.avg()
	pt.E2eP95Ms = a.e2e95.avg()
	pt.QueueP50Ms = a.queue50.avg()
	pt.QueueP95Ms = a.queue95.avg()
	pt.PrefillP50Ms = a.pre50.avg()
	pt.PrefillP95Ms = a.pre95.avg()
	pt.DecodeP50Ms = a.dec50.avg()
	pt.DecodeP95Ms = a.dec95.avg()
	pt.InferenceP50Ms = a.inf50.avg()
	pt.InferenceP95Ms = a.inf95.avg()
}

type diagAccum struct {
	count                                                     float64
	deltaStop, deltaLength, deltaAbort, deltaError, deltaRep  float64
	avgPrompt, promptP95, avgGen, genP95, avgPrefill, avgIter optMean
	sumIterSteps                                              float64
	deltaLocalComp, deltaLocalCache, deltaExtKv               float64
	deltaToolCalls, deltaToolInv                              float64
	sumMfuTflops, sumMfuRead, sumMfuWrite                     float64
	mfuCnt                                                    float64
	deltaH2, deltaH4, deltaH5                                 float64
	sumHttpReq, sumHttpReqBytes, sumHttpRespBytes             float64
	httpP50, httpP95                                          optMean
	sumRss, rssCnt                                            float64
	cpuPct                                                    optMean
	sumOpenFds, sumMaxFds, maxFdsMax, fdCnt                   float64
	sumGcPerMin                                               float64
}

func (a *diagAccum) add(d *DiagSnapshot) {
	if d == nil {
		return
	}
	a.count++
	a.deltaStop += d.DeltaStop
	a.deltaLength += d.DeltaLength
	a.deltaAbort += d.DeltaAbort
	a.deltaError += d.DeltaError
	a.deltaRep += d.DeltaRepetition

	a.avgPrompt.add(d.AvgPromptTokens)
	a.promptP95.add(d.PromptTokensP95)
	a.avgGen.add(d.AvgGenTokens)
	a.genP95.add(d.GenTokensP95)
	a.avgPrefill.add(d.AvgPrefillKvComputed)
	a.avgIter.add(d.AvgIterTokens)
	a.sumIterSteps += d.IterStepsPerSec

	a.deltaLocalComp += d.DeltaLocalCompute
	a.deltaLocalCache += d.DeltaLocalCacheHit
	a.deltaExtKv += d.DeltaExtKvTransfer
	a.deltaToolCalls += d.DeltaToolCalls
	a.deltaToolInv += d.DeltaToolInvocations

	if d.MfuTflopsPerGpu > 0 || d.MfuReadGBPerSec > 0 || d.MfuWriteGBPerSec > 0 {
		a.sumMfuTflops += d.MfuTflopsPerGpu
		a.sumMfuRead += d.MfuReadGBPerSec
		a.sumMfuWrite += d.MfuWriteGBPerSec
		a.mfuCnt++
	}

	a.deltaH2 += d.DeltaHttp2xx
	a.deltaH4 += d.DeltaHttp4xx
	a.deltaH5 += d.DeltaHttp5xx
	a.sumHttpReq += d.HttpReqPerSec
	a.httpP50.add(d.HttpDurationP50Ms)
	a.httpP95.add(d.HttpDurationP95Ms)
	a.sumHttpReqBytes += d.HttpReqBytesPerSec
	a.sumHttpRespBytes += d.HttpRespBytesPerSec

	if d.RssBytes > 0 {
		a.sumRss += d.RssBytes
		a.rssCnt++
	}
	a.cpuPct.add(d.CpuPercent)
	if d.MaxFds > 0 || d.OpenFds > 0 {
		a.sumOpenFds += d.OpenFds
		a.sumMaxFds += d.MaxFds
		if d.MaxFds > a.maxFdsMax {
			a.maxFdsMax = d.MaxFds
		}
		a.fdCnt++
	}
	a.sumGcPerMin += d.GcCollectionsPerMin
}

// build produces a merged DiagSnapshot.
// When isCluster is true, additive cross-node metrics (rates, RSS, FDs, CPU, GC) are summed;
// when false (time downsampling), rates and gauges are averaged while deltas are summed.
func (a diagAccum) build(isCluster bool) *DiagSnapshot {
	if a.count <= 0 {
		return nil
	}
	d := &DiagSnapshot{
		DeltaStop:            a.deltaStop,
		DeltaLength:          a.deltaLength,
		DeltaAbort:           a.deltaAbort,
		DeltaError:           a.deltaError,
		DeltaRepetition:      a.deltaRep,
		AvgPromptTokens:      a.avgPrompt.avg(),
		PromptTokensP95:      a.promptP95.avg(),
		AvgGenTokens:         a.avgGen.avg(),
		GenTokensP95:         a.genP95.avg(),
		AvgPrefillKvComputed: a.avgPrefill.avg(),
		AvgIterTokens:        a.avgIter.avg(),
		DeltaLocalCompute:    a.deltaLocalComp,
		DeltaLocalCacheHit:   a.deltaLocalCache,
		DeltaExtKvTransfer:   a.deltaExtKv,
		DeltaToolCalls:       a.deltaToolCalls,
		DeltaToolInvocations: a.deltaToolInv,
		DeltaHttp2xx:         a.deltaH2,
		DeltaHttp4xx:         a.deltaH4,
		DeltaHttp5xx:         a.deltaH5,
		HttpDurationP50Ms:    a.httpP50.avg(),
		HttpDurationP95Ms:    a.httpP95.avg(),
	}
	if a.mfuCnt > 0 {
		d.MfuTflopsPerGpu = round2(a.sumMfuTflops / a.mfuCnt)
		d.MfuReadGBPerSec = round2(a.sumMfuRead / a.mfuCnt)
		d.MfuWriteGBPerSec = round2(a.sumMfuWrite / a.mfuCnt)
	}
	if isCluster {
		d.IterStepsPerSec = round2(a.sumIterSteps)
		d.HttpReqPerSec = round2(a.sumHttpReq)
		d.HttpReqBytesPerSec = round2(a.sumHttpReqBytes)
		d.HttpRespBytesPerSec = round2(a.sumHttpRespBytes)
		d.RssBytes = math.Round(a.sumRss)
		if a.cpuPct.cnt > 0 {
			v := round2(a.cpuPct.sum)
			d.CpuPercent = &v
		}
		d.OpenFds = round2(a.sumOpenFds)
		d.MaxFds = round2(a.sumMaxFds)
		d.GcCollectionsPerMin = round2(a.sumGcPerMin)
	} else {
		d.IterStepsPerSec = round2(a.sumIterSteps / a.count)
		d.HttpReqPerSec = round2(a.sumHttpReq / a.count)
		d.HttpReqBytesPerSec = round2(a.sumHttpReqBytes / a.count)
		d.HttpRespBytesPerSec = round2(a.sumHttpRespBytes / a.count)
		if a.rssCnt > 0 {
			d.RssBytes = math.Round(a.sumRss / a.rssCnt)
		}
		d.CpuPercent = a.cpuPct.avg()
		if a.fdCnt > 0 {
			d.OpenFds = round2(a.sumOpenFds / a.fdCnt)
			d.MaxFds = a.maxFdsMax
		}
		d.GcCollectionsPerMin = round2(a.sumGcPerMin / a.count)
	}
	return d
}

type specAccum struct {
	count            float64
	sumLen           float64
	sumRate          float64
	sumDraftTok      float64
	sumAccTok        float64
	posSums          map[int]float64
	posCnts          map[int]float64
}

func (a *specAccum) add(s *SpecDecodeSnapshot) {
	if s == nil || !s.Enabled {
		return
	}
	a.count++
	a.sumLen += s.MeanAcceptanceLength
	a.sumRate += s.AcceptanceRate
	a.sumDraftTok += s.DraftTokensPerSec
	a.sumAccTok += s.AcceptedTokensPerSec
	if len(s.PerPosition) > 0 {
		if a.posSums == nil {
			a.posSums = make(map[int]float64, len(s.PerPosition))
			a.posCnts = make(map[int]float64, len(s.PerPosition))
		}
		for _, p := range s.PerPosition {
			a.posSums[p.Position] += p.AcceptanceRate
			a.posCnts[p.Position]++
		}
	}
}

func (a specAccum) build() *SpecDecodeSnapshot {
	if a.count <= 0 {
		return nil
	}
	snap := &SpecDecodeSnapshot{
		Enabled:              true,
		MeanAcceptanceLength: round2(a.sumLen / a.count),
		AcceptanceRate:       clampPct(a.sumRate / a.count),
		DraftTokensPerSec:    round2(a.sumDraftTok / a.count),
		AcceptedTokensPerSec: round2(a.sumAccTok / a.count),
	}
	if len(a.posSums) > 0 {
		positions := make([]int, 0, len(a.posSums))
		for pos := range a.posSums {
			positions = append(positions, pos)
		}
		sort.Ints(positions)
		snap.PerPosition = make([]SpecDecodePosRate, 0, len(positions))
		for _, pos := range positions {
			snap.PerPosition = append(snap.PerPosition, SpecDecodePosRate{
				Position:       pos,
				AcceptanceRate: clampPct(a.posSums[pos] / a.posCnts[pos]),
			})
		}
	}
	return snap
}

func downsamplePoints(pts []MetricPoint, maxPts int) []MetricPoint {
	if maxPts <= 0 || len(pts) <= maxPts {
		return pts
	}
	step := (len(pts) + maxPts - 1) / maxPts
	out := make([]MetricPoint, 0, maxPts)
	for i := 0; i < len(pts); i += step {
		end := i + step
		if end > len(pts) {
			end = len(pts)
		}
		chunk := pts[i:end]
		n := float64(len(chunk))
		var (
			sumGen, sumPrompt, sumReq, sumDeltaReq, sumRun, sumWait, sumCap, sumDef float64
			sumKV, maxKV, sumDeltaPre                                               float64
			hasReason                                                               bool
			preSum, preCnt                                                          float64
			latAcc                                                                  pointLatAccum
			diagAcc                                                                 diagAccum
			specAcc                                                                 specAccum
		)
		for _, p := range chunk {
			sumGen += p.GenTokPerSec
			sumPrompt += p.PromptTokPerSec
			sumReq += p.ReqPerSec
			sumDeltaReq += p.DeltaRequests
			sumRun += p.Running
			sumWait += p.Waiting
			sumCap += p.WaitingCapacity
			sumDef += p.WaitingDeferred
			if p.HasWaitingByReason {
				hasReason = true
			}
			sumKV += p.KvCachePct
			if p.MaxKvCachePct > maxKV {
				maxKV = p.MaxKvCachePct
			}
			if p.KvCachePct > maxKV {
				maxKV = p.KvCachePct
			}
			sumDeltaPre += p.DeltaPreemptions
			if !p.PrefixCacheIdle && p.PrefixCacheHitRate != nil {
				preSum += *p.PrefixCacheHitRate
				preCnt++
			}
			latAcc.addPoint(p)
			diagAcc.add(p.Diag)
			specAcc.add(p.SpecDecode)
		}
		last := chunk[len(chunk)-1]
		pt := MetricPoint{
			TimestampMs:        last.TimestampMs,
			GenTokPerSec:       round2(sumGen / n),
			PromptTokPerSec:    round2(sumPrompt / n),
			ReqPerSec:          round2(sumReq / n),
			DeltaRequests:      sumDeltaReq,
			TotalRequests:      last.TotalRequests,
			Running:            round2(sumRun / n),
			Waiting:            round2(sumWait / n),
			WaitingCapacity:    round2(sumCap / n),
			WaitingDeferred:    round2(sumDef / n),
			HasWaitingByReason: hasReason,
			KvCachePct:         round2(sumKV / n),
			MaxKvCachePct:      round2(maxKV),
			DeltaPreemptions:   sumDeltaPre,
			TotalPreemptions:   last.TotalPreemptions,
			SpecDecode:         specAcc.build(),
			Diag:               diagAcc.build(false),
		}
		if preCnt > 0 {
			v := round2(preSum / preCnt)
			pt.PrefixCacheHitRate = &v
		} else {
			pt.PrefixCacheIdle = true
		}
		latAcc.applyTo(&pt)
		out = append(out, pt)
	}
	return out
}

func (r *Registry) nodePointsInRange(eng *NodeEngine, useLowFreq bool, fromMs, toMs int64) ([]MetricPoint, []PreemptionEvent) {
	if !useLowFreq {
		hi := eng.ring.HighFreqPoints()
		pts := filterPointsRange(hi, fromMs, toMs)
		if len(pts) > 0 || r.persistence == nil {
			evs := filterPreemptionsRange(eng.ring.PreemptionsSince(fromMs), fromMs, toMs)
			return pts, evs
		}
	}

	low := filterPointsRange(eng.ring.LowFreqPoints(), fromMs, toMs)
	evs := filterPreemptionsRange(eng.ring.PreemptionsSince(fromMs), fromMs, toMs)
	if r.persistence != nil {
		if diskPts, err := r.persistence.ReadHistory(eng.cfg.ID, fromMs, toMs); err == nil && len(diskPts) > 0 {
			low = mergeSortedPoints(diskPts, low)
		}
		if diskEvs, err := r.persistence.ReadPreemptions(eng.cfg.ID, fromMs, toMs); err == nil && len(diskEvs) > 0 {
			evs = mergeSortedPreemptions(diskEvs, evs)
		}
	}
	return low, evs
}

func filterPreemptionsRange(evs []PreemptionEvent, fromMs, toMs int64) []PreemptionEvent {
	out := make([]PreemptionEvent, 0, len(evs))
	for _, ev := range evs {
		if ev.TimestampMs >= fromMs && ev.TimestampMs <= toMs {
			out = append(out, ev)
		}
	}
	return out
}

// Snapshot returns historical points and preemption events for a specific node ID or "all".
func (r *Registry) Snapshot(nodeID, rangeStr string) (SnapshotResponse, bool) {
	canonicalRange, useLowFreq, windowMs := parseTimeRange(rangeStr)
	summaries := r.ListSummaries()

	if nodeID == "" || nodeID == "all" {
		return r.clusterSnapshot(canonicalRange, useLowFreq, windowMs, summaries), true
	}

	eng, ok := r.Get(nodeID)
	if !ok {
		return SnapshotResponse{}, false
	}

	var pts []MetricPoint
	var preemptions []PreemptionEvent
	if !useLowFreq {
		pts = slicePointsByWindow(eng.ring.HighFreqPoints(), windowMs)
		var minTs int64
		if len(pts) > 0 {
			minTs = pts[0].TimestampMs
		}
		preemptions = eng.ring.PreemptionsSince(minTs)
	} else {
		low := eng.ring.LowFreqPoints()
		endMs := time.Now().UnixMilli()
		if len(low) > 0 && (r.persistence == nil || low[len(low)-1].TimestampMs > endMs) {
			endMs = low[len(low)-1].TimestampMs
		}
		fromMs := endMs - windowMs
		pts, preemptions = r.nodePointsInRange(eng, true, fromMs, endMs)
		pts = slicePointsByWindow(pts, windowMs)
		if len(pts) > 0 {
			preemptions = filterPreemptionsRange(preemptions, pts[0].TimestampMs, endMs)
		}
		pts = downsamplePoints(pts, 720)
	}

	return SnapshotResponse{
		NodeID:      nodeID,
		Range:       canonicalRange,
		Summary:     eng.Summary(),
		Points:      pts,
		Preemptions: preemptions,
		Nodes:       summaries,
	}, true
}

// SnapshotCustomRange queries historical metrics and preemption events within an explicit [fromMs, toMs] window.
func (r *Registry) SnapshotCustomRange(nodeID string, fromMs, toMs int64) (SnapshotResponse, bool) {
	if toMs < fromMs {
		fromMs, toMs = toMs, fromMs
	}
	spanMs := toMs - fromMs
	useLowFreq := spanMs > 15*60*1000
	summaries := r.ListSummaries()

	if nodeID == "" || nodeID == "all" {
		bucketMs := int64(1000)
		switch {
		case spanMs <= 15*60*1000:
			bucketMs = 1000
		case spanMs <= 24*60*60*1000:
			bucketMs = 60_000
		case spanMs <= 3*24*60*60*1000:
			bucketMs = 5 * 60_000
		default:
			bucketMs = 10 * 60_000
		}
		resp := r.clusterSnapshotRange("custom", useLowFreq, bucketMs, fromMs, toMs, summaries)
		resp.FromMs = fromMs
		resp.ToMs = toMs
		return resp, true
	}

	eng, ok := r.Get(nodeID)
	if !ok {
		return SnapshotResponse{}, false
	}

	pts, preemptions := r.nodePointsInRange(eng, useLowFreq, fromMs, toMs)
	pts = downsamplePoints(pts, 720)

	return SnapshotResponse{
		NodeID:      nodeID,
		Range:       "custom",
		FromMs:      fromMs,
		ToMs:        toMs,
		Summary:     eng.Summary(),
		Points:      pts,
		Preemptions: preemptions,
		Nodes:       summaries,
	}, true
}

func (r *Registry) clusterSnapshot(rangeStr string, useLowFreq bool, windowMs int64, summaries []NodeSummary) SnapshotResponse {
	bucketMs := int64(1000)
	if useLowFreq {
		if windowMs > 24*60*60*1000 {
			bucketMs = 10 * 60_000
		} else {
			bucketMs = 60_000
		}
	}

	nowMs := time.Now().UnixMilli()
	fromMs := nowMs - windowMs
	toMs := nowMs + 60_000
	if !useLowFreq {
		// In unit tests with synthetic timestamps, allow arbitrary timestamps when no persistence is attached
		if r.persistence == nil {
			fromMs = 0
			toMs = math.MaxInt64
		}
	} else if r.persistence == nil {
		fromMs = 0
		toMs = math.MaxInt64
	}

	resp := r.clusterSnapshotRange(rangeStr, useLowFreq, bucketMs, fromMs, toMs, summaries)
	if fromMs == 0 {
		resp.Points = slicePointsByWindow(resp.Points, windowMs)
		if len(resp.Points) > 0 {
			resp.Preemptions = filterPreemptionsRange(resp.Preemptions, resp.Points[0].TimestampMs, math.MaxInt64)
		}
	}
	resp.Points = downsamplePoints(resp.Points, 720)
	return resp
}

func (r *Registry) clusterSnapshotRange(rangeStr string, useLowFreq bool, bucketMs int64, fromMs, toMs int64, summaries []NodeSummary) SnapshotResponse {
	r.mu.RLock()
	engines := make([]*NodeEngine, 0, len(r.order))
	for _, id := range r.order {
		if e, ok := r.engines[id]; ok {
			engines = append(engines, e)
		}
	}
	r.mu.RUnlock()

	type bucketAccum struct {
		ts              int64
		count           float64
		gen             float64
		prompt          float64
		req             float64
		deltaReq        float64
		totalReq        float64
		running         float64
		waiting         float64
		waitingCap      float64
		waitingDef      float64
		hasReason       bool
		sumKV           float64
		maxKV           float64
		deltaPre        float64
		totalPre        float64
		prefixRateSum   float64
		prefixActiveCnt float64
		latAcc          pointLatAccum
		diagAcc         diagAccum
	}

	buckets := make(map[int64]*bucketAccum)
	var allPreemptions []PreemptionEvent

	for _, e := range engines {
		pts, evs := r.nodePointsInRange(e, useLowFreq, fromMs, toMs)
		allPreemptions = mergeSortedPreemptions(allPreemptions, evs)
		nodeDiagBuckets := make(map[int64]*diagAccum)
		for _, p := range pts {
			bTs := (p.TimestampMs / bucketMs) * bucketMs
			acc := buckets[bTs]
			if acc == nil {
				acc = &bucketAccum{ts: bTs}
				buckets[bTs] = acc
			}
			acc.count++
			acc.gen += p.GenTokPerSec
			acc.prompt += p.PromptTokPerSec
			acc.req += p.ReqPerSec
			acc.deltaReq += p.DeltaRequests
			acc.totalReq += p.TotalRequests
			acc.running += p.Running
			acc.waiting += p.Waiting
			acc.waitingCap += p.WaitingCapacity
			acc.waitingDef += p.WaitingDeferred
			if p.HasWaitingByReason {
				acc.hasReason = true
			}
			acc.sumKV += p.KvCachePct
			if p.KvCachePct > acc.maxKV {
				acc.maxKV = p.KvCachePct
			}
			acc.deltaPre += p.DeltaPreemptions
			acc.totalPre += p.TotalPreemptions
			if !p.PrefixCacheIdle && p.PrefixCacheHitRate != nil {
				acc.prefixRateSum += *p.PrefixCacheHitRate
				acc.prefixActiveCnt++
			}
			acc.latAcc.addPoint(p)
			if p.Diag != nil {
				nda := nodeDiagBuckets[bTs]
				if nda == nil {
					nda = &diagAccum{}
					nodeDiagBuckets[bTs] = nda
				}
				nda.add(p.Diag)
			}
		}
		for bTs, nda := range nodeDiagBuckets {
			if acc := buckets[bTs]; acc != nil {
				acc.diagAcc.add(nda.build(false))
			}
		}
	}

	keys := make([]int64, 0, len(buckets))
	for ts := range buckets {
		keys = append(keys, ts)
	}
	sort.Slice(keys, func(i, j int) bool { return keys[i] < keys[j] })

	points := make([]MetricPoint, 0, len(keys))
	for _, k := range keys {
		acc := buckets[k]
		pt := MetricPoint{
			TimestampMs:        acc.ts,
			GenTokPerSec:       round2(acc.gen),
			PromptTokPerSec:    round2(acc.prompt),
			ReqPerSec:          round2(acc.req),
			DeltaRequests:      acc.deltaReq,
			TotalRequests:      acc.totalReq,
			Running:            round2(acc.running),
			Waiting:            round2(acc.waiting),
			WaitingCapacity:    round2(acc.waitingCap),
			WaitingDeferred:    round2(acc.waitingDef),
			HasWaitingByReason: acc.hasReason,
			KvCachePct:         round2(acc.sumKV / acc.count),
			MaxKvCachePct:      round2(acc.maxKV),
			DeltaPreemptions:   acc.deltaPre,
			TotalPreemptions:   acc.totalPre,
			Diag:               acc.diagAcc.build(true),
		}
		if acc.prefixActiveCnt > 0 {
			v := round2(acc.prefixRateSum / acc.prefixActiveCnt)
			pt.PrefixCacheHitRate = &v
		} else {
			pt.PrefixCacheIdle = true
		}
		acc.latAcc.applyTo(&pt)
		points = append(points, pt)
	}

	return SnapshotResponse{
		NodeID:      "all",
		Range:       rangeStr,
		Summary:     r.ClusterSummary(),
		Points:      points,
		Preemptions: allPreemptions,
		Nodes:       summaries,
	}
}
