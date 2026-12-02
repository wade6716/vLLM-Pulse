import type { MetricPoint, PreemptionEvent, SpecDecodeSnapshot, TimeRange } from '../types';

export interface PreemptionBucket {
  startTs: number;
  endTs: number;
  centerTs: number;
  count: number;
  peakKvPct: number;
}

export interface PreemptionBucketSummary {
  bucketMs: number;
  bucketLabel: string;
  buckets: PreemptionBucket[];
  totalCount: number;
  ratePerMin: number;
  maxBucketCount: number;
  peakBucket: PreemptionBucket | null;
  axisMin: number;
  axisMax: number;
}

const KERNEL_3 = [0.25, 0.5, 0.25] as const;
const KERNEL_7 = [0.03, 0.11, 0.22, 0.28, 0.22, 0.11, 0.03] as const;

const LONG_BUCKET_TIERS: Array<{ ms: number; label: string }> = [
  { ms: 3_600_000, label: '1h' },
  { ms: 7_200_000, label: '2h' },
  { ms: 14_400_000, label: '4h' },
  { ms: 21_600_000, label: '6h' },
  { ms: 43_200_000, label: '12h' },
];

function clampPct(val: number): number {
  if (!Number.isFinite(val)) return 0;
  if (val < 0) return 0;
  if (val > 100) return 100;
  return Math.round(val * 100) / 100;
}

function buildGaussianKernel(radius: number): number[] {
  const sigma = radius / 2.1;
  const twoSigmaSq = 2 * sigma * sigma;
  const weights: number[] = [];
  let sum = 0;
  for (let d = -radius; d <= radius; d++) {
    const w = Math.exp(-(d * d) / twoSigmaSq);
    weights.push(w);
    sum += w;
  }
  return weights.map((w) => w / sum);
}

function selectKvKernel(pointCount: number): { radius: number; weights: readonly number[] } {
  if (pointCount <= 120) {
    return { radius: 0, weights: [1] };
  }
  if (pointCount <= 360) {
    return { radius: 1, weights: KERNEL_3 };
  }
  if (pointCount <= 1200) {
    return { radius: 3, weights: KERNEL_7 };
  }
  const radius = Math.min(8, Math.max(3, Math.round(pointCount / 220)));
  return { radius, weights: buildGaussianKernel(radius) };
}

function computeGapThreshold(points: MetricPoint[]): number {
  if (points.length < 2) return 5000;
  const deltas: number[] = [];
  for (let i = 1; i < points.length; i++) {
    const dt = points[i].ts - points[i - 1].ts;
    if (dt > 0) deltas.push(dt);
  }
  if (deltas.length === 0) return 5000;
  deltas.sort((a, b) => a - b);
  const medianDt = deltas[Math.floor(deltas.length / 2)];
  return Math.max(5000, medianDt * 4);
}

/**
 * Applies adaptive symmetric Gaussian smoothing to KV Cache usage percentages
 * with gap protection so offline/restart breaks never interpolate across gaps.
 * Returns [ts, smoothedKv, rawKv, maxKv] tuples for plotting and raw tooltip fidelity.
 */
export function smoothKvSeries(points: MetricPoint[]): Array<[number, number, number, number]> {
  if (points.length === 0) return [];
  const { radius, weights } = selectKvKernel(points.length);
  if (radius === 0) {
    return points.map((p) => [p.ts, clampPct(p.kvCachePct), p.kvCachePct, p.maxKvCachePct]);
  }

  const gapThreshold = computeGapThreshold(points);
  const out: Array<[number, number, number, number]> = new Array(points.length);

  for (let i = 0; i < points.length; i++) {
    const center = points[i];
    const centerWeight = weights[radius];
    let weightedSum = clampPct(center.kvCachePct) * centerWeight;
    let totalWeight = centerWeight;

    for (let step = 1; step <= radius; step++) {
      const idx = i - step;
      if (idx < 0) break;
      if (points[idx + 1].ts - points[idx].ts > gapThreshold) break;
      const w = weights[radius - step];
      weightedSum += clampPct(points[idx].kvCachePct) * w;
      totalWeight += w;
    }

    for (let step = 1; step <= radius; step++) {
      const idx = i + step;
      if (idx >= points.length) break;
      if (points[idx].ts - points[idx - 1].ts > gapThreshold) break;
      const w = weights[radius + step];
      weightedSum += clampPct(points[idx].kvCachePct) * w;
      totalWeight += w;
    }

    const smoothed = clampPct(totalWeight > 0 ? weightedSum / totalWeight : center.kvCachePct);
    out[i] = [center.ts, smoothed, center.kvCachePct, center.maxKvCachePct];
  }

  return out;
}

const BUCKET_CANDIDATES: Array<{ maxSpanMs: number; bucketMs: number; label: string }> = [
  { maxSpanMs: 90_000, bucketMs: 2_000, label: '2s' },
  { maxSpanMs: 360_000, bucketMs: 10_000, label: '10s' },
  { maxSpanMs: 1_200_000, bucketMs: 15_000, label: '15s' },
  { maxSpanMs: 5_400_000, bucketMs: 60_000, label: '1m' },
  { maxSpanMs: 28_800_000, bucketMs: 300_000, label: '5m' },
  { maxSpanMs: 108_000_000, bucketMs: 1_200_000, label: '20m' },
];

function selectBucketSpec(spanMs: number, range: TimeRange): { bucketMs: number; bucketLabel: string } {
  if (range !== 'custom') {
    switch (range) {
      case '1m':
        if (spanMs <= 120_000) return { bucketMs: 2_000, bucketLabel: '2s' };
        break;
      case '5m':
        if (spanMs <= 420_000) return { bucketMs: 10_000, bucketLabel: '10s' };
        break;
      case '15m':
        if (spanMs <= 1_200_000) return { bucketMs: 15_000, bucketLabel: '15s' };
        break;
      case '1h':
        if (spanMs <= 5_400_000) return { bucketMs: 60_000, bucketLabel: '1m' };
        break;
      case '6h':
        if (spanMs <= 28_800_000) return { bucketMs: 300_000, bucketLabel: '5m' };
        break;
      case '24h':
        if (spanMs <= 108_000_000) return { bucketMs: 1_200_000, bucketLabel: '20m' };
        break;
      case '7d':
        break;
    }
  }

  for (const cand of BUCKET_CANDIDATES) {
    if (spanMs <= cand.maxSpanMs) {
      return { bucketMs: cand.bucketMs, bucketLabel: cand.label };
    }
  }

  for (const tier of LONG_BUCKET_TIERS) {
    if (spanMs / tier.ms <= 90) {
      return { bucketMs: tier.ms, bucketLabel: tier.label };
    }
  }
  return { bucketMs: 43_200_000, bucketLabel: '12h' };
}

function stepUpBucketSpec(currentMs: number): { bucketMs: number; bucketLabel: string } {
  const all: Array<{ bucketMs: number; bucketLabel: string }> = [
    { bucketMs: 2_000, bucketLabel: '2s' },
    { bucketMs: 10_000, bucketLabel: '10s' },
    { bucketMs: 15_000, bucketLabel: '15s' },
    { bucketMs: 60_000, bucketLabel: '1m' },
    { bucketMs: 300_000, bucketLabel: '5m' },
    { bucketMs: 1_200_000, bucketLabel: '20m' },
    ...LONG_BUCKET_TIERS.map((t) => ({ bucketMs: t.ms, bucketLabel: t.label })),
  ];
  for (const item of all) {
    if (item.bucketMs > currentMs) return item;
  }
  const doubled = currentMs * 2;
  const hrs = Math.max(1, Math.round(doubled / 3_600_000));
  return { bucketMs: doubled, bucketLabel: `${hrs}h` };
}

/**
 * Aggregates preemption spikes into adaptive time buckets for clean histogram rendering.
 * Prefers MetricPoint.deltaPreemptions (lossless across full windows & cluster aggregation)
 * and falls back to PreemptionEvent[] if point deltas sum to 0 while events exist.
 */
export function bucketPreemptions(
  points: MetricPoint[],
  preemptions: PreemptionEvent[],
  range: TimeRange,
): PreemptionBucketSummary {
  if (points.length === 0) {
    return {
      bucketMs: 15_000,
      bucketLabel: '15s',
      buckets: [],
      totalCount: 0,
      ratePerMin: 0,
      maxBucketCount: 0,
      peakBucket: null,
      axisMin: 0,
      axisMax: 0,
    };
  }

  const minTs = points[0].ts;
  const maxTs = points[points.length - 1].ts;
  const spanMs = Math.max(0, maxTs - minTs);

  let { bucketMs, bucketLabel } = selectBucketSpec(spanMs, range);
  let firstBucketStart = Math.floor(minTs / bucketMs) * bucketMs;
  let lastBucketStart = Math.floor(maxTs / bucketMs) * bucketMs;

  // Guard against anomalous timestamp spans creating too many bars.
  while (Math.floor((lastBucketStart - firstBucketStart) / bucketMs) + 1 > 120) {
    const next = stepUpBucketSpec(bucketMs);
    if (next.bucketMs <= bucketMs) break;
    bucketMs = next.bucketMs;
    bucketLabel = next.bucketLabel;
    firstBucketStart = Math.floor(minTs / bucketMs) * bucketMs;
    lastBucketStart = Math.floor(maxTs / bucketMs) * bucketMs;
  }

  const bucketCount = Math.max(1, Math.floor((lastBucketStart - firstBucketStart) / bucketMs) + 1);
  const buckets: PreemptionBucket[] = new Array(bucketCount);
  for (let i = 0; i < bucketCount; i++) {
    const startTs = firstBucketStart + i * bucketMs;
    const endTs = startTs + bucketMs;
    buckets[i] = {
      startTs,
      endTs,
      centerTs: startTs + bucketMs / 2,
      count: 0,
      peakKvPct: 0,
    };
  }

  let totalCount = 0;
  for (const p of points) {
    const idx = Math.min(
      buckets.length - 1,
      Math.max(0, Math.floor((p.ts - firstBucketStart) / bucketMs)),
    );
    const b = buckets[idx];
    const kv = Math.max(p.kvCachePct, p.maxKvCachePct || 0);
    if (kv > b.peakKvPct) b.peakKvPct = kv;
    if (p.deltaPreemptions > 0) {
      b.count += p.deltaPreemptions;
      totalCount += p.deltaPreemptions;
    }
  }

  if (totalCount === 0 && preemptions.length > 0) {
    for (const ev of preemptions) {
      if (ev.ts < minTs || ev.ts > maxTs + 1000 || ev.delta <= 0) continue;
      const idx = Math.min(
        buckets.length - 1,
        Math.max(0, Math.floor((ev.ts - firstBucketStart) / bucketMs)),
      );
      const b = buckets[idx];
      b.count += ev.delta;
      totalCount += ev.delta;
      if (ev.kvCachePct > b.peakKvPct) b.peakKvPct = ev.kvCachePct;
    }
  }

  let maxBucketCount = 0;
  let peakBucket: PreemptionBucket | null = null;
  for (const b of buckets) {
    if (b.count > 0 && b.count >= maxBucketCount) {
      maxBucketCount = b.count;
      peakBucket = b;
    }
  }

  const ratePerMin = spanMs >= 1000 ? totalCount / (spanMs / 60_000) : totalCount;

  return {
    bucketMs,
    bucketLabel,
    buckets,
    totalCount,
    ratePerMin,
    maxBucketCount,
    peakBucket,
    axisMin: firstBucketStart,
    axisMax: lastBucketStart + bucketMs,
  };
}

/** Binary search for the MetricPoint whose timestamp is closest to ts. */
export function findNearestPoint(points: MetricPoint[], ts: number): MetricPoint | null {
  if (points.length === 0) return null;
  if (ts <= points[0].ts) return points[0];
  const lastIdx = points.length - 1;
  if (ts >= points[lastIdx].ts) return points[lastIdx];

  let lo = 0;
  let hi = lastIdx;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const midTs = points[mid].ts;
    if (midTs === ts) return points[mid];
    if (midTs < ts) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  const right = points[Math.min(lastIdx, lo)];
  const left = points[Math.max(0, hi)];
  return Math.abs(right.ts - ts) < Math.abs(ts - left.ts) ? right : left;
}

/** Binary search for the PreemptionBucket containing ts. */
export function findBucketAt(buckets: PreemptionBucket[], ts: number): PreemptionBucket | null {
  if (buckets.length === 0) return null;
  if (ts < buckets[0].startTs || ts > buckets[buckets.length - 1].endTs) return null;

  let lo = 0;
  let hi = buckets.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const b = buckets[mid];
    if (ts >= b.startTs && ts < b.endTs) return b;
    if (ts < b.startTs) {
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }

  const last = buckets[buckets.length - 1];
  if (ts === last.endTs) return last;
  return null;
}

export interface SeriesSummary {
  avg: number | null;
  max: number | null;
  min: number | null;
  latest: number | null;
  count: number;
}

/** Computes avg/max/min/latest across finite non-null values. */
export function summarizeValues(values: Array<number | null | undefined>): SeriesSummary {
  let sum = 0;
  let count = 0;
  let max: number | null = null;
  let min: number | null = null;
  let latest: number | null = null;

  for (const v of values) {
    if (v === null || v === undefined || !Number.isFinite(v)) continue;
    sum += v;
    count++;
    latest = v;
    if (max === null || v > max) max = v;
    if (min === null || v < min) min = v;
  }

  return {
    avg: count > 0 ? sum / count : null,
    max,
    min,
    latest,
    count,
  };
}

function medianStepMs(points: MetricPoint[]): number {
  if (points.length < 2) return 1000;
  const deltas: number[] = [];
  for (let i = 1; i < points.length; i++) {
    const dt = points[i].ts - points[i - 1].ts;
    if (dt > 0) deltas.push(dt);
  }
  if (deltas.length === 0) return 1000;
  deltas.sort((a, b) => a - b);
  return deltas[Math.floor(deltas.length / 2)];
}

/**
 * Smooths a nullable metric series (e.g., latency quantiles or prefix cache hit rate) using
 * adaptive symmetric Gaussian smoothing:
 * - Bridges brief no-sample gaps (<= bridgeGapMs) linearly before smoothing so curves stay fluid.
 * - Preserves true long idle/offline breaks (> bridgeGapMs) as null so charts never mislead.
 * - Clamps values within optional [min, max] bounds.
 */
export function smoothNullableSeries(
  points: MetricPoint[],
  getter: (p: MetricPoint) => number | null | undefined,
  opts?: { min?: number; max?: number; bridgeGapMs?: number },
): Array<[number, number | null]> {
  const n = points.length;
  if (n === 0) return [];

  const minBound = opts?.min ?? 0;
  const maxBound = opts?.max ?? Number.POSITIVE_INFINITY;
  const clampVal = (v: number): number => {
    if (!Number.isFinite(v)) return minBound;
    if (v < minBound) return minBound;
    if (v > maxBound) return maxBound;
    return Math.round(v * 100) / 100;
  };

  const stepMs = medianStepMs(points);
  const bridgeGapMs = opts?.bridgeGapMs ?? Math.max(60_000, stepMs * 8);
  const smoothGapThreshold = Math.max(bridgeGapMs, stepMs * 4);

  const bridged: Array<number | null> = new Array(n);
  for (let i = 0; i < n; i++) {
    const v = getter(points[i]);
    bridged[i] = v !== null && v !== undefined && Number.isFinite(v) ? clampVal(v) : null;
  }

  // Bridge short null runs between valid neighbors within bridgeGapMs.
  let prevValid = -1;
  for (let i = 0; i < n; i++) {
    if (bridged[i] !== null) {
      if (prevValid >= 0 && i - prevValid > 1) {
        const dt = points[i].ts - points[prevValid].ts;
        if (dt <= bridgeGapMs) {
          const startVal = bridged[prevValid] as number;
          const endVal = bridged[i] as number;
          const startTs = points[prevValid].ts;
          for (let j = prevValid + 1; j < i; j++) {
            const frac = dt > 0 ? (points[j].ts - startTs) / dt : 0.5;
            bridged[j] = clampVal(startVal + (endVal - startVal) * frac);
          }
        }
      }
      prevValid = i;
    }
  }

  const { radius, weights } = selectKvKernel(n);
  const out: Array<[number, number | null]> = new Array(n);

  for (let i = 0; i < n; i++) {
    const center = bridged[i];
    if (center === null) {
      out[i] = [points[i].ts, null];
      continue;
    }
    if (radius === 0) {
      out[i] = [points[i].ts, center];
      continue;
    }

    const centerWeight = weights[radius];
    let weightedSum = center * centerWeight;
    let totalWeight = centerWeight;

    for (let step = 1; step <= radius; step++) {
      const idx = i - step;
      if (idx < 0 || bridged[idx] === null) break;
      if (points[idx + 1].ts - points[idx].ts > smoothGapThreshold) break;
      const w = weights[radius - step];
      weightedSum += (bridged[idx] as number) * w;
      totalWeight += w;
    }

    for (let step = 1; step <= radius; step++) {
      const idx = i + step;
      if (idx >= n || bridged[idx] === null) break;
      if (points[idx].ts - points[idx - 1].ts > smoothGapThreshold) break;
      const w = weights[radius + step];
      weightedSum += (bridged[idx] as number) * w;
      totalWeight += w;
    }

    out[i] = [points[i].ts, clampVal(totalWeight > 0 ? weightedSum / totalWeight : center)];
  }

  return out;
}

export interface HistoryDiagnosticsSummary {
  diagPointCount: number;
  pointCount: number;
  spanSec: number;

  // Request finish reasons & rate
  totalStop: number;
  totalLength: number;
  totalAbort: number;
  totalError: number;
  totalRepetition: number;
  totalDeltaRequests: number;
  avgReqPerSec: number | null;

  // Workload & batch
  avgPromptTokens: number | null;
  promptTokensP95: number | null;
  avgGenTokens: number | null;
  genTokensP95: number | null;
  avgPrefillKvComputed: number | null;
  avgIterTokens: number | null;
  avgIterStepsPerSec: number | null;

  // Prompt sources & Tool calls
  totalLocalCompute: number;
  totalLocalCacheHit: number;
  totalExtKvTransfer: number;
  totalToolCalls: number;
  totalToolInvocations: number;

  // MFU
  hasMfu: boolean;
  avgMfuTflops: number;
  avgMfuReadGB: number;
  avgMfuWriteGB: number;

  // HTTP API Gateway
  hasHttp: boolean;
  totalHttp2xx: number;
  totalHttp4xx: number;
  totalHttp5xx: number;
  avgHttpReqPerSec: number | null;
  avgHttpP50Ms: number | null;
  avgHttpP95Ms: number | null;
  avgHttpReqBytesPerSec: number;
  avgHttpRespBytesPerSec: number;

  // Process & Python runtime
  hasProcess: boolean;
  avgRssBytes: number;
  avgCpuPercent: number | null;
  avgOpenFds: number;
  maxFds: number;
  avgGcCollectionsPerMin: number;

  // Speculative decoding
  specDecode: SpecDecodeSnapshot | null;

  // Queue & Preemptions summary for selected range
  peakWaitingCapacity: number;
  peakWaitingDeferred: number;
  totalDeltaPreemptions: number;
}

/** Aggregates historical DiagSnapshot and SpecDecode fields across a MetricPoint slice. */
export function aggregateHistoryDiagnostics(points: MetricPoint[]): HistoryDiagnosticsSummary {
  const n = points.length;
  const spanSec = n > 1 ? Math.max(1, (points[n - 1].ts - points[0].ts) / 1000) : 1;

  let diagPointCount = 0;
  let totalStop = 0;
  let totalLength = 0;
  let totalAbort = 0;
  let totalError = 0;
  let totalRepetition = 0;
  let totalDeltaRequests = 0;
  let reqPerSecSum = 0;
  let reqPerSecCnt = 0;

  let promptSum = 0;
  let promptCnt = 0;
  let promptP95Sum = 0;
  let promptP95Cnt = 0;
  let genSum = 0;
  let genCnt = 0;
  let genP95Sum = 0;
  let genP95Cnt = 0;
  let prefillKvSum = 0;
  let prefillKvCnt = 0;
  let iterTokSum = 0;
  let iterTokCnt = 0;
  let iterStepsSum = 0;
  let iterStepsCnt = 0;

  let totalLocalCompute = 0;
  let totalLocalCacheHit = 0;
  let totalExtKvTransfer = 0;
  let totalToolCalls = 0;
  let totalToolInvocations = 0;

  let mfuTflopsSum = 0;
  let mfuReadSum = 0;
  let mfuWriteSum = 0;
  let mfuCnt = 0;

  let totalHttp2xx = 0;
  let totalHttp4xx = 0;
  let totalHttp5xx = 0;
  let httpReqSum = 0;
  let httpReqCnt = 0;
  let httpP50Sum = 0;
  let httpP50Cnt = 0;
  let httpP95Sum = 0;
  let httpP95Cnt = 0;
  let httpReqBytesSum = 0;
  let httpRespBytesSum = 0;

  let rssSum = 0;
  let rssCnt = 0;
  let cpuSum = 0;
  let cpuCnt = 0;
  let openFdsSum = 0;
  let maxFds = 0;
  let fdsCnt = 0;
  let gcSum = 0;
  let gcCnt = 0;

  let specCnt = 0;
  let specLenSum = 0;
  let specRateSum = 0;
  let specDraftSum = 0;
  let specAccSum = 0;
  const specPosSums = new Map<number, { sum: number; cnt: number }>();

  let peakWaitingCapacity = 0;
  let peakWaitingDeferred = 0;
  let totalDeltaPreemptions = 0;

  for (const p of points) {
    totalDeltaRequests += p.deltaRequests ?? 0;
    totalDeltaPreemptions += p.deltaPreemptions ?? 0;
    if (p.waitingCapacity > peakWaitingCapacity) peakWaitingCapacity = p.waitingCapacity;
    if (p.waitingDeferred > peakWaitingDeferred) peakWaitingDeferred = p.waitingDeferred;
    if (p.reqPerSec !== undefined && Number.isFinite(p.reqPerSec)) {
      reqPerSecSum += p.reqPerSec;
      reqPerSecCnt++;
    }

    if (p.specDecode?.enabled) {
      specCnt++;
      specLenSum += p.specDecode.meanAcceptanceLength;
      specRateSum += p.specDecode.acceptanceRate;
      specDraftSum += p.specDecode.draftTokensPerSec;
      specAccSum += p.specDecode.acceptedTokensPerSec;
      if (p.specDecode.perPosition) {
        for (const pos of p.specDecode.perPosition) {
          const cur = specPosSums.get(pos.position) ?? { sum: 0, cnt: 0 };
          cur.sum += pos.acceptanceRate;
          cur.cnt++;
          specPosSums.set(pos.position, cur);
        }
      }
    }

    const d = p.diag;
    if (!d) continue;
    diagPointCount++;

    totalStop += d.deltaStop ?? 0;
    totalLength += d.deltaLength ?? 0;
    totalAbort += d.deltaAbort ?? 0;
    totalError += d.deltaError ?? 0;
    totalRepetition += d.deltaRepetition ?? 0;

    if (d.avgPromptTokens !== null && d.avgPromptTokens !== undefined) {
      promptSum += d.avgPromptTokens;
      promptCnt++;
    }
    if (d.promptTokensP95 !== null && d.promptTokensP95 !== undefined) {
      promptP95Sum += d.promptTokensP95;
      promptP95Cnt++;
    }
    if (d.avgGenTokens !== null && d.avgGenTokens !== undefined) {
      genSum += d.avgGenTokens;
      genCnt++;
    }
    if (d.genTokensP95 !== null && d.genTokensP95 !== undefined) {
      genP95Sum += d.genTokensP95;
      genP95Cnt++;
    }
    if (d.avgPrefillKvComputed !== null && d.avgPrefillKvComputed !== undefined) {
      prefillKvSum += d.avgPrefillKvComputed;
      prefillKvCnt++;
    }
    if (d.avgIterTokens !== null && d.avgIterTokens !== undefined) {
      iterTokSum += d.avgIterTokens;
      iterTokCnt++;
    }
    if (d.iterStepsPerSec !== undefined) {
      iterStepsSum += d.iterStepsPerSec;
      iterStepsCnt++;
    }

    totalLocalCompute += d.deltaLocalCompute ?? 0;
    totalLocalCacheHit += d.deltaLocalCacheHit ?? 0;
    totalExtKvTransfer += d.deltaExtKvTransfer ?? 0;
    totalToolCalls += d.deltaToolCalls ?? 0;
    totalToolInvocations += d.deltaToolInvocations ?? 0;

    if ((d.mfuTflopsPerGpu ?? 0) > 0 || (d.mfuReadGBPerSec ?? 0) > 0 || (d.mfuWriteGBPerSec ?? 0) > 0) {
      mfuTflopsSum += d.mfuTflopsPerGpu ?? 0;
      mfuReadSum += d.mfuReadGBPerSec ?? 0;
      mfuWriteSum += d.mfuWriteGBPerSec ?? 0;
      mfuCnt++;
    }

    totalHttp2xx += d.deltaHttp2xx ?? 0;
    totalHttp4xx += d.deltaHttp4xx ?? 0;
    totalHttp5xx += d.deltaHttp5xx ?? 0;
    if (d.httpReqPerSec !== undefined) {
      httpReqSum += d.httpReqPerSec;
      httpReqCnt++;
    }
    if (d.httpDurationP50Ms !== null && d.httpDurationP50Ms !== undefined) {
      httpP50Sum += d.httpDurationP50Ms;
      httpP50Cnt++;
    }
    if (d.httpDurationP95Ms !== null && d.httpDurationP95Ms !== undefined) {
      httpP95Sum += d.httpDurationP95Ms;
      httpP95Cnt++;
    }
    httpReqBytesSum += d.httpReqBytesPerSec ?? 0;
    httpRespBytesSum += d.httpRespBytesPerSec ?? 0;

    if ((d.rssBytes ?? 0) > 0) {
      rssSum += d.rssBytes ?? 0;
      rssCnt++;
    }
    if (d.cpuPercent !== null && d.cpuPercent !== undefined) {
      cpuSum += d.cpuPercent;
      cpuCnt++;
    }
    if ((d.maxFds ?? 0) > 0 || (d.openFds ?? 0) > 0) {
      openFdsSum += d.openFds ?? 0;
      if ((d.maxFds ?? 0) > maxFds) maxFds = d.maxFds ?? 0;
      fdsCnt++;
    }
    if (d.gcCollectionsPerMin !== undefined) {
      gcSum += d.gcCollectionsPerMin;
      gcCnt++;
    }
  }

  let specDecode: SpecDecodeSnapshot | null = null;
  if (specCnt > 0) {
    const perPosition = Array.from(specPosSums.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([position, stat]) => ({
        position,
        acceptanceRate: stat.sum / stat.cnt,
      }));
    specDecode = {
      enabled: true,
      meanAcceptanceLength: specLenSum / specCnt,
      acceptanceRate: specRateSum / specCnt,
      draftTokensPerSec: specDraftSum / specCnt,
      acceptedTokensPerSec: specAccSum / specCnt,
      perPosition,
    };
  }

  const hasHttp =
    totalHttp2xx + totalHttp4xx + totalHttp5xx > 0 || httpReqCnt > 0 || httpP50Cnt > 0 || httpP95Cnt > 0;
  const hasProcess = rssCnt > 0 || cpuCnt > 0 || fdsCnt > 0 || gcCnt > 0;

  return {
    diagPointCount,
    pointCount: n,
    spanSec,
    totalStop,
    totalLength,
    totalAbort,
    totalError,
    totalRepetition,
    totalDeltaRequests,
    avgReqPerSec: reqPerSecCnt > 0 ? reqPerSecSum / reqPerSecCnt : null,
    avgPromptTokens: promptCnt > 0 ? promptSum / promptCnt : null,
    promptTokensP95: promptP95Cnt > 0 ? promptP95Sum / promptP95Cnt : null,
    avgGenTokens: genCnt > 0 ? genSum / genCnt : null,
    genTokensP95: genP95Cnt > 0 ? genP95Sum / genP95Cnt : null,
    avgPrefillKvComputed: prefillKvCnt > 0 ? prefillKvSum / prefillKvCnt : null,
    avgIterTokens: iterTokCnt > 0 ? iterTokSum / iterTokCnt : null,
    avgIterStepsPerSec: iterStepsCnt > 0 ? iterStepsSum / iterStepsCnt : null,
    totalLocalCompute,
    totalLocalCacheHit,
    totalExtKvTransfer,
    totalToolCalls,
    totalToolInvocations,
    hasMfu: mfuCnt > 0,
    avgMfuTflops: mfuCnt > 0 ? mfuTflopsSum / mfuCnt : 0,
    avgMfuReadGB: mfuCnt > 0 ? mfuReadSum / mfuCnt : 0,
    avgMfuWriteGB: mfuCnt > 0 ? mfuWriteSum / mfuCnt : 0,
    hasHttp,
    totalHttp2xx,
    totalHttp4xx,
    totalHttp5xx,
    avgHttpReqPerSec: httpReqCnt > 0 ? httpReqSum / httpReqCnt : null,
    avgHttpP50Ms: httpP50Cnt > 0 ? httpP50Sum / httpP50Cnt : null,
    avgHttpP95Ms: httpP95Cnt > 0 ? httpP95Sum / httpP95Cnt : null,
    avgHttpReqBytesPerSec: diagPointCount > 0 ? httpReqBytesSum / diagPointCount : 0,
    avgHttpRespBytesPerSec: diagPointCount > 0 ? httpRespBytesSum / diagPointCount : 0,
    hasProcess,
    avgRssBytes: rssCnt > 0 ? rssSum / rssCnt : 0,
    avgCpuPercent: cpuCnt > 0 ? cpuSum / cpuCnt : null,
    avgOpenFds: fdsCnt > 0 ? openFdsSum / fdsCnt : 0,
    maxFds,
    avgGcCollectionsPerMin: gcCnt > 0 ? gcSum / gcCnt : 0,
    specDecode,
    peakWaitingCapacity,
    peakWaitingDeferred,
    totalDeltaPreemptions,
  };
}
