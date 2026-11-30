import type { MetricPoint, PreemptionEvent, TimeRange } from '../types';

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
