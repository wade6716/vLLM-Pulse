export interface SpecDecodePosRate {
  position: number;
  acceptanceRate: number;
}

export interface SpecDecodeSnapshot {
  enabled: boolean;
  meanAcceptanceLength: number;
  acceptanceRate: number;
  draftTokensPerSec: number;
  acceptedTokensPerSec: number;
  perPosition?: SpecDecodePosRate[];
}

export interface DiagSnapshot {
  deltaStop?: number;
  deltaLength?: number;
  deltaAbort?: number;
  deltaError?: number;
  deltaRepetition?: number;
  avgPromptTokens?: number | null;
  promptTokensP95?: number | null;
  avgGenTokens?: number | null;
  genTokensP95?: number | null;
  avgPrefillKvComputed?: number | null;
  avgIterTokens?: number | null;
  iterStepsPerSec?: number;
  deltaLocalCompute?: number;
  deltaLocalCacheHit?: number;
  deltaExtKvTransfer?: number;
  deltaToolCalls?: number;
  deltaToolInvocations?: number;
  mfuTflopsPerGpu?: number;
  mfuReadGBPerSec?: number;
  mfuWriteGBPerSec?: number;
  deltaHttp2xx?: number;
  deltaHttp4xx?: number;
  deltaHttp5xx?: number;
  httpReqPerSec?: number;
  httpDurationP50Ms?: number | null;
  httpDurationP95Ms?: number | null;
  httpReqBytesPerSec?: number;
  httpRespBytesPerSec?: number;
  rssBytes?: number;
  cpuPercent?: number | null;
  openFds?: number;
  maxFds?: number;
  gcCollectionsPerMin?: number;
}

export interface MetricPoint {
  ts: number;
  genTokPerSec: number;
  promptTokPerSec: number;
  reqPerSec?: number;
  deltaRequests?: number;
  totalRequests?: number;
  running: number;
  waiting: number;
  waitingCapacity: number;
  waitingDeferred: number;
  hasWaitingByReason: boolean;
  kvCachePct: number;
  maxKvCachePct: number;
  deltaPreemptions: number;
  totalPreemptions: number;
  prefixCacheHitRate: number | null;
  prefixCacheIdle: boolean;
  ttftP50Ms: number | null;
  ttftP95Ms: number | null;
  itlP50Ms: number | null;
  itlP95Ms: number | null;
  tpotP50Ms?: number | null;
  tpotP95Ms?: number | null;
  e2eP50Ms?: number | null;
  e2eP95Ms?: number | null;
  queueP50Ms?: number | null;
  queueP95Ms?: number | null;
  prefillP50Ms?: number | null;
  prefillP95Ms?: number | null;
  decodeP50Ms?: number | null;
  decodeP95Ms?: number | null;
  inferenceP50Ms?: number | null;
  inferenceP95Ms?: number | null;
  specDecode?: SpecDecodeSnapshot;
  diag?: DiagSnapshot;
}

export interface EngineSleepState {
  state: 'awake' | 'sleep_l1' | 'sleep_l2' | 'sleeping' | string;
  awake: boolean;
  weightsOffloaded: boolean;
  discardAll: boolean;
  awakeNodes?: number;
  totalNodes?: number;
}

export interface CacheConfigInfo {
  blockSize?: string;
  numGpuBlocks?: string;
  kvCacheSizeTokens?: string;
  gpuMemoryUtilization?: string;
  cacheDtype?: string;
  enablePrefixCaching?: string;
  kvCacheMaxConcurrency?: string;
  kvOffloadingBackend?: string;
  mambaBlockSize?: string;
  mambaSsmCacheDtype?: string;
  prefixCachingHashAlgo?: string;
  slidingWindow?: string;
}

export interface RequestStats {
  qps: number;
  total: number;
  stop: number;
  length: number;
  abort: number;
  error: number;
  repetition: number;
  windowStop: number;
  windowLength: number;
  windowAbort: number;
  windowError: number;
  windowRepetition: number;
}

export interface CacheBreakdownStats {
  localComputeTotal: number;
  localCacheHitTotal: number;
  externalKvTransferTotal: number;
  promptCachedTotal: number;
  localComputeRate: number;
  localCacheHitRate: number;
  externalKvTransferRate: number;
  prefixHitsTotal: number;
  prefixQueriesTotal: number;
  hasExternalPrefix: boolean;
  externalPrefixQueriesTotal: number;
  externalPrefixHitsTotal: number;
  externalPrefixHitRate?: number | null;
  hasMmCache: boolean;
  mmCacheQueriesTotal: number;
  mmCacheHitsTotal: number;
  mmCacheHitRate?: number | null;
}

export interface LatencyStageStat {
  windowAvgMs?: number | null;
  cumAvgMs?: number | null;
  p50Ms?: number | null;
  p95Ms?: number | null;
}

export interface LatencyDetailStats {
  ttft?: LatencyStageStat;
  itl?: LatencyStageStat;
  tpot?: LatencyStageStat;
  e2e?: LatencyStageStat;
  queue?: LatencyStageStat;
  inference?: LatencyStageStat;
  prefill?: LatencyStageStat;
  decode?: LatencyStageStat;
}

export interface WorkloadStats {
  avgPromptTokens?: number | null;
  cumAvgPromptTokens?: number | null;
  promptTokensP50?: number | null;
  promptTokensP95?: number | null;
  avgGenTokens?: number | null;
  cumAvgGenTokens?: number | null;
  genTokensP50?: number | null;
  genTokensP95?: number | null;
  avgPrefillKvComputed?: number | null;
  cumAvgPrefillKvComputed?: number | null;
  prefillKvComputedP50?: number | null;
  prefillKvComputedP95?: number | null;
  avgIterTokens?: number | null;
  cumAvgIterTokens?: number | null;
  iterTokensP50?: number | null;
  iterTokensP95?: number | null;
  iterStepsPerSec: number;
  avgMaxGenTokens?: number | null;
  avgParamsMaxTokens?: number | null;
  avgParamsN?: number | null;
}

export interface ToolCallStats {
  streamingToolCall: number;
  streamingNoToolCall: number;
  nonStreamingToolCall: number;
  nonStreamingNoToolCall: number;
  totalInvocations: number;
  totalToolCalls: number;
  toolCallRatePct: number;
  invocationsPerSec: number;
}

export interface MfuStats {
  hasMetrics: boolean;
  tflopsPerGpu: number;
  readGBPerSec: number;
  writeGBPerSec: number;
  totalFlops: number;
  totalReadBytes: number;
  totalWriteBytes: number;
}

export interface HttpHandlerStat {
  handler: string;
  method: string;
  status: string;
  total: number;
  avgDurationMs?: number | null;
}

export interface HttpStats {
  total2xx: number;
  total4xx: number;
  total5xx: number;
  reqPerSec: number;
  err4xxPerSec: number;
  err5xxPerSec: number;
  durationP50Ms?: number | null;
  durationP95Ms?: number | null;
  durationAvgMs?: number | null;
  durationCumAvgMs?: number | null;
  reqBytesPerSec: number;
  respBytesPerSec: number;
  avgReqBytes?: number | null;
  avgRespBytes?: number | null;
  handlers?: HttpHandlerStat[];
}

export interface ProcessStats {
  rssBytes: number;
  vmsBytes: number;
  cpuPercent?: number | null;
  cpuSecondsTotal: number;
  openFds: number;
  maxFds: number;
  pythonVersion?: string;
  gcCollectionsTotal: number;
  gcCollectionsPerMin: number;
  gcObjectsCollectedTotal: number;
  gcUncollectableTotal: number;
}

export interface ExtendedMetrics {
  sleepState?: EngineSleepState;
  cacheConfig?: CacheConfigInfo;
  requests?: RequestStats;
  cacheBreakdown?: CacheBreakdownStats;
  latencyDetail?: LatencyDetailStats;
  workload?: WorkloadStats;
  toolCalls?: ToolCallStats;
  mfu?: MfuStats;
  http?: HttpStats;
  process?: ProcessStats;
}

export interface PreemptionEvent {
  ts: number;
  nodeId: string;
  nodeName: string;
  delta: number;
  total: number;
  kvCachePct: number;
}

export type AlertLevel = 'normal' | 'warn' | 'critical';

export interface NodeSummary {
  id: string;
  name: string;
  url: string;
  modelName: string;
  status: 'ONLINE' | 'OFFLINE';
  scrapeDurationMs: number;
  scrapeMode?: 'active' | 'idle' | string;
  effectiveIntervalMs?: number;
  uptimeSec: number;
  lastError?: string;
  hasSpecDecode: boolean;
  dynamic: boolean;
  hasAuth?: boolean;
  alertLevel: AlertLevel;
  alertReasons?: string[];
  lastPreemptionTs?: number;
  totalGenTokens: number;
  totalPromptTokens: number;
  latest: MetricPoint | null;
  ext?: ExtendedMetrics;
}

export type TimeRange = '1m' | '5m' | '15m' | '1h' | '6h' | '24h' | '7d' | 'custom';

export interface CustomTimeRange {
  fromMs: number;
  toMs: number;
}

export interface StorageStats {
  enabled: boolean;
  dir?: string;
  retentionSec: number;
  cleanupIntervalSec: number;
  maxDiskMB: number;
  diskUsageBytes: number;
}

export interface ScrapeSettings {
  intervalMs: number;
  adaptive: boolean;
  idleIntervalMs: number;
  idleAfterSec: number;
}

export interface RuntimeInfo {
  scrapeIntervalMs: number;
  scrape?: ScrapeSettings;
  retentionSec: number;
  storage: StorageStats;
}

export interface SnapshotResponse {
  nodeId: string;
  range: TimeRange;
  fromMs?: number;
  toMs?: number;
  summary: NodeSummary;
  points: MetricPoint[];
  preemptions: PreemptionEvent[];
  nodes: NodeSummary[];
}

export interface StreamFrame {
  ts: number;
  nodes: NodeSummary[];
  cluster: NodeSummary;
  newPreemptions?: PreemptionEvent[];
}
