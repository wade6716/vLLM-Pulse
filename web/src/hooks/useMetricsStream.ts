import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  CustomTimeRange,
  MetricPoint,
  NodeSummary,
  PreemptionEvent,
  RuntimeInfo,
  ScrapeSettings,
  SnapshotResponse,
  StreamFrame,
  TimeRange,
} from '../types';

interface UseMetricsStreamResult {
  nodes: NodeSummary[];
  clusterSummary: NodeSummary | null;
  activeSummary: NodeSummary | null;
  points: MetricPoint[];
  preemptions: PreemptionEvent[];
  mockMode: boolean;
  appVersion: string;
  appCommit: string;
  runtimeInfo: RuntimeInfo | null;
  sseConnected: boolean;
  nowMs: number;
  refreshNodes: () => Promise<void>;
  addNode: (payload: { name: string; url: string; headers?: Record<string, string> }) => Promise<NodeSummary>;
  deleteNode: (id: string) => Promise<void>;
  updateScrapeSettings: (settings: ScrapeSettings) => Promise<RuntimeInfo | null>;
}

const RANGE_CONFIG: Record<
  Exclude<TimeRange, 'custom'>,
  { lowFreq: boolean; windowMs: number; maxPoints: number }
> = {
  '1m': { lowFreq: false, windowMs: 60_000, maxPoints: 300 },
  '5m': { lowFreq: false, windowMs: 300_000, maxPoints: 900 },
  '15m': { lowFreq: false, windowMs: 900_000, maxPoints: 4500 },
  '1h': { lowFreq: true, windowMs: 3_600_000, maxPoints: 65 },
  '6h': { lowFreq: true, windowMs: 21_600_000, maxPoints: 365 },
  '24h': { lowFreq: true, windowMs: 86_400_000, maxPoints: 1445 },
  '7d': { lowFreq: true, windowMs: 7 * 86_400_000, maxPoints: 1445 },
};

function prunePoints(pts: MetricPoint[], cutoffTs: number, maxPoints: number): MetricPoint[] {
  let start = 0;
  while (start < pts.length && pts[start].ts < cutoffTs) {
    start++;
  }
  const sliced = start > 0 ? pts.slice(start) : pts;
  return sliced.length > maxPoints ? sliced.slice(sliced.length - maxPoints) : sliced;
}

export function useMetricsStream(
  activeNodeId: string,
  range: TimeRange,
  customRange: CustomTimeRange | null,
): UseMetricsStreamResult {
  const [nodes, setNodes] = useState<NodeSummary[]>([]);
  const [clusterSummary, setClusterSummary] = useState<NodeSummary | null>(null);
  const [activeSummary, setActiveSummary] = useState<NodeSummary | null>(null);
  const [points, setPoints] = useState<MetricPoint[]>([]);
  const [preemptions, setPreemptions] = useState<PreemptionEvent[]>([]);
  const [mockMode, setMockMode] = useState(false);
  const [appVersion, setAppVersion] = useState('');
  const [appCommit, setAppCommit] = useState('');
  const [runtimeInfo, setRuntimeInfo] = useState<RuntimeInfo | null>(null);
  const [sseConnected, setSseConnected] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const activeNodeRef = useRef(activeNodeId);
  const rangeRef = useRef(range);
  const customRangeRef = useRef(customRange);
  const lastLowFreqTickTsRef = useRef(0);
  activeNodeRef.current = activeNodeId;
  rangeRef.current = range;
  customRangeRef.current = customRange;

  const fetchSnapshot = useCallback(
    async (nodeId: string, timeRange: TimeRange, custom: CustomTimeRange | null) => {
      try {
        const url =
          timeRange === 'custom' && custom
            ? `/api/snapshot?node=${encodeURIComponent(nodeId)}&from=${custom.fromMs}&to=${custom.toMs}`
            : `/api/snapshot?node=${encodeURIComponent(nodeId)}&range=${timeRange}`;
        const res = await fetch(url);
        if (!res.ok) return;
        const data: SnapshotResponse = await res.json();
        if (activeNodeRef.current !== nodeId || rangeRef.current !== timeRange) return;

        setNodes(data.nodes ?? []);
        setActiveSummary(data.summary ?? null);
        setPoints(data.points ?? []);
        setPreemptions(data.preemptions ?? []);
      } catch {
        // SSE 重连时会自动恢复
      }
    },
    [],
  );

  const refreshNodes = useCallback(async () => {
    try {
      const res = await fetch('/api/nodes');
      if (!res.ok) return;
      const data: {
        nodes: NodeSummary[];
        cluster: NodeSummary;
        mock: boolean;
        version?: string;
        commit?: string;
        runtime?: RuntimeInfo;
      } = await res.json();
      setNodes(data.nodes ?? []);
      setClusterSummary(data.cluster ?? null);
      setMockMode(Boolean(data.mock));
      if (data.version) setAppVersion(data.version);
      if (data.commit) setAppCommit(data.commit);
      if (data.runtime) setRuntimeInfo(data.runtime);
    } catch {
      // 忽略瞬时异常
    }
  }, []);

  useEffect(() => {
    void refreshNodes();
  }, [refreshNodes]);

  useEffect(() => {
    lastLowFreqTickTsRef.current = 0;
    void fetchSnapshot(activeNodeId, range, customRange);
  }, [activeNodeId, range, customRange, fetchSnapshot]);

  useEffect(() => {
    let closed = false;
    const es = new EventSource('/api/stream');

    es.onopen = () => {
      if (!closed) {
        setSseConnected(true);
      }
    };

    es.onerror = () => {
      if (!closed) {
        setSseConnected(false);
      }
    };

    es.addEventListener('tick', (event) => {
      if (closed) return;
      try {
        const frame: StreamFrame = JSON.parse((event as MessageEvent).data);
        setSseConnected(true);
        setNowMs(frame.ts || Date.now());
        setNodes(frame.nodes ?? []);
        setClusterSummary(frame.cluster ?? null);

        const curNode = activeNodeRef.current;
        const curRange = rangeRef.current;

        const targetSummary =
          curNode === 'all'
            ? frame.cluster
            : (frame.nodes ?? []).find((n) => n.id === curNode) ?? null;

        if (targetSummary) {
          setActiveSummary(targetSummary);
        }

        // 自定义历史回放模式下冻结历史图表波形，避免被实时点破坏区间范围
        if (curRange === 'custom') {
          return;
        }

        const cfg = RANGE_CONFIG[curRange] ?? RANGE_CONFIG['15m'];
        const latest = targetSummary?.latest;
        if (latest) {
          const isNewLowFreqTick = cfg.lowFreq && latest.ts > lastLowFreqTickTsRef.current;
          if (isNewLowFreqTick) {
            lastLowFreqTickTsRef.current = latest.ts;
          }
          setPoints((prev) => {
            if (!cfg.lowFreq) {
              let next: MetricPoint[];
              if (prev.length > 0 && prev[prev.length - 1].ts === latest.ts) {
                next = prev.slice();
                next[next.length - 1] = latest;
              } else {
                next = [...prev, latest];
              }
              return prunePoints(next, latest.ts - cfg.windowMs, cfg.maxPoints);
            }
            const minuteBucket = Math.floor(latest.ts / 60000) * 60000;
            let next: MetricPoint[];
            if (prev.length > 0 && prev[prev.length - 1].ts === minuteBucket) {
              const prevLast = prev[prev.length - 1];
              const bucketPoint: MetricPoint = {
                ...latest,
                ts: minuteBucket,
                deltaRequests:
                  (prevLast.deltaRequests ?? 0) + (isNewLowFreqTick ? (latest.deltaRequests ?? 0) : 0),
                deltaPreemptions:
                  prevLast.deltaPreemptions + (isNewLowFreqTick ? latest.deltaPreemptions : 0),
                maxKvCachePct: Math.max(
                  prevLast.maxKvCachePct,
                  latest.maxKvCachePct,
                  latest.kvCachePct,
                ),
              };
              next = prev.slice();
              next[next.length - 1] = bucketPoint;
            } else {
              const bucketPoint: MetricPoint = { ...latest, ts: minuteBucket };
              next = [...prev, bucketPoint];
            }
            return prunePoints(next, minuteBucket - cfg.windowMs, cfg.maxPoints);
          });
        }

        if (frame.newPreemptions && frame.newPreemptions.length > 0) {
          const matching =
            curNode === 'all'
              ? frame.newPreemptions
              : frame.newPreemptions.filter((p) => p.nodeId === curNode);
          if (matching.length > 0) {
            const cutoff = (latest?.ts ?? frame.ts ?? Date.now()) - cfg.windowMs;
            setPreemptions((prev) => {
              const merged = [...prev, ...matching].filter((e) => e.ts >= cutoff);
              return merged.length > 500 ? merged.slice(merged.length - 500) : merged;
            });
          }
        }
      } catch {
        // 忽略异常帧
      }
    });

    return () => {
      closed = true;
      es.close();
    };
  }, []);

  const addNode = useCallback(
    async (payload: { name: string; url: string; headers?: Record<string, string> }) => {
      const res = await fetch('/api/nodes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const body = await res.json();
      if (!res.ok) {
        throw new Error(body.error || '添加节点失败');
      }
      await refreshNodes();
      return body as NodeSummary;
    },
    [refreshNodes],
  );

  const deleteNode = useCallback(
    async (id: string) => {
      const res = await fetch(`/api/nodes/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || '移除节点失败');
      }
      await refreshNodes();
    },
    [refreshNodes],
  );

  const updateScrapeSettings = useCallback(async (settings: ScrapeSettings) => {
    const res = await fetch('/api/settings/scrape', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string; runtime?: RuntimeInfo };
    if (!res.ok) {
      throw new Error(body.error || '更新采集配置失败');
    }
    if (body.runtime) {
      setRuntimeInfo(body.runtime);
      return body.runtime;
    }
    return null;
  }, []);

  return {
    nodes,
    clusterSummary,
    activeSummary,
    points,
    preemptions,
    mockMode,
    appVersion,
    appCommit,
    runtimeInfo,
    sseConnected,
    nowMs,
    refreshNodes,
    addNode,
    deleteNode,
    updateScrapeSettings,
  };
}
