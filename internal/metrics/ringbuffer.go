package metrics

import (
	"math"
	"sort"
	"sync"
	"time"
)

const (
	// HighFreqCapacity stores 15 minutes at 1s resolution (900 points).
	HighFreqCapacity = 900
	// PreemptionCapacity stores the most recent 500 preemption events per node.
	PreemptionCapacity = 500
)

// rawTick stores a 1s computed MetricPoint alongside reset-safe per-tick deltas
// used by sliding-window calculations and 1-minute downsampling.
type rawTick struct {
	Point                   MetricPoint
	DurationSec             float64
	DeltaGenTokens          float64
	DeltaPromptTokens       float64
	DeltaPrefixHits         float64
	DeltaPrefixQueries      float64
	TtftDeltaBuckets        map[float64]float64
	ItlDeltaBuckets         map[float64]float64
	DeltaSpecDrafts         float64
	DeltaSpecDraftTokens    float64
	DeltaSpecAcceptedTokens float64
	DeltaSpecAcceptedPerPos map[int]float64

	// Extended counter deltas
	DeltaReqStop            float64
	DeltaReqLength          float64
	DeltaReqAbort           float64
	DeltaReqError           float64
	DeltaReqRepetition      float64
	DeltaPromptLocalCompute float64
	DeltaPromptLocalCache   float64
	DeltaPromptExtKv        float64
	DeltaExtPrefixHits      float64
	DeltaExtPrefixQueries   float64
	DeltaMmHits             float64
	DeltaMmQueries          float64
	DeltaToolCalls          float64
	DeltaToolInvocations    float64
	DeltaMfuFlops           float64
	DeltaMfuReadBytes       float64
	DeltaMfuWriteBytes      float64
	DeltaHttp2xx            float64
	DeltaHttp4xx            float64
	DeltaHttp5xx            float64
	DeltaHttpReqBytes       float64
	DeltaHttpRespBytes      float64
	DeltaProcessCpuSec      float64
	DeltaGcCollections      float64

	// Extended histogram bucket deltas (nil when empty on this tick)
	TpotDeltaBuckets      map[float64]float64
	E2eDeltaBuckets       map[float64]float64
	QueueDeltaBuckets     map[float64]float64
	PrefillDeltaBuckets   map[float64]float64
	DecodeDeltaBuckets    map[float64]float64
	InferenceDeltaBuckets map[float64]float64
	PromptTokDeltaBuckets map[float64]float64
	GenTokDeltaBuckets    map[float64]float64
	PrefillKvDeltaBuckets map[float64]float64
	IterTokDeltaBuckets   map[float64]float64
	HttpDurDeltaBuckets   map[float64]float64

	// Extended histogram _sum / _count deltas
	DeltaTtftSum, DeltaTtftCount                   float64
	DeltaItlSum, DeltaItlCount                     float64
	DeltaTpotSum, DeltaTpotCount                   float64
	DeltaE2eSum, DeltaE2eCount                     float64
	DeltaQueueSum, DeltaQueueCount                 float64
	DeltaPrefillSum, DeltaPrefillCount             float64
	DeltaDecodeSum, DeltaDecodeCount               float64
	DeltaInferenceSum, DeltaInferenceCount         float64
	DeltaPromptTokHistSum, DeltaPromptTokHistCount float64
	DeltaGenTokHistSum, DeltaGenTokHistCount       float64
	DeltaPrefillKvSum, DeltaPrefillKvCount         float64
	DeltaIterTokSum, DeltaIterTokCount             float64
	DeltaHttpDurSum, DeltaHttpDurCount             float64
}

// tickRing is a fixed-capacity circular buffer of rawTick.
type tickRing struct {
	items []rawTick
	head  int
	count int
	cap   int
}

func newTickRing(capacity int) *tickRing {
	return &tickRing{
		items: make([]rawTick, capacity),
		cap:   capacity,
	}
}

func (r *tickRing) push(item rawTick) {
	if r.cap <= 0 {
		return
	}
	if r.count < r.cap {
		idx := (r.head + r.count) % r.cap
		r.items[idx] = item
		r.count++
		return
	}
	r.items[r.head] = item
	r.head = (r.head + 1) % r.cap
}

// forEachNewest iterates from newest to oldest until fn returns false.
func (r *tickRing) forEachNewest(fn func(rawTick) bool) {
	for i := r.count - 1; i >= 0; i-- {
		idx := (r.head + i) % r.cap
		if !fn(r.items[idx]) {
			return
		}
	}
}

// forEachOldest iterates from oldest to newest.
func (r *tickRing) forEachOldest(fn func(rawTick)) {
	for i := 0; i < r.count; i++ {
		idx := (r.head + i) % r.cap
		fn(r.items[idx])
	}
}

func (r *tickRing) latest() (rawTick, bool) {
	if r.count == 0 {
		return rawTick{}, false
	}
	idx := (r.head + r.count - 1) % r.cap
	return r.items[idx], true
}

// pointRing is a fixed-capacity circular buffer of downsampled MetricPoint.
type pointRing struct {
	items []MetricPoint
	head  int
	count int
	cap   int
}

func newPointRing(capacity int) *pointRing {
	return &pointRing{
		items: make([]MetricPoint, capacity),
		cap:   capacity,
	}
}

func (r *pointRing) push(item MetricPoint) {
	if r.cap <= 0 {
		return
	}
	if r.count < r.cap {
		idx := (r.head + r.count) % r.cap
		r.items[idx] = item
		r.count++
		return
	}
	r.items[r.head] = item
	r.head = (r.head + 1) % r.cap
}

func (r *pointRing) slice() []MetricPoint {
	out := make([]MetricPoint, 0, r.count)
	for i := 0; i < r.count; i++ {
		idx := (r.head + i) % r.cap
		out = append(out, r.items[idx])
	}
	return out
}

// preemptionRing is a fixed-capacity circular buffer of PreemptionEvent.
type preemptionRing struct {
	items []PreemptionEvent
	head  int
	count int
	cap   int
}

func newPreemptionRing(capacity int) *preemptionRing {
	return &preemptionRing{
		items: make([]PreemptionEvent, capacity),
		cap:   capacity,
	}
}

func (r *preemptionRing) push(item PreemptionEvent) {
	if r.cap <= 0 {
		return
	}
	if r.count < r.cap {
		idx := (r.head + r.count) % r.cap
		r.items[idx] = item
		r.count++
		return
	}
	r.items[r.head] = item
	r.head = (r.head + 1) % r.cap
}

func (r *preemptionRing) since(minTs int64) []PreemptionEvent {
	out := make([]PreemptionEvent, 0, r.count)
	for i := 0; i < r.count; i++ {
		idx := (r.head + i) % r.cap
		ev := r.items[idx]
		if ev.TimestampMs >= minTs {
			out = append(out, ev)
		}
	}
	return out
}

// DualRingBuffer manages the 1s high-frequency ring, 1m downsampled ring,
// and preemption event ring for a single node.
type DualRingBuffer struct {
	mu          sync.RWMutex
	high        *tickRing
	low         *pointRing
	preemptions *preemptionRing

	currentMinBucket int64
	pendingMinTicks  []rawTick
}

// NewDualRingBuffer creates a DualRingBuffer with 900 1s slots and retentionHours*60 1m slots.
func NewDualRingBuffer(retentionHours int) *DualRingBuffer {
	if retentionHours < 1 {
		retentionHours = 1
	} else if retentionHours > 24 {
		retentionHours = 24
	}
	return NewDualRingBufferWithInterval(time.Duration(retentionHours)*time.Hour, time.Second)
}

// NewDualRingBufferWithInterval sizes the high-frequency ring from scrape interval (15m window)
// and caps the in-memory 1m ring to at most 24h (1440 points).
func NewDualRingBufferWithInterval(retention time.Duration, interval time.Duration) *DualRingBuffer {
	if interval <= 0 {
		interval = time.Second
	}
	hiCap := int((15 * time.Minute) / interval)
	if hiCap < 300 {
		hiCap = 300
	} else if hiCap > 4500 {
		hiCap = 4500
	}

	loCap := int(retention / time.Minute)
	if loCap < 60 {
		loCap = 60
	} else if loCap > 1440 {
		loCap = 1440
	}

	return &DualRingBuffer{
		high:        newTickRing(hiCap),
		low:         newPointRing(loCap),
		preemptions: newPreemptionRing(PreemptionCapacity),
	}
}

// AppendTick pushes a 1s tick, rolls completed minute buckets into the 1m ring,
// records any preemption event, and returns the completed 1m point if a minute boundary rolled.
func (b *DualRingBuffer) AppendTick(t rawTick, ev *PreemptionEvent) *MetricPoint {
	b.mu.Lock()
	defer b.mu.Unlock()

	b.high.push(t)
	if ev != nil {
		b.preemptions.push(*ev)
	}

	var completed *MetricPoint
	minBucket := t.Point.TimestampMs / 60000
	if b.currentMinBucket == 0 {
		b.currentMinBucket = minBucket
	}
	if minBucket != b.currentMinBucket && len(b.pendingMinTicks) > 0 {
		agg := aggregateMinuteTicks(b.currentMinBucket*60000, b.pendingMinTicks)
		b.low.push(agg)
		completed = &agg
		b.pendingMinTicks = b.pendingMinTicks[:0]
		b.currentMinBucket = minBucket
	}
	b.pendingMinTicks = append(b.pendingMinTicks, t)
	return completed
}

// CurrentMinuteSnapshot returns the aggregated in-progress minute bucket for graceful shutdown flush.
func (b *DualRingBuffer) CurrentMinuteSnapshot() *MetricPoint {
	b.mu.RLock()
	defer b.mu.RUnlock()
	if len(b.pendingMinTicks) == 0 {
		return nil
	}
	agg := aggregateMinuteTicks(b.currentMinBucket*60000, b.pendingMinTicks)
	return &agg
}

// Hydrate populates the ring buffers from persisted state on startup.
func (b *DualRingBuffer) Hydrate(highPts []MetricPoint, lowPts []MetricPoint, preemptions []PreemptionEvent) {
	b.mu.Lock()
	defer b.mu.Unlock()

	for _, pt := range highPts {
		b.high.push(rawTick{Point: pt, DurationSec: 1})
	}
	for _, pt := range lowPts {
		b.low.push(pt)
	}
	for _, ev := range preemptions {
		b.preemptions.push(ev)
	}
}

// HighFreqPoints returns all 1s points currently in the 15m ring.
func (b *DualRingBuffer) HighFreqPoints() []MetricPoint {
	b.mu.RLock()
	defer b.mu.RUnlock()

	out := make([]MetricPoint, 0, b.high.count)
	b.high.forEachOldest(func(t rawTick) {
		out = append(out, t.Point)
	})
	return out
}

// LowFreqPoints returns all 1m downsampled points plus the current in-progress minute bucket.
func (b *DualRingBuffer) LowFreqPoints() []MetricPoint {
	b.mu.RLock()
	defer b.mu.RUnlock()

	out := b.low.slice()
	if len(b.pendingMinTicks) > 0 {
		out = append(out, aggregateMinuteTicks(b.currentMinBucket*60000, b.pendingMinTicks))
	}
	return out
}

// PreemptionsSince returns preemption events on or after minTs (milliseconds).
func (b *DualRingBuffer) PreemptionsSince(minTs int64) []PreemptionEvent {
	b.mu.RLock()
	defer b.mu.RUnlock()
	return b.preemptions.since(minTs)
}

// LatestTick returns the most recent rawTick if available.
func (b *DualRingBuffer) LatestTick() (rawTick, bool) {
	b.mu.RLock()
	defer b.mu.RUnlock()
	return b.high.latest()
}

// WindowStats aggregates reset-safe deltas across ticks in [minTs, maxTs].
type WindowStats struct {
	GenTokens          float64
	PromptTokens       float64
	PrefixHits         float64
	PrefixQueries      float64
	TtftBuckets        map[float64]float64
	ItlBuckets         map[float64]float64
	SpecDrafts         float64
	SpecDraftTokens    float64
	SpecAcceptedTokens float64
	SpecAcceptedPerPos map[int]float64
	ElapsedSec         float64
	TickCount          int

	// Extended counter sums
	ReqStop            float64
	ReqLength          float64
	ReqAbort           float64
	ReqError           float64
	ReqRepetition      float64
	PromptLocalCompute float64
	PromptLocalCache   float64
	PromptExtKv        float64
	ExtPrefixHits      float64
	ExtPrefixQueries   float64
	MmHits             float64
	MmQueries          float64
	ToolCalls          float64
	ToolInvocations    float64
	MfuFlops           float64
	MfuReadBytes       float64
	MfuWriteBytes      float64
	Http2xx            float64
	Http4xx            float64
	Http5xx            float64
	HttpReqBytes       float64
	HttpRespBytes      float64
	ProcessCpuSec      float64
	GcCollections      float64

	// Extended histogram buckets
	TpotBuckets      map[float64]float64
	E2eBuckets       map[float64]float64
	QueueBuckets     map[float64]float64
	PrefillBuckets   map[float64]float64
	DecodeBuckets    map[float64]float64
	InferenceBuckets map[float64]float64
	PromptTokBuckets map[float64]float64
	GenTokBuckets    map[float64]float64
	PrefillKvBuckets map[float64]float64
	IterTokBuckets   map[float64]float64
	HttpDurBuckets   map[float64]float64

	// Extended histogram _sum / _count sums
	TtftSum, TtftCount                   float64
	ItlSum, ItlCount                     float64
	TpotSum, TpotCount                   float64
	E2eSum, E2eCount                     float64
	QueueSum, QueueCount                 float64
	PrefillSum, PrefillCount             float64
	DecodeSum, DecodeCount               float64
	InferenceSum, InferenceCount         float64
	PromptTokHistSum, PromptTokHistCount float64
	GenTokHistSum, GenTokHistCount       float64
	PrefillKvSum, PrefillKvCount         float64
	IterTokSum, IterTokCount             float64
	HttpDurSum, HttpDurCount             float64
}

// AggregateWindow collects reset-safe deltas over ticks with ts >= minTs.
// Caller must hold or manage concurrency appropriately if called externally;
// this method acquires RLock.
func (b *DualRingBuffer) AggregateWindow(minTs int64) WindowStats {
	b.mu.RLock()
	defer b.mu.RUnlock()
	return b.aggregateWindowLocked(minTs)
}

func (b *DualRingBuffer) aggregateWindowLocked(minTs int64) WindowStats {
	stats := WindowStats{
		TtftBuckets:        make(map[float64]float64),
		ItlBuckets:         make(map[float64]float64),
		SpecAcceptedPerPos: make(map[int]float64),
		TpotBuckets:        make(map[float64]float64),
		E2eBuckets:         make(map[float64]float64),
		QueueBuckets:       make(map[float64]float64),
		PrefillBuckets:     make(map[float64]float64),
		DecodeBuckets:      make(map[float64]float64),
		InferenceBuckets:   make(map[float64]float64),
		PromptTokBuckets:   make(map[float64]float64),
		GenTokBuckets:      make(map[float64]float64),
		PrefillKvBuckets:   make(map[float64]float64),
		IterTokBuckets:     make(map[float64]float64),
		HttpDurBuckets:     make(map[float64]float64),
	}

	var firstTs, lastTs int64
	var sumDuration float64

	b.high.forEachNewest(func(t rawTick) bool {
		if t.Point.TimestampMs < minTs {
			return false
		}
		if stats.TickCount == 0 {
			lastTs = t.Point.TimestampMs
		}
		firstTs = t.Point.TimestampMs
		stats.TickCount++
		sumDuration += t.DurationSec

		stats.GenTokens += t.DeltaGenTokens
		stats.PromptTokens += t.DeltaPromptTokens
		stats.PrefixHits += t.DeltaPrefixHits
		stats.PrefixQueries += t.DeltaPrefixQueries

		mergeBucketsInto(stats.TtftBuckets, t.TtftDeltaBuckets)
		mergeBucketsInto(stats.ItlBuckets, t.ItlDeltaBuckets)

		stats.SpecDrafts += t.DeltaSpecDrafts
		stats.SpecDraftTokens += t.DeltaSpecDraftTokens
		stats.SpecAcceptedTokens += t.DeltaSpecAcceptedTokens
		for pos, val := range t.DeltaSpecAcceptedPerPos {
			stats.SpecAcceptedPerPos[pos] += val
		}

		stats.ReqStop += t.DeltaReqStop
		stats.ReqLength += t.DeltaReqLength
		stats.ReqAbort += t.DeltaReqAbort
		stats.ReqError += t.DeltaReqError
		stats.ReqRepetition += t.DeltaReqRepetition
		stats.PromptLocalCompute += t.DeltaPromptLocalCompute
		stats.PromptLocalCache += t.DeltaPromptLocalCache
		stats.PromptExtKv += t.DeltaPromptExtKv
		stats.ExtPrefixHits += t.DeltaExtPrefixHits
		stats.ExtPrefixQueries += t.DeltaExtPrefixQueries
		stats.MmHits += t.DeltaMmHits
		stats.MmQueries += t.DeltaMmQueries
		stats.ToolCalls += t.DeltaToolCalls
		stats.ToolInvocations += t.DeltaToolInvocations
		stats.MfuFlops += t.DeltaMfuFlops
		stats.MfuReadBytes += t.DeltaMfuReadBytes
		stats.MfuWriteBytes += t.DeltaMfuWriteBytes
		stats.Http2xx += t.DeltaHttp2xx
		stats.Http4xx += t.DeltaHttp4xx
		stats.Http5xx += t.DeltaHttp5xx
		stats.HttpReqBytes += t.DeltaHttpReqBytes
		stats.HttpRespBytes += t.DeltaHttpRespBytes
		stats.ProcessCpuSec += t.DeltaProcessCpuSec
		stats.GcCollections += t.DeltaGcCollections

		mergeBucketsInto(stats.TpotBuckets, t.TpotDeltaBuckets)
		mergeBucketsInto(stats.E2eBuckets, t.E2eDeltaBuckets)
		mergeBucketsInto(stats.QueueBuckets, t.QueueDeltaBuckets)
		mergeBucketsInto(stats.PrefillBuckets, t.PrefillDeltaBuckets)
		mergeBucketsInto(stats.DecodeBuckets, t.DecodeDeltaBuckets)
		mergeBucketsInto(stats.InferenceBuckets, t.InferenceDeltaBuckets)
		mergeBucketsInto(stats.PromptTokBuckets, t.PromptTokDeltaBuckets)
		mergeBucketsInto(stats.GenTokBuckets, t.GenTokDeltaBuckets)
		mergeBucketsInto(stats.PrefillKvBuckets, t.PrefillKvDeltaBuckets)
		mergeBucketsInto(stats.IterTokBuckets, t.IterTokDeltaBuckets)
		mergeBucketsInto(stats.HttpDurBuckets, t.HttpDurDeltaBuckets)

		stats.TtftSum += t.DeltaTtftSum
		stats.TtftCount += t.DeltaTtftCount
		stats.ItlSum += t.DeltaItlSum
		stats.ItlCount += t.DeltaItlCount
		stats.TpotSum += t.DeltaTpotSum
		stats.TpotCount += t.DeltaTpotCount
		stats.E2eSum += t.DeltaE2eSum
		stats.E2eCount += t.DeltaE2eCount
		stats.QueueSum += t.DeltaQueueSum
		stats.QueueCount += t.DeltaQueueCount
		stats.PrefillSum += t.DeltaPrefillSum
		stats.PrefillCount += t.DeltaPrefillCount
		stats.DecodeSum += t.DeltaDecodeSum
		stats.DecodeCount += t.DeltaDecodeCount
		stats.InferenceSum += t.DeltaInferenceSum
		stats.InferenceCount += t.DeltaInferenceCount
		stats.PromptTokHistSum += t.DeltaPromptTokHistSum
		stats.PromptTokHistCount += t.DeltaPromptTokHistCount
		stats.GenTokHistSum += t.DeltaGenTokHistSum
		stats.GenTokHistCount += t.DeltaGenTokHistCount
		stats.PrefillKvSum += t.DeltaPrefillKvSum
		stats.PrefillKvCount += t.DeltaPrefillKvCount
		stats.IterTokSum += t.DeltaIterTokSum
		stats.IterTokCount += t.DeltaIterTokCount
		stats.HttpDurSum += t.DeltaHttpDurSum
		stats.HttpDurCount += t.DeltaHttpDurCount
		return true
	})

	if sumDuration > 0 {
		stats.ElapsedSec = sumDuration
	} else if stats.TickCount > 1 && lastTs > firstTs {
		// Fallback for hydrated ticks without recorded DurationSec.
		stats.ElapsedSec = float64(lastTs-firstTs)/1000.0 + 1.0
	} else if stats.TickCount > 0 {
		stats.ElapsedSec = 1.0
	}
	return stats
}

func mergeBucketsInto(dst, src map[float64]float64) {
	if len(src) == 0 {
		return
	}
	for le, v := range src {
		if v > 0 {
			dst[le] += v
		}
	}
}

func aggregateMinuteTicks(bucketTs int64, ticks []rawTick) MetricPoint {
	n := float64(len(ticks))
	var (
		sumGen, sumPrompt, sumReq      float64
		sumDeltaReq                    float64
		sumRun, sumWait, sumCap, sumDf float64
		sumKV, maxKV                   float64
		sumDeltaPreempt                float64
		sumPrefixHits, sumPrefixQ      float64
		hasWaitingByReason             bool
		sumDuration                    float64

		// Spec decode minute accumulators
		hasSpec        bool
		specDrafts     float64
		specDraftTok   float64
		specAccTok     float64
		specPerPos     = make(map[int]float64)

		// Diagnostic minute accumulators
		hasDiag                                                   bool
		sumStop, sumLength, sumAbort, sumError, sumRep            float64
		sumLocalComp, sumLocalCache, sumExtKv                     float64
		sumToolCalls, sumToolInv                                  float64
		sumMfuFlops, sumMfuRead, sumMfuWrite                      float64
		sumH2, sumH4, sumH5, sumHReqBytes, sumHRespBytes          float64
		sumProcCpu, sumGcCols                                     float64
		sumPromptHist, cntPromptHist                              float64
		sumGenHist, cntGenHist                                    float64
		sumPrefillKv, cntPrefillKv                                float64
		sumIterTok, cntIterTok                                    float64
		sumRss, cntRss, sumOpenFds, maxFdsVal, cntFds             float64
		hasCpuSample                                              bool
		fallbackAvgPrompt, fallbackAvgGen, fallbackAvgPrefillKv   optMean
		fallbackAvgIter, fallbackPromptP95, fallbackGenP95        optMean
		fallbackHttpP50, fallbackHttpP95, fallbackCpuPct          optMean
	)
	ttftBuckets := make(map[float64]float64)
	itlBuckets := make(map[float64]float64)
	tpotBuckets := make(map[float64]float64)
	e2eBuckets := make(map[float64]float64)
	queueBuckets := make(map[float64]float64)
	prefillBuckets := make(map[float64]float64)
	decodeBuckets := make(map[float64]float64)
	inferenceBuckets := make(map[float64]float64)
	promptTokBuckets := make(map[float64]float64)
	genTokBuckets := make(map[float64]float64)
	httpDurBuckets := make(map[float64]float64)

	for _, t := range ticks {
		p := t.Point
		if t.DurationSec > 0 {
			sumDuration += t.DurationSec
		} else {
			sumDuration += 1.0
		}
		sumGen += p.GenTokPerSec
		sumPrompt += p.PromptTokPerSec
		sumReq += p.ReqPerSec
		sumDeltaReq += p.DeltaRequests
		sumRun += p.Running
		sumWait += p.Waiting
		sumCap += p.WaitingCapacity
		sumDf += p.WaitingDeferred
		if p.HasWaitingByReason {
			hasWaitingByReason = true
		}
		sumKV += p.KvCachePct
		if p.MaxKvCachePct > maxKV {
			maxKV = p.MaxKvCachePct
		} else if p.KvCachePct > maxKV {
			maxKV = p.KvCachePct
		}
		sumDeltaPreempt += p.DeltaPreemptions
		sumPrefixHits += t.DeltaPrefixHits
		sumPrefixQ += t.DeltaPrefixQueries
		mergeBucketsInto(ttftBuckets, t.TtftDeltaBuckets)
		mergeBucketsInto(itlBuckets, t.ItlDeltaBuckets)
		mergeBucketsInto(tpotBuckets, t.TpotDeltaBuckets)
		mergeBucketsInto(e2eBuckets, t.E2eDeltaBuckets)
		mergeBucketsInto(queueBuckets, t.QueueDeltaBuckets)
		mergeBucketsInto(prefillBuckets, t.PrefillDeltaBuckets)
		mergeBucketsInto(decodeBuckets, t.DecodeDeltaBuckets)
		mergeBucketsInto(inferenceBuckets, t.InferenceDeltaBuckets)
		mergeBucketsInto(promptTokBuckets, t.PromptTokDeltaBuckets)
		mergeBucketsInto(genTokBuckets, t.GenTokDeltaBuckets)
		mergeBucketsInto(httpDurBuckets, t.HttpDurDeltaBuckets)

		if p.SpecDecode != nil && p.SpecDecode.Enabled {
			hasSpec = true
		}
		specDrafts += t.DeltaSpecDrafts
		specDraftTok += t.DeltaSpecDraftTokens
		specAccTok += t.DeltaSpecAcceptedTokens
		for pos, val := range t.DeltaSpecAcceptedPerPos {
			specPerPos[pos] += val
		}

		if p.Diag != nil {
			hasDiag = true
			d := p.Diag
			if d.RssBytes > 0 {
				sumRss += d.RssBytes
				cntRss++
			}
			if d.MaxFds > 0 || d.OpenFds > 0 {
				sumOpenFds += d.OpenFds
				if d.MaxFds > maxFdsVal {
					maxFdsVal = d.MaxFds
				}
				cntFds++
			}
			if d.CpuPercent != nil {
				hasCpuSample = true
				fallbackCpuPct.add(d.CpuPercent)
			}
			fallbackAvgPrompt.add(d.AvgPromptTokens)
			fallbackPromptP95.add(d.PromptTokensP95)
			fallbackAvgGen.add(d.AvgGenTokens)
			fallbackGenP95.add(d.GenTokensP95)
			fallbackAvgPrefillKv.add(d.AvgPrefillKvComputed)
			fallbackAvgIter.add(d.AvgIterTokens)
			fallbackHttpP50.add(d.HttpDurationP50Ms)
			fallbackHttpP95.add(d.HttpDurationP95Ms)
		}

		sumStop += t.DeltaReqStop
		sumLength += t.DeltaReqLength
		sumAbort += t.DeltaReqAbort
		sumError += t.DeltaReqError
		sumRep += t.DeltaReqRepetition
		sumLocalComp += t.DeltaPromptLocalCompute
		sumLocalCache += t.DeltaPromptLocalCache
		sumExtKv += t.DeltaPromptExtKv
		sumToolCalls += t.DeltaToolCalls
		sumToolInv += t.DeltaToolInvocations
		sumMfuFlops += t.DeltaMfuFlops
		sumMfuRead += t.DeltaMfuReadBytes
		sumMfuWrite += t.DeltaMfuWriteBytes
		sumH2 += t.DeltaHttp2xx
		sumH4 += t.DeltaHttp4xx
		sumH5 += t.DeltaHttp5xx
		sumHReqBytes += t.DeltaHttpReqBytes
		sumHRespBytes += t.DeltaHttpRespBytes
		sumProcCpu += t.DeltaProcessCpuSec
		sumGcCols += t.DeltaGcCollections

		sumPromptHist += t.DeltaPromptTokHistSum
		cntPromptHist += t.DeltaPromptTokHistCount
		sumGenHist += t.DeltaGenTokHistSum
		cntGenHist += t.DeltaGenTokHistCount
		sumPrefillKv += t.DeltaPrefillKvSum
		cntPrefillKv += t.DeltaPrefillKvCount
		sumIterTok += t.DeltaIterTokSum
		cntIterTok += t.DeltaIterTokCount
	}

	if sumDuration < 1.0 {
		sumDuration = n
		if sumDuration < 1.0 {
			sumDuration = 1.0
		}
	}

	last := ticks[len(ticks)-1].Point
	var prefixPtr *float64
	prefixIdle := false
	if sumPrefixQ <= 0 {
		prefixIdle = true
	} else {
		rate := clampPct(sumPrefixHits / sumPrefixQ * 100.0)
		prefixPtr = &rate
	}

	var specSnap *SpecDecodeSnapshot
	if hasSpec || specDrafts > 0 || specDraftTok > 0 {
		if specDrafts > 0 || specDraftTok > 0 {
			specWin := WindowStats{
				SpecDrafts:         specDrafts,
				SpecDraftTokens:    specDraftTok,
				SpecAcceptedTokens: specAccTok,
				SpecAcceptedPerPos: specPerPos,
			}
			specSnap = buildSpecDecodeSnapshot(specWin, sumDuration, false, 0, false, 0)
		} else if last.SpecDecode != nil {
			cp := *last.SpecDecode
			specSnap = &cp
		}
	}

	var diagSnap *DiagSnapshot
	if hasDiag || sumStop+sumLength+sumAbort+sumError+sumRep > 0 || sumH2+sumH4+sumH5 > 0 || sumLocalComp+sumLocalCache+sumExtKv > 0 {
		d := &DiagSnapshot{
			DeltaStop:            sumStop,
			DeltaLength:          sumLength,
			DeltaAbort:           sumAbort,
			DeltaError:           sumError,
			DeltaRepetition:      sumRep,
			AvgPromptTokens:      avgFromSumCount(sumPromptHist, cntPromptHist),
			PromptTokensP95:      HistogramQuantileValue(0.95, promptTokBuckets),
			AvgGenTokens:         avgFromSumCount(sumGenHist, cntGenHist),
			GenTokensP95:         HistogramQuantileValue(0.95, genTokBuckets),
			AvgPrefillKvComputed: avgFromSumCount(sumPrefillKv, cntPrefillKv),
			AvgIterTokens:        avgFromSumCount(sumIterTok, cntIterTok),
			IterStepsPerSec:      round2(cntIterTok / sumDuration),
			DeltaLocalCompute:    sumLocalComp,
			DeltaLocalCacheHit:   sumLocalCache,
			DeltaExtKvTransfer:   sumExtKv,
			DeltaToolCalls:       sumToolCalls,
			DeltaToolInvocations: sumToolInv,
			MfuTflopsPerGpu:      round2(sumMfuFlops / sumDuration / 1e12),
			MfuReadGBPerSec:      round2(sumMfuRead / sumDuration / 1e9),
			MfuWriteGBPerSec:     round2(sumMfuWrite / sumDuration / 1e9),
			DeltaHttp2xx:         sumH2,
			DeltaHttp4xx:         sumH4,
			DeltaHttp5xx:         sumH5,
			HttpReqPerSec:        round2((sumH2 + sumH4 + sumH5) / sumDuration),
			HttpDurationP50Ms:    HistogramQuantileMs(0.50, httpDurBuckets),
			HttpDurationP95Ms:    HistogramQuantileMs(0.95, httpDurBuckets),
			HttpReqBytesPerSec:   round2(sumHReqBytes / sumDuration),
			HttpRespBytesPerSec:  round2(sumHRespBytes / sumDuration),
			GcCollectionsPerMin:  round2(sumGcCols / sumDuration * 60.0),
		}
		if d.AvgPromptTokens == nil {
			d.AvgPromptTokens = fallbackAvgPrompt.avg()
		}
		if d.PromptTokensP95 == nil {
			d.PromptTokensP95 = fallbackPromptP95.avg()
		}
		if d.AvgGenTokens == nil {
			d.AvgGenTokens = fallbackAvgGen.avg()
		}
		if d.GenTokensP95 == nil {
			d.GenTokensP95 = fallbackGenP95.avg()
		}
		if d.AvgPrefillKvComputed == nil {
			d.AvgPrefillKvComputed = fallbackAvgPrefillKv.avg()
		}
		if d.AvgIterTokens == nil {
			d.AvgIterTokens = fallbackAvgIter.avg()
		}
		if d.HttpDurationP50Ms == nil {
			d.HttpDurationP50Ms = fallbackHttpP50.avg()
		}
		if d.HttpDurationP95Ms == nil {
			d.HttpDurationP95Ms = fallbackHttpP95.avg()
		}
		if cntRss > 0 {
			d.RssBytes = math.Round(sumRss / cntRss)
		}
		if cntFds > 0 {
			d.OpenFds = round2(sumOpenFds / cntFds)
			d.MaxFds = maxFdsVal
		}
		if hasCpuSample || sumProcCpu > 0 {
			if sumProcCpu > 0 {
				v := round2(sumProcCpu / sumDuration * 100.0)
				d.CpuPercent = &v
			} else {
				d.CpuPercent = fallbackCpuPct.avg()
			}
		}
		diagSnap = d
	}

	return MetricPoint{
		TimestampMs:        bucketTs,
		GenTokPerSec:       round2(sumGen / n),
		PromptTokPerSec:    round2(sumPrompt / n),
		ReqPerSec:          round2(sumReq / n),
		DeltaRequests:      sumDeltaReq,
		TotalRequests:      last.TotalRequests,
		Running:            round2(sumRun / n),
		Waiting:            round2(sumWait / n),
		WaitingCapacity:    round2(sumCap / n),
		WaitingDeferred:    round2(sumDf / n),
		HasWaitingByReason: hasWaitingByReason,
		KvCachePct:         round2(sumKV / n),
		MaxKvCachePct:      round2(maxKV),
		DeltaPreemptions:   sumDeltaPreempt,
		TotalPreemptions:   last.TotalPreemptions,
		PrefixCacheHitRate: prefixPtr,
		PrefixCacheIdle:    prefixIdle,
		TtftP50Ms:          HistogramQuantileMs(0.50, ttftBuckets),
		TtftP95Ms:          HistogramQuantileMs(0.95, ttftBuckets),
		ItlP50Ms:           HistogramQuantileMs(0.50, itlBuckets),
		ItlP95Ms:           HistogramQuantileMs(0.95, itlBuckets),
		TpotP50Ms:          HistogramQuantileMs(0.50, tpotBuckets),
		TpotP95Ms:          HistogramQuantileMs(0.95, tpotBuckets),
		E2eP50Ms:           HistogramQuantileMs(0.50, e2eBuckets),
		E2eP95Ms:           HistogramQuantileMs(0.95, e2eBuckets),
		QueueP50Ms:         HistogramQuantileMs(0.50, queueBuckets),
		QueueP95Ms:         HistogramQuantileMs(0.95, queueBuckets),
		PrefillP50Ms:       HistogramQuantileMs(0.50, prefillBuckets),
		PrefillP95Ms:       HistogramQuantileMs(0.95, prefillBuckets),
		DecodeP50Ms:        HistogramQuantileMs(0.50, decodeBuckets),
		DecodeP95Ms:        HistogramQuantileMs(0.95, decodeBuckets),
		InferenceP50Ms:     HistogramQuantileMs(0.50, inferenceBuckets),
		InferenceP95Ms:     HistogramQuantileMs(0.95, inferenceBuckets),
		SpecDecode:         specSnap,
		Diag:               diagSnap,
	}
}

// HistogramQuantileMs computes the Prometheus histogram_quantile(q, sum(buckets))
// using linear interpolation and returns the result in milliseconds.
// Expects cumulative bucket counts keyed by upper bound `le` in seconds (including +Inf).
// Returns nil when total count <= 0 or no finite buckets exist.
func HistogramQuantileMs(q float64, buckets map[float64]float64) *float64 {
	val, ok := histogramQuantile(q, buckets)
	if !ok {
		return nil
	}
	ms := round2(val * 1000.0)
	return &ms
}

// HistogramQuantileValue computes the Prometheus histogram_quantile(q, sum(buckets))
// using linear interpolation and returns the raw unit value (e.g. tokens).
// Returns nil when total count <= 0 or no finite buckets exist.
func HistogramQuantileValue(q float64, buckets map[float64]float64) *float64 {
	val, ok := histogramQuantile(q, buckets)
	if !ok {
		return nil
	}
	v := round2(val)
	return &v
}

func histogramQuantile(q float64, buckets map[float64]float64) (float64, bool) {
	if len(buckets) == 0 || q < 0 || q > 1 {
		return 0, false
	}

	finiteBounds := make([]float64, 0, len(buckets))
	hasInf := false
	infCount := 0.0

	for le, count := range buckets {
		if math.IsNaN(count) || count < 0 {
			continue
		}
		if math.IsInf(le, 1) {
			hasInf = true
			infCount = count
			continue
		}
		finiteBounds = append(finiteBounds, le)
	}
	if len(finiteBounds) == 0 {
		return 0, false
	}
	sort.Float64s(finiteBounds)

	counts := make([]float64, len(finiteBounds))
	prev := 0.0
	for i, le := range finiteBounds {
		v := buckets[le]
		if v < prev {
			v = prev
		}
		counts[i] = v
		prev = v
	}

	total := prev
	if hasInf && infCount > total {
		total = infCount
	}
	if total <= 0 {
		return 0, false
	}

	rank := q * total
	if rank <= 0 {
		return 0, true
	}

	idx := -1
	for i, c := range counts {
		if c >= rank {
			idx = i
			break
		}
	}

	if idx == -1 {
		// Falls into +Inf bucket: Prometheus returns the highest finite bucket bound.
		return finiteBounds[len(finiteBounds)-1], true
	}
	bucketStart := 0.0
	countStart := 0.0
	if idx > 0 {
		bucketStart = finiteBounds[idx-1]
		countStart = counts[idx-1]
	}
	bucketEnd := finiteBounds[idx]
	countEnd := counts[idx]
	bucketCount := countEnd - countStart
	if bucketCount <= 0 {
		return bucketEnd, true
	}
	return bucketStart + (bucketEnd-bucketStart)*((rank-countStart)/bucketCount), true
}

func clampPct(v float64) float64 {
	if math.IsNaN(v) || v < 0 {
		return 0
	}
	if v > 100 {
		return 100
	}
	return round2(v)
}

func round2(v float64) float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return 0
	}
	return math.Round(v*100) / 100
}
