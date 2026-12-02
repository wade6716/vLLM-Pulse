package collector

import (
	"context"
	"fmt"
	"math"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/wade6716/vllm-pulse/internal/config"
	"github.com/wade6716/vllm-pulse/internal/metrics"
	"github.com/wade6716/vllm-pulse/internal/promparse"
)

type mockNodeState struct {
	cfg               config.NodeConfig
	modelName         string
	hasSpecDecode     bool
	createdSec        float64
	preemptions       float64
	genTokens         float64
	promptTokens      float64
	prefixHits        float64
	prefixQueries     float64
	ttftBuckets       []float64
	itlBuckets        []float64
	specDrafts        float64
	specDraftTokens   float64
	specAcceptedTotal float64
	specAcceptedPos   [5]float64

	// Extended mock telemetry state
	reqStop, reqLength, reqAbort float64
	localCompute, localCacheHit  float64
	tpotBuckets                  []float64
	e2eBuckets                   []float64
	queueBuckets                 []float64
	prefillBuckets               []float64
	decodeBuckets                []float64
	inferBuckets                 []float64
	promptHistBuckets            []float64
	genHistBuckets               []float64
	prefillKvBuckets             []float64
	iterTokBuckets               []float64
	ttftSum, ttftCnt             float64
	itlSum, itlCnt               float64
	tpotSum, tpotCnt             float64
	e2eSum, e2eCnt               float64
	queueSum, queueCnt           float64
	prefillSum, prefillCnt       float64
	decodeSum, decodeCnt         float64
	inferSum, inferCnt           float64
	promptHistSum, promptHistCnt float64
	genHistSum, genHistCnt       float64
	prefillKvSum, prefillKvCnt   float64
	iterTokSum, iterTokCnt       float64
	toolCalls, toolMiss          float64
	http2xx, http4xx             float64
	httpDurBuckets               []float64
	httpDurSum, httpDurCnt       float64
	httpReqBytes, httpRespBytes  float64
	procCpuSec, gcCollections    float64
	gcObjects                    float64
}

var (
	ttftBounds      = []float64{0.02, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0}
	itlBounds       = []float64{0.005, 0.01, 0.02, 0.035, 0.05, 0.08, 0.12, 0.25}
	stageSecBounds  = []float64{0.3, 0.5, 0.8, 1.0, 2.5, 5.0, 10.0, 20.0, 40.0, 80.0}
	tokBounds       = []float64{100, 500, 1000, 2000, 5000, 10000, 20000}
	iterTokBounds   = []float64{8, 16, 32, 64, 128, 256, 512, 1024, 2048}
	httpDurBounds   = []float64{0.1, 0.5, 1.0, 2.5, 5.0, 10.0, 30.0, 60.0}
)

// MockNodes returns the 3 built-in mock node definitions.
func MockNodes() []config.NodeConfig {
	return []config.NodeConfig{
		{
			ID:   "mock-qwen3-a100",
			Name: "gpu-a100-01 (Qwen3-27B)",
			URL:  "mock://gpu-a100-01:11435/metrics",
		},
		{
			ID:   "mock-llama3-h100",
			Name: "gpu-h100-02 (Llama-3.3-70B)",
			URL:  "mock://gpu-h100-02:11435/metrics",
		},
		{
			ID:   "mock-deepseek-l40",
			Name: "gpu-l40s-03 (DeepSeek-R1-32B)",
			URL:  "mock://gpu-l40s-03:11435/metrics",
		},
	}
}

type mockTriggerReq struct {
	nodeID string
	done   chan int
}

// MockRunner emits realistic Prometheus exposition metrics for 3 simulated vLLM nodes
// and feeds them through the exact same promparse -> MetricEngine -> RingBuffer pipeline.
type MockRunner struct {
	mu        sync.Mutex
	registry  *metrics.Registry
	settings  metrics.ScrapeSettings
	onPreempt PreemptionSink
	states    []*mockNodeState
	wakeCh    chan struct{}
	triggerCh chan mockTriggerReq
	running   atomic.Bool
}

// NewMockRunner creates a MockRunner with fixed-interval scraping and pre-warms 120 seconds of history.
func NewMockRunner(registry *metrics.Registry, interval time.Duration, onPreempt PreemptionSink) *MockRunner {
	return NewMockRunnerWithSettings(registry, metrics.ScrapeSettings{
		IntervalMs:     interval.Milliseconds(),
		Adaptive:       false,
		IdleIntervalMs: 10000,
		IdleAfterSec:   30,
	}, onPreempt)
}

// NewMockRunnerWithSettings creates a MockRunner supporting active and adaptive idle polling.
func NewMockRunnerWithSettings(registry *metrics.Registry, settings metrics.ScrapeSettings, onPreempt PreemptionSink) *MockRunner {
	nowSec := float64(time.Now().Unix())
	states := []*mockNodeState{
		{
			cfg:               MockNodes()[0],
			modelName:         "Qwen3-27B-FP8",
			hasSpecDecode:     true,
			createdSec:        nowSec - 142310,
			preemptions:       7231.0, // Exercises first-scrape baseline protection
			genTokens:         1842000,
			promptTokens:      9210000,
			prefixHits:        320000,
			prefixQueries:     480000,
			ttftBuckets:       make([]float64, len(ttftBounds)+1),
			itlBuckets:        make([]float64, len(itlBounds)+1),
			tpotBuckets:       make([]float64, len(itlBounds)+1),
			e2eBuckets:        make([]float64, len(stageSecBounds)+1),
			queueBuckets:      make([]float64, len(stageSecBounds)+1),
			prefillBuckets:    make([]float64, len(stageSecBounds)+1),
			decodeBuckets:     make([]float64, len(stageSecBounds)+1),
			inferBuckets:      make([]float64, len(stageSecBounds)+1),
			promptHistBuckets: make([]float64, len(tokBounds)+1),
			genHistBuckets:    make([]float64, len(tokBounds)+1),
			prefillKvBuckets:  make([]float64, len(tokBounds)+1),
			iterTokBuckets:    make([]float64, len(iterTokBounds)+1),
			httpDurBuckets:    make([]float64, len(httpDurBounds)+1),
			specDrafts:        120000,
			specDraftTokens:   600000,
			specAcceptedTotal: 396000,
			reqStop:           199480,
			reqLength:         808,
			localCompute:      6100000,
			localCacheHit:     3110000,
			toolCalls:         92,
			toolMiss:          200193,
			http2xx:           200288,
			http4xx:           5,
			httpReqBytes:      1.83e9,
			httpRespBytes:     1.14e9,
			procCpuSec:        9200.0,
			gcCollections:     34596,
			gcObjects:         6810765,
		},
		{
			cfg:               MockNodes()[1],
			modelName:         "Llama-3.3-70B-FP8",
			hasSpecDecode:     false,
			createdSec:        nowSec - 498120,
			preemptions:       412.0,
			genTokens:         4210000,
			promptTokens:      15800000,
			prefixHits:        610000,
			prefixQueries:     820000,
			ttftBuckets:       make([]float64, len(ttftBounds)+1),
			itlBuckets:        make([]float64, len(itlBounds)+1),
			tpotBuckets:       make([]float64, len(itlBounds)+1),
			e2eBuckets:        make([]float64, len(stageSecBounds)+1),
			queueBuckets:      make([]float64, len(stageSecBounds)+1),
			prefillBuckets:    make([]float64, len(stageSecBounds)+1),
			decodeBuckets:     make([]float64, len(stageSecBounds)+1),
			inferBuckets:      make([]float64, len(stageSecBounds)+1),
			promptHistBuckets: make([]float64, len(tokBounds)+1),
			genHistBuckets:    make([]float64, len(tokBounds)+1),
			prefillKvBuckets:  make([]float64, len(tokBounds)+1),
			iterTokBuckets:    make([]float64, len(iterTokBounds)+1),
			httpDurBuckets:    make([]float64, len(httpDurBounds)+1),
			reqStop:           310200,
			reqLength:         420,
			localCompute:      9400000,
			localCacheHit:     6400000,
			toolCalls:         1240,
			toolMiss:          309380,
			http2xx:           310620,
			http4xx:           12,
			httpReqBytes:      3.1e9,
			httpRespBytes:     2.2e9,
			procCpuSec:        14200.0,
			gcCollections:     51200,
			gcObjects:         9400000,
		},
		{
			cfg:               MockNodes()[2],
			modelName:         "DeepSeek-R1-Distill-32B",
			hasSpecDecode:     false,
			createdSec:        nowSec - 84210,
			preemptions:       19.0,
			genTokens:         910000,
			promptTokens:      3400000,
			prefixHits:        120000,
			prefixQueries:     195000,
			ttftBuckets:       make([]float64, len(ttftBounds)+1),
			itlBuckets:        make([]float64, len(itlBounds)+1),
			tpotBuckets:       make([]float64, len(itlBounds)+1),
			e2eBuckets:        make([]float64, len(stageSecBounds)+1),
			queueBuckets:      make([]float64, len(stageSecBounds)+1),
			prefillBuckets:    make([]float64, len(stageSecBounds)+1),
			decodeBuckets:     make([]float64, len(stageSecBounds)+1),
			inferBuckets:      make([]float64, len(stageSecBounds)+1),
			promptHistBuckets: make([]float64, len(tokBounds)+1),
			genHistBuckets:    make([]float64, len(tokBounds)+1),
			prefillKvBuckets:  make([]float64, len(tokBounds)+1),
			iterTokBuckets:    make([]float64, len(iterTokBounds)+1),
			httpDurBuckets:    make([]float64, len(httpDurBounds)+1),
			reqStop:           68400,
			reqLength:         112,
			localCompute:      2100000,
			localCacheHit:     1300000,
			toolCalls:         0,
			toolMiss:          68512,
			http2xx:           68512,
			http4xx:           1,
			httpReqBytes:      6.2e8,
			httpRespBytes:     5.8e8,
			procCpuSec:        4100.0,
			gcCollections:     12800,
			gcObjects:         2400000,
		},
	}

	mr := &MockRunner{
		registry:  registry,
		settings:  NormalizeScrapeSettings(settings),
		onPreempt: onPreempt,
		states:    states,
		wakeCh:    make(chan struct{}, 1),
		triggerCh: make(chan mockTriggerReq, 4),
	}
	mr.warmup(120)
	return mr
}

// Settings returns the current normalized mock scrape settings.
func (m *MockRunner) Settings() metrics.ScrapeSettings {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.settings
}

// UpdateSettings updates mock polling settings at runtime and wakes the runner immediately.
func (m *MockRunner) UpdateSettings(s metrics.ScrapeSettings) {
	norm := NormalizeScrapeSettings(s)
	m.mu.Lock()
	m.settings = norm
	m.mu.Unlock()
	select {
	case m.wakeCh <- struct{}{}:
	default:
	}
}

// TriggerNow immediately steps the target mock node (or all nodes when nodeID is "" or "all")
// while preserving adaptive idle state semantics.
func (m *MockRunner) TriggerNow(ctx context.Context, nodeID string) int {
	if !m.running.Load() {
		now := time.Now()
		count := 0
		for idx, s := range m.states {
			if nodeID != "" && nodeID != "all" && s.cfg.ID != nodeID {
				continue
			}
			m.stepNodeAt(idx, now, true)
			count++
		}
		return count
	}

	done := make(chan int, 1)
	waitCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()

	select {
	case m.triggerCh <- mockTriggerReq{nodeID: nodeID, done: done}:
	case <-waitCtx.Done():
		return 0
	}

	select {
	case n := <-done:
		return n
	case <-waitCtx.Done():
		return 0
	}
}

func (m *MockRunner) warmup(seconds int) {
	now := time.Now().Truncate(time.Second)
	for i := seconds; i >= 1; i-- {
		ts := now.Add(-time.Duration(i) * time.Second)
		for idx := range m.states {
			m.stepNodeAt(idx, ts, false)
		}
	}
}

// Start runs the adaptive per-node mock loop until ctx is cancelled.
func (m *MockRunner) Start(ctx context.Context) {
	m.running.Store(true)
	defer m.running.Store(false)

	n := len(m.states)
	nextDue := make([]time.Time, n)
	idleSince := make([]time.Time, n)
	now := time.Now()
	for i := 0; i < n; i++ {
		nextDue[i] = now
	}

	ticker := time.NewTicker(200 * time.Millisecond)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case req := <-m.triggerCh:
			st := m.Settings()
			now := time.Now()
			count := 0
			for idx, s := range m.states {
				if req.nodeID != "" && req.nodeID != "all" && s.cfg.ID != req.nodeID {
					continue
				}
				m.stepNodeAt(idx, now, true)
				eng, ok := m.registry.Get(s.cfg.ID)
				active := ok && eng.LastTickActive()
				mode, wait := computeNextScrapeWait(st, active, &idleSince[idx], now)
				if ok {
					eng.SetScrapeState(mode, wait.Milliseconds())
				}
				nextDue[idx] = now.Add(wait)
				count++
			}
			req.done <- count
		case <-m.wakeCh:
			st := m.Settings()
			now := time.Now()
			for idx, s := range m.states {
				eng, ok := m.registry.Get(s.cfg.ID)
				if !ok {
					continue
				}
				active := eng.LastTickActive()
				mode, wait := computeNextScrapeWait(st, active, &idleSince[idx], now)
				eng.SetScrapeState(mode, wait.Milliseconds())
				nextDue[idx] = now
			}
		case now := <-ticker.C:
			st := m.Settings()
			for idx, s := range m.states {
				if now.Before(nextDue[idx]) {
					continue
				}
				m.stepNodeAt(idx, now, true)
				eng, ok := m.registry.Get(s.cfg.ID)
				active := ok && eng.LastTickActive()
				mode, wait := computeNextScrapeWait(st, active, &idleSince[idx], now)
				if ok {
					eng.SetScrapeState(mode, wait.Milliseconds())
				}
				nextDue[idx] = now.Add(wait)
			}
		}
	}
}

func (m *MockRunner) stepNodeAt(idx int, ts time.Time, emitEvents bool) {
	sec := ts.Unix()
	tsMs := ts.UnixMilli()
	st := m.states[idx]

	promText := m.advanceAndFormat(idx, st, sec)
	samples, err := promparse.Parse(strings.NewReader(promText))
	if err != nil {
		return
	}
	eng, ok := m.registry.Get(st.cfg.ID)
	if !ok {
		return
	}
	// Realistic sub-15ms mock scrape time.
	scrapeMs := int64(5 + (sec+int64(idx*3))%7)
	_, preemptEv := eng.Ingest(tsMs, samples, scrapeMs)
	if emitEvents && preemptEv != nil && m.onPreempt != nil {
		m.onPreempt(*preemptEv)
	}
}

func (m *MockRunner) advanceAndFormat(idx int, st *mockNodeState, sec int64) string {
	var (
		running      float64
		waitingCap   float64
		waitingDef   float64
		kvFrac       float64
		genDelta     float64
		promptDelta  float64
		queryDelta   float64
		hitDelta     float64
		preemptDelta float64
		ttftScale    float64 = 1.0
		itlScale     float64 = 1.0
	)

	switch idx {
	case 0:
		// Node 1 (Qwen3-27B + Spec Decode): 60s cycle showing Normal -> Amber (75-84%) -> Red KV > 85% + Preemption spike -> Recovery
		phase := sec % 60
		wave := math.Sin(float64(sec) * 0.22)
		switch {
		case phase < 28:
			// Normal calm operation
			kvFrac = 0.44 + 0.08*wave
			running = 12 + math.Round(3*wave)
			genDelta = 340 + 45*wave
			promptDelta = 820 + 140*math.Cos(float64(sec)*0.18)
			queryDelta = 120
			hitDelta = 88
		case phase < 40:
			// Amber ramp (72% .. 84%)
			prog := float64(phase-28) / 12.0
			kvFrac = 0.72 + prog*0.12
			running = 24 + math.Round(prog*6)
			waitingCap = math.Round(1 + prog*2)
			waitingDef = 1
			genDelta = 460 + 40*wave
			promptDelta = 1450 + 180*wave
			queryDelta = 180
			hitDelta = 112
			ttftScale = 1.6
			itlScale = 1.35
		case phase < 48:
			// Critical KV >= 88%..95% + Preemption spikes!
			prog := float64(phase-40) / 8.0
			kvFrac = 0.89 + 0.05*math.Sin(prog*math.Pi)
			running = 30
			waitingCap = 5 + float64(phase%3)
			waitingDef = 2
			genDelta = 380 + 30*wave
			promptDelta = 1800 + 200*wave
			queryDelta = 210
			hitDelta = 96
			ttftScale = 2.8
			itlScale = 1.9
			if phase == 41 || phase == 44 || phase == 46 {
				preemptDelta = float64(2 + (phase % 2))
			}
		default:
			// Cooling recovery
			prog := float64(phase-48) / 12.0
			kvFrac = 0.78 - prog*0.32
			running = 18 - math.Round(prog*6)
			waitingDef = 1
			genDelta = 350 + 25*wave
			promptDelta = 900 + 90*wave
			queryDelta = 140
			hitDelta = 104
			ttftScale = 1.25
		}

		// Advance spec decode counters
		drafts := 95 + 15*wave
		st.specDrafts += drafts
		st.specDraftTokens += drafts * 5.0
		posRates := [5]float64{0.91, 0.78, 0.61, 0.44, 0.27}
		for p, r := range posRates {
			acc := drafts * (r + 0.03*math.Sin(float64(sec)+float64(p)))
			if acc < 0 {
				acc = 0
			}
			st.specAcceptedPos[p] += acc
			st.specAcceptedTotal += acc
		}

	case 1:
		// Node 2 (Llama-3.3-70B, no spec decode): steady high throughput + periodic single preemption
		wave := math.Sin(float64(sec) * 0.14)
		kvFrac = 0.54 + 0.09*wave
		running = 18 + math.Round(4*wave)
		if sec%90 == 22 {
			preemptDelta = 1
			kvFrac = 0.76
			waitingCap = 1
		}
		genDelta = 520 + 65*wave
		promptDelta = 1120 + 190*math.Cos(float64(sec)*0.11)
		queryDelta = 160
		hitDelta = 132 // ~82.5% hit rate
		ttftScale = 1.15
		itlScale = 1.05

	default:
		// Node 3 (DeepSeek-R1-32B): 35s active burst / 35s idle (Δqueries == 0 -> Prefix Cache IDLE)
		cycle := sec % 70
		if cycle < 35 {
			wave := math.Sin(float64(sec) * 0.25)
			kvFrac = 0.36 + 0.12*wave
			running = 8 + math.Round(3*wave)
			waitingDef = float64(cycle % 2)
			genDelta = 260 + 50*wave
			promptDelta = 640 + 120*wave
			queryDelta = 90
			hitDelta = 54
			ttftScale = 0.9
			itlScale = 0.85
		} else {
			// True idle period: 0 queries, 0 tokens, KV near idle baseline
			kvFrac = 0.06
			running = 0
			genDelta = 0
			promptDelta = 0
			queryDelta = 0
			hitDelta = 0
		}
	}

	st.preemptions += preemptDelta
	st.genTokens += genDelta
	st.promptTokens += promptDelta
	st.prefixQueries += queryDelta
	st.prefixHits += hitDelta

	// Advance extended metrics
	reqDelta := 0.0
	if genDelta > 0 || promptDelta > 0 {
		reqDelta = math.Max(1, math.Round((genDelta+promptDelta)/1600.0))
		if idx == 0 && sec%15 == 0 {
			st.reqLength += 1
		} else {
			st.reqStop += reqDelta
		}
		if queryDelta > 0 {
			hitRatio := hitDelta / queryDelta
			st.localCacheHit += math.Round(promptDelta * hitRatio)
			st.localCompute += math.Round(promptDelta * (1 - hitRatio))
		} else {
			st.localCompute += promptDelta
		}
		if idx < 2 && sec%4 == 0 {
			st.toolCalls += 1
		}
		st.toolMiss += reqDelta
		st.http2xx += reqDelta
		if sec%45 == 0 {
			st.http4xx += 1
		}
		st.httpReqBytes += promptDelta * 4.2
		st.httpRespBytes += genDelta * 4.1
		st.procCpuSec += 0.28 + 0.08*math.Sin(float64(sec))
		if sec%10 == 0 {
			st.gcCollections += 1
			st.gcObjects += 180
		}

		// Populate histograms
		ttftMed := 0.085 * ttftScale
		itlMed := 0.018 * itlScale
		if st.hasSpecDecode {
			itlMed = 0.042 * itlScale // Spec decode step latency > per-token TPOT
		}
		tpotMed := 0.018 * itlScale
		queueMed := 0.15 * ttftScale
		if waitingCap > 0 {
			queueMed = (1.2 + waitingCap*0.45)
		}
		prefillMed := 0.35 * ttftScale
		decodeMed := 14.0 * itlScale
		inferMed := prefillMed + decodeMed
		e2eMed := queueMed + inferMed

		addHistogramSample(st.ttftBuckets, ttftBounds, ttftMed, reqDelta*4)
		st.ttftSum += ttftMed * reqDelta * 4
		st.ttftCnt += reqDelta * 4

		addHistogramSample(st.itlBuckets, itlBounds, itlMed, 25)
		st.itlSum += itlMed * 25
		st.itlCnt += 25

		addHistogramSample(st.tpotBuckets, itlBounds, tpotMed, reqDelta*4)
		st.tpotSum += tpotMed * reqDelta * 4
		st.tpotCnt += reqDelta * 4

		addHistogramSample(st.queueBuckets, stageSecBounds, queueMed, reqDelta)
		st.queueSum += queueMed * reqDelta
		st.queueCnt += reqDelta

		addHistogramSample(st.prefillBuckets, stageSecBounds, prefillMed, reqDelta)
		st.prefillSum += prefillMed * reqDelta
		st.prefillCnt += reqDelta

		addHistogramSample(st.decodeBuckets, stageSecBounds, decodeMed, reqDelta)
		st.decodeSum += decodeMed * reqDelta
		st.decodeCnt += reqDelta

		addHistogramSample(st.inferBuckets, stageSecBounds, inferMed, reqDelta)
		st.inferSum += inferMed * reqDelta
		st.inferCnt += reqDelta

		addHistogramSample(st.e2eBuckets, stageSecBounds, e2eMed, reqDelta)
		st.e2eSum += e2eMed * reqDelta
		st.e2eCnt += reqDelta

		addHistogramSample(st.promptHistBuckets, tokBounds, 1800, reqDelta)
		st.promptHistSum += 1800 * reqDelta
		st.promptHistCnt += reqDelta

		addHistogramSample(st.genHistBuckets, tokBounds, 950, reqDelta)
		st.genHistSum += 950 * reqDelta
		st.genHistCnt += reqDelta

		addHistogramSample(st.prefillKvBuckets, tokBounds, 1100, reqDelta)
		st.prefillKvSum += 1100 * reqDelta
		st.prefillKvCnt += reqDelta

		iterWeight := 22.0
		batchSize := 32.0 + running*1.5
		addHistogramSample(st.iterTokBuckets, iterTokBounds, batchSize, iterWeight)
		st.iterTokSum += batchSize * iterWeight
		st.iterTokCnt += iterWeight

		addHistogramSample(st.httpDurBuckets, httpDurBounds, e2eMed, reqDelta)
		st.httpDurSum += e2eMed * reqDelta
		st.httpDurCnt += reqDelta
	} else {
		st.procCpuSec += 0.03
	}

	var sb strings.Builder
	lbl := fmt.Sprintf(`engine="0",model_name="%s"`, st.modelName)
	sb.WriteString(fmt.Sprintf("vllm:num_requests_running{%s} %.1f\n", lbl, running))
	sb.WriteString(fmt.Sprintf("vllm:num_requests_waiting{%s} %.1f\n", lbl, waitingCap+waitingDef))
	sb.WriteString(fmt.Sprintf("vllm:num_requests_waiting_by_reason{%s,reason=\"capacity\"} %.1f\n", lbl, waitingCap))
	sb.WriteString(fmt.Sprintf("vllm:num_requests_waiting_by_reason{%s,reason=\"deferred\"} %.1f\n", lbl, waitingDef))
	sb.WriteString(fmt.Sprintf("vllm:kv_cache_usage_perc{%s} %.6f\n", lbl, kvFrac))
	sb.WriteString(fmt.Sprintf("vllm:num_preemptions_total{%s} %.1f\n", lbl, st.preemptions))
	sb.WriteString(fmt.Sprintf("vllm:num_preemptions_created{%s} %.6e\n", lbl, st.createdSec))
	sb.WriteString(fmt.Sprintf("vllm:generation_tokens_total{%s} %.1f\n", lbl, st.genTokens))
	sb.WriteString(fmt.Sprintf("vllm:prompt_tokens_total{%s} %.1f\n", lbl, st.promptTokens))
	sb.WriteString(fmt.Sprintf("vllm:prefix_cache_hits_total{%s} %.1f\n", lbl, st.prefixHits))
	sb.WriteString(fmt.Sprintf("vllm:prefix_cache_queries_total{%s} %.1f\n", lbl, st.prefixQueries))

	// Sleep state & Cache Config
	sb.WriteString(fmt.Sprintf("vllm:engine_sleep_state{%s,sleep_state=\"awake\"} 1.0\n", lbl))
	sb.WriteString(fmt.Sprintf("vllm:engine_sleep_state{%s,sleep_state=\"weights_offloaded\"} 0.0\n", lbl))
	sb.WriteString(fmt.Sprintf("vllm:engine_sleep_state{%s,sleep_state=\"discard_all\"} 0.0\n", lbl))
	kvTokens := "275251"
	gpuBlocks := "357"
	blockSize := "800"
	maxConc := "1.05"
	if idx == 1 {
		kvTokens = "524288"
		gpuBlocks = "1024"
		blockSize = "512"
		maxConc = "8.50"
	} else if idx == 2 {
		kvTokens = "131072"
		gpuBlocks = "512"
		blockSize = "256"
		maxConc = "4.20"
	}
	sb.WriteString(fmt.Sprintf("vllm:cache_config_info{block_size=\"%s\",cache_dtype=\"auto\",enable_prefix_caching=\"True\",engine=\"0\",gpu_memory_utilization=\"0.95\",kv_cache_max_concurrency=\"%s\",kv_cache_size_tokens=\"%s\",kv_offloading_backend=\"native\",num_gpu_blocks=\"%s\",prefix_caching_hash_algo=\"sha256\"} 1.0\n", blockSize, maxConc, kvTokens, gpuBlocks))

	// Request finish reasons & Prompt sources
	sb.WriteString(fmt.Sprintf("vllm:request_success_total{%s,finished_reason=\"stop\"} %.1f\n", lbl, st.reqStop))
	sb.WriteString(fmt.Sprintf("vllm:request_success_total{%s,finished_reason=\"length\"} %.1f\n", lbl, st.reqLength))
	sb.WriteString(fmt.Sprintf("vllm:request_success_total{%s,finished_reason=\"abort\"} %.1f\n", lbl, st.reqAbort))
	sb.WriteString(fmt.Sprintf("vllm:request_success_total{%s,finished_reason=\"error\"} 0.0\n", lbl))
	sb.WriteString(fmt.Sprintf("vllm:request_success_total{%s,finished_reason=\"repetition\"} 0.0\n", lbl))
	sb.WriteString(fmt.Sprintf("vllm:prompt_tokens_by_source_total{%s,source=\"local_compute\"} %.1f\n", lbl, st.localCompute))
	sb.WriteString(fmt.Sprintf("vllm:prompt_tokens_by_source_total{%s,source=\"local_cache_hit\"} %.1f\n", lbl, st.localCacheHit))
	sb.WriteString(fmt.Sprintf("vllm:prompt_tokens_by_source_total{%s,source=\"external_kv_transfer\"} 0.0\n", lbl))
	sb.WriteString(fmt.Sprintf("vllm:prompt_tokens_cached_total{%s} %.1f\n", lbl, st.localCacheHit))
	sb.WriteString(fmt.Sprintf("vllm:external_prefix_cache_queries_total{%s} 0.0\n", lbl))
	sb.WriteString(fmt.Sprintf("vllm:external_prefix_cache_hits_total{%s} 0.0\n", lbl))
	sb.WriteString(fmt.Sprintf("vllm:mm_cache_queries_total{%s} 0.0\n", lbl))
	sb.WriteString(fmt.Sprintf("vllm:mm_cache_hits_total{%s} 0.0\n", lbl))

	writeHist(&sb, "vllm:time_to_first_token_seconds", lbl, ttftBounds, st.ttftBuckets, st.ttftSum, st.ttftCnt)
	writeHist(&sb, "vllm:inter_token_latency_seconds", lbl, itlBounds, st.itlBuckets, st.itlSum, st.itlCnt)
	writeHist(&sb, "vllm:request_time_per_output_token_seconds", lbl, itlBounds, st.tpotBuckets, st.tpotSum, st.tpotCnt)
	writeHist(&sb, "vllm:e2e_request_latency_seconds", lbl, stageSecBounds, st.e2eBuckets, st.e2eSum, st.e2eCnt)
	writeHist(&sb, "vllm:request_queue_time_seconds", lbl, stageSecBounds, st.queueBuckets, st.queueSum, st.queueCnt)
	writeHist(&sb, "vllm:request_prefill_time_seconds", lbl, stageSecBounds, st.prefillBuckets, st.prefillSum, st.prefillCnt)
	writeHist(&sb, "vllm:request_decode_time_seconds", lbl, stageSecBounds, st.decodeBuckets, st.decodeSum, st.decodeCnt)
	writeHist(&sb, "vllm:request_inference_time_seconds", lbl, stageSecBounds, st.inferBuckets, st.inferSum, st.inferCnt)
	writeHist(&sb, "vllm:request_prompt_tokens", lbl, tokBounds, st.promptHistBuckets, st.promptHistSum, st.promptHistCnt)
	writeHist(&sb, "vllm:request_generation_tokens", lbl, tokBounds, st.genHistBuckets, st.genHistSum, st.genHistCnt)
	writeHist(&sb, "vllm:request_prefill_kv_computed_tokens", lbl, tokBounds, st.prefillKvBuckets, st.prefillKvSum, st.prefillKvCnt)
	writeHist(&sb, "vllm:iteration_tokens_total", lbl, iterTokBounds, st.iterTokBuckets, st.iterTokSum, st.iterTokCnt)

	totalReqCnt := math.Max(1, st.reqStop+st.reqLength)
	sb.WriteString(fmt.Sprintf("vllm:request_max_num_generation_tokens_count{%s} %.0f\n", lbl, totalReqCnt))
	sb.WriteString(fmt.Sprintf("vllm:request_max_num_generation_tokens_sum{%s} %.0f\n", lbl, totalReqCnt*950))
	sb.WriteString(fmt.Sprintf("vllm:request_params_max_tokens_count{%s} %.0f\n", lbl, totalReqCnt))
	sb.WriteString(fmt.Sprintf("vllm:request_params_max_tokens_sum{%s} %.0f\n", lbl, totalReqCnt*16384))
	sb.WriteString(fmt.Sprintf("vllm:request_params_n_count{%s} %.0f\n", lbl, totalReqCnt))
	sb.WriteString(fmt.Sprintf("vllm:request_params_n_sum{%s} %.0f\n", lbl, totalReqCnt))

	if st.hasSpecDecode {
		sb.WriteString(fmt.Sprintf("vllm:spec_decode_num_drafts_total{%s} %.1f\n", lbl, st.specDrafts))
		sb.WriteString(fmt.Sprintf("vllm:spec_decode_num_draft_tokens_total{%s} %.1f\n", lbl, st.specDraftTokens))
		sb.WriteString(fmt.Sprintf("vllm:spec_decode_num_accepted_tokens_total{%s} %.1f\n", lbl, st.specAcceptedTotal))
		for pos := 0; pos < len(st.specAcceptedPos); pos++ {
			sb.WriteString(fmt.Sprintf("vllm:spec_decode_num_accepted_tokens_per_pos_total{%s,position=\"%d\"} %.1f\n", lbl, pos, st.specAcceptedPos[pos]))
		}
	}

	// Tool call parser, MFU, HTTP, Process/Python
	sb.WriteString(fmt.Sprintf("vllm:tool_call_parser_invocations_total{mode=\"non_streaming\",model_name=\"%s\",outcome=\"tool_call\",request_type=\"chat_completions\"} %.1f\n", st.modelName, st.toolCalls))
	sb.WriteString(fmt.Sprintf("vllm:tool_call_parser_invocations_total{mode=\"non_streaming\",model_name=\"%s\",outcome=\"no_tool_call\",request_type=\"chat_completions\"} %.1f\n", st.modelName, st.toolMiss))
	sb.WriteString(fmt.Sprintf("vllm:estimated_flops_per_gpu_total{%s} 0.0\n", lbl))
	sb.WriteString(fmt.Sprintf("vllm:estimated_read_bytes_per_gpu_total{%s} 0.0\n", lbl))
	sb.WriteString(fmt.Sprintf("vllm:estimated_write_bytes_per_gpu_total{%s} 0.0\n", lbl))

	sb.WriteString(fmt.Sprintf("http_requests_total{handler=\"/v1/chat/completions\",method=\"POST\",status=\"2xx\"} %.1f\n", st.http2xx))
	sb.WriteString(fmt.Sprintf("http_requests_total{handler=\"/v1/models\",method=\"GET\",status=\"2xx\"} 142.0\n"))
	sb.WriteString(fmt.Sprintf("http_requests_total{handler=\"none\",method=\"GET\",status=\"4xx\"} %.1f\n", st.http4xx))
	writeHist(&sb, "http_request_duration_highr_seconds", "", httpDurBounds, st.httpDurBuckets, st.httpDurSum, st.httpDurCnt)
	sb.WriteString(fmt.Sprintf("http_request_duration_seconds_count{handler=\"/v1/chat/completions\",method=\"POST\"} %.0f\n", st.http2xx))
	sb.WriteString(fmt.Sprintf("http_request_duration_seconds_sum{handler=\"/v1/chat/completions\",method=\"POST\"} %.2f\n", st.httpDurSum))
	sb.WriteString(fmt.Sprintf("http_request_size_bytes_count{handler=\"/v1/chat/completions\"} %.0f\n", st.http2xx))
	sb.WriteString(fmt.Sprintf("http_request_size_bytes_sum{handler=\"/v1/chat/completions\"} %.0f\n", st.httpReqBytes))
	sb.WriteString(fmt.Sprintf("http_response_size_bytes_count{handler=\"/v1/chat/completions\"} %.0f\n", st.http2xx))
	sb.WriteString(fmt.Sprintf("http_response_size_bytes_sum{handler=\"/v1/chat/completions\"} %.0f\n", st.httpRespBytes))

	sb.WriteString("python_info{implementation=\"CPython\",major=\"3\",minor=\"12\",patchlevel=\"3\",version=\"3.12.3\"} 1.0\n")
	sb.WriteString(fmt.Sprintf("python_gc_collections_total{generation=\"0\"} %.1f\n", st.gcCollections))
	sb.WriteString(fmt.Sprintf("python_gc_objects_collected_total{generation=\"0\"} %.1f\n", st.gcObjects))
	sb.WriteString("python_gc_objects_uncollectable_total{generation=\"0\"} 0.0\n")
	sb.WriteString("process_resident_memory_bytes 2754494464.0\n")
	sb.WriteString("process_virtual_memory_bytes 27518246912.0\n")
	sb.WriteString(fmt.Sprintf("process_start_time_seconds %.1f\n", st.createdSec))
	sb.WriteString(fmt.Sprintf("process_cpu_seconds_total %.2f\n", st.procCpuSec))
	sb.WriteString("process_open_fds 146.0\n")
	sb.WriteString("process_max_fds 65535.0\n")

	return sb.String()
}

func writeHist(sb *strings.Builder, base, lbl string, bounds []float64, buckets []float64, sum, cnt float64) {
	prefix := ""
	if lbl != "" {
		prefix = lbl + ","
	}
	for i, b := range bounds {
		sb.WriteString(fmt.Sprintf("%s_bucket{%sle=\"%g\"} %.0f\n", base, prefix, b, buckets[i]))
	}
	sb.WriteString(fmt.Sprintf("%s_bucket{%sle=\"+Inf\"} %.0f\n", base, prefix, buckets[len(bounds)]))
	if lbl != "" {
		sb.WriteString(fmt.Sprintf("%s_count{%s} %.0f\n", base, lbl, cnt))
		sb.WriteString(fmt.Sprintf("%s_sum{%s} %.3f\n", base, lbl, sum))
	} else {
		sb.WriteString(fmt.Sprintf("%s_count %.0f\n", base, cnt))
		sb.WriteString(fmt.Sprintf("%s_sum %.3f\n", base, sum))
	}
}

func addHistogramSample(buckets []float64, bounds []float64, medianSec float64, weight float64) {
	// Distribute weight around medianSec into cumulative buckets.
	for i, b := range bounds {
		ratio := b / (b + medianSec)
		buckets[i] += math.Round(weight * ratio)
	}
	buckets[len(bounds)] += weight
}
