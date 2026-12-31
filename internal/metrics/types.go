package metrics

import "github.com/wade6716/vllm-pulse/internal/config"

// SpecDecodePosRate represents acceptance rate (0..100%) for a single draft token position.
type SpecDecodePosRate struct {
	Position       int     `json:"position"`
	AcceptanceRate float64 `json:"acceptanceRate"`
}

// SpecDecodeSnapshot holds speculative decoding diagnostics for a node.
type SpecDecodeSnapshot struct {
	Enabled              bool                `json:"enabled"`
	MeanAcceptanceLength float64             `json:"meanAcceptanceLength"`
	AcceptanceRate       float64             `json:"acceptanceRate"`
	DraftTokensPerSec    float64             `json:"draftTokensPerSec"`
	AcceptedTokensPerSec float64             `json:"acceptedTokensPerSec"`
	PerPosition          []SpecDecodePosRate `json:"perPosition"`
}

// DiagSnapshot stores compact per-tick / 1-minute diagnostic telemetry for historical replay.
type DiagSnapshot struct {
	// Request finish reasons (per-tick / per-minute deltas)
	DeltaStop       float64 `json:"deltaStop,omitempty"`
	DeltaLength     float64 `json:"deltaLength,omitempty"`
	DeltaAbort      float64 `json:"deltaAbort,omitempty"`
	DeltaError      float64 `json:"deltaError,omitempty"`
	DeltaRepetition float64 `json:"deltaRepetition,omitempty"`

	// Workload & Step Batch
	AvgPromptTokens      *float64 `json:"avgPromptTokens,omitempty"`
	PromptTokensP95      *float64 `json:"promptTokensP95,omitempty"`
	AvgGenTokens         *float64 `json:"avgGenTokens,omitempty"`
	GenTokensP95         *float64 `json:"genTokensP95,omitempty"`
	AvgPrefillKvComputed *float64 `json:"avgPrefillKvComputed,omitempty"`
	AvgIterTokens        *float64 `json:"avgIterTokens,omitempty"`
	IterStepsPerSec      float64  `json:"iterStepsPerSec,omitempty"`

	// Prompt sources & Tool calls (per-tick / per-minute deltas)
	DeltaLocalCompute    float64 `json:"deltaLocalCompute,omitempty"`
	DeltaLocalCacheHit   float64 `json:"deltaLocalCacheHit,omitempty"`
	DeltaExtKvTransfer   float64 `json:"deltaExtKvTransfer,omitempty"`
	DeltaToolCalls       float64 `json:"deltaToolCalls,omitempty"`
	DeltaToolInvocations float64 `json:"deltaToolInvocations,omitempty"`

	// MFU (populated when vLLM reports non-zero MFU estimates)
	MfuTflopsPerGpu  float64 `json:"mfuTflopsPerGpu,omitempty"`
	MfuReadGBPerSec  float64 `json:"mfuReadGBPerSec,omitempty"`
	MfuWriteGBPerSec float64 `json:"mfuWriteGBPerSec,omitempty"`

	// HTTP API Gateway
	DeltaHttp2xx        float64  `json:"deltaHttp2xx,omitempty"`
	DeltaHttp4xx        float64  `json:"deltaHttp4xx,omitempty"`
	DeltaHttp5xx        float64  `json:"deltaHttp5xx,omitempty"`
	HttpReqPerSec       float64  `json:"httpReqPerSec,omitempty"`
	HttpDurationP50Ms   *float64 `json:"httpDurationP50Ms,omitempty"`
	HttpDurationP95Ms   *float64 `json:"httpDurationP95Ms,omitempty"`
	HttpReqBytesPerSec  float64  `json:"httpReqBytesPerSec,omitempty"`
	HttpRespBytesPerSec float64  `json:"httpRespBytesPerSec,omitempty"`

	// OS Process & Python Runtime
	RssBytes            float64  `json:"rssBytes,omitempty"`
	CpuPercent          *float64 `json:"cpuPercent,omitempty"`
	OpenFds             float64  `json:"openFds,omitempty"`
	MaxFds              float64  `json:"maxFds,omitempty"`
	GcCollectionsPerMin float64  `json:"gcCollectionsPerMin,omitempty"`
}

// MetricPoint is a single time-series point delivered to the frontend.
type MetricPoint struct {
	TimestampMs        int64               `json:"ts"`
	GenTokPerSec       float64             `json:"genTokPerSec"`
	PromptTokPerSec    float64             `json:"promptTokPerSec"`
	ReqPerSec          float64             `json:"reqPerSec,omitempty"`
	DeltaRequests      float64             `json:"deltaRequests,omitempty"`
	TotalRequests      float64             `json:"totalRequests,omitempty"`
	Running            float64             `json:"running"`
	Waiting            float64             `json:"waiting"`
	WaitingCapacity    float64             `json:"waitingCapacity"`
	WaitingDeferred    float64             `json:"waitingDeferred"`
	HasWaitingByReason bool                `json:"hasWaitingByReason"`
	KvCachePct         float64             `json:"kvCachePct"`
	MaxKvCachePct      float64             `json:"maxKvCachePct"`
	DeltaPreemptions   float64             `json:"deltaPreemptions"`
	TotalPreemptions   float64             `json:"totalPreemptions"`
	PrefixCacheHitRate *float64            `json:"prefixCacheHitRate"`
	PrefixCacheIdle    bool                `json:"prefixCacheIdle"`
	TtftP50Ms          *float64            `json:"ttftP50Ms"`
	TtftP95Ms          *float64            `json:"ttftP95Ms"`
	ItlP50Ms           *float64            `json:"itlP50Ms"`
	ItlP95Ms           *float64            `json:"itlP95Ms"`
	TpotP50Ms          *float64            `json:"tpotP50Ms,omitempty"`
	TpotP95Ms          *float64            `json:"tpotP95Ms,omitempty"`
	E2eP50Ms           *float64            `json:"e2eP50Ms,omitempty"`
	E2eP95Ms           *float64            `json:"e2eP95Ms,omitempty"`
	QueueP50Ms         *float64            `json:"queueP50Ms,omitempty"`
	QueueP95Ms         *float64            `json:"queueP95Ms,omitempty"`
	PrefillP50Ms       *float64            `json:"prefillP50Ms,omitempty"`
	PrefillP95Ms       *float64            `json:"prefillP95Ms,omitempty"`
	DecodeP50Ms        *float64            `json:"decodeP50Ms,omitempty"`
	DecodeP95Ms        *float64            `json:"decodeP95Ms,omitempty"`
	InferenceP50Ms     *float64            `json:"inferenceP50Ms,omitempty"`
	InferenceP95Ms     *float64            `json:"inferenceP95Ms,omitempty"`
	SpecDecode         *SpecDecodeSnapshot `json:"specDecode,omitempty"`
	Diag               *DiagSnapshot       `json:"diag,omitempty"`
}

// EngineSleepState tracks vLLM engine sleep mode status.
type EngineSleepState struct {
	State            string `json:"state"` // awake | sleep_l1 | sleep_l2 | sleeping
	Awake            bool   `json:"awake"`
	WeightsOffloaded bool   `json:"weightsOffloaded"`
	DiscardAll       bool   `json:"discardAll"`
	AwakeNodes       int    `json:"awakeNodes,omitempty"`
	TotalNodes       int    `json:"totalNodes,omitempty"`
}

// CacheConfigInfo holds static KV cache configuration attributes from vllm:cache_config_info.
type CacheConfigInfo struct {
	BlockSize             string `json:"blockSize,omitempty"`
	NumGpuBlocks          string `json:"numGpuBlocks,omitempty"`
	KvCacheSizeTokens     string `json:"kvCacheSizeTokens,omitempty"`
	GpuMemoryUtilization  string `json:"gpuMemoryUtilization,omitempty"`
	CacheDtype            string `json:"cacheDtype,omitempty"`
	EnablePrefixCaching   string `json:"enablePrefixCaching,omitempty"`
	KvCacheMaxConcurrency string `json:"kvCacheMaxConcurrency,omitempty"`
	KvOffloadingBackend   string `json:"kvOffloadingBackend,omitempty"`
	MambaBlockSize        string `json:"mambaBlockSize,omitempty"`
	MambaSsmCacheDtype    string `json:"mambaSsmCacheDtype,omitempty"`
	PrefixCachingHashAlgo string `json:"prefixCachingHashAlgo,omitempty"`
	SlidingWindow         string `json:"slidingWindow,omitempty"`
}

// RequestStats tracks request QPS and finish reason breakdowns.
type RequestStats struct {
	Qps              float64 `json:"qps"`
	Total            float64 `json:"total"`
	Stop             float64 `json:"stop"`
	Length           float64 `json:"length"`
	Abort            float64 `json:"abort"`
	Error            float64 `json:"error"`
	Repetition       float64 `json:"repetition"`
	WindowStop       float64 `json:"windowStop"`
	WindowLength     float64 `json:"windowLength"`
	WindowAbort      float64 `json:"windowAbort"`
	WindowError      float64 `json:"windowError"`
	WindowRepetition float64 `json:"windowRepetition"`
}

// CacheBreakdownStats tracks prompt token sources and prefix/external/multimodal caches.
type CacheBreakdownStats struct {
	LocalComputeTotal          float64  `json:"localComputeTotal"`
	LocalCacheHitTotal         float64  `json:"localCacheHitTotal"`
	ExternalKvTransferTotal    float64  `json:"externalKvTransferTotal"`
	PromptCachedTotal          float64  `json:"promptCachedTotal"`
	LocalComputeRate           float64  `json:"localComputeRate"`
	LocalCacheHitRate          float64  `json:"localCacheHitRate"`
	ExternalKvTransferRate     float64  `json:"externalKvTransferRate"`
	PrefixHitsTotal            float64  `json:"prefixHitsTotal"`
	PrefixQueriesTotal         float64  `json:"prefixQueriesTotal"`
	HasExternalPrefix          bool     `json:"hasExternalPrefix"`
	ExternalPrefixQueriesTotal float64  `json:"externalPrefixQueriesTotal"`
	ExternalPrefixHitsTotal    float64  `json:"externalPrefixHitsTotal"`
	ExternalPrefixHitRate      *float64 `json:"externalPrefixHitRate,omitempty"`
	HasMmCache                 bool     `json:"hasMmCache"`
	MmCacheQueriesTotal        float64  `json:"mmCacheQueriesTotal"`
	MmCacheHitsTotal           float64  `json:"mmCacheHitsTotal"`
	MmCacheHitRate             *float64 `json:"mmCacheHitRate,omitempty"`
}

// LatencyStageStat captures window average, cumulative average, P50, and P95 in milliseconds.
type LatencyStageStat struct {
	WindowAvgMs *float64 `json:"windowAvgMs,omitempty"`
	CumAvgMs    *float64 `json:"cumAvgMs,omitempty"`
	P50Ms       *float64 `json:"p50Ms,omitempty"`
	P95Ms       *float64 `json:"p95Ms,omitempty"`
}

// LatencyDetailStats breaks down request latency across all vLLM pipeline stages.
type LatencyDetailStats struct {
	Ttft      *LatencyStageStat `json:"ttft,omitempty"`
	Itl       *LatencyStageStat `json:"itl,omitempty"`
	Tpot      *LatencyStageStat `json:"tpot,omitempty"`
	E2e       *LatencyStageStat `json:"e2e,omitempty"`
	Queue     *LatencyStageStat `json:"queue,omitempty"`
	Inference *LatencyStageStat `json:"inference,omitempty"`
	Prefill   *LatencyStageStat `json:"prefill,omitempty"`
	Decode    *LatencyStageStat `json:"decode,omitempty"`
}

// WorkloadStats captures token length distributions, step batching, and request parameter stats.
type WorkloadStats struct {
	AvgPromptTokens         *float64 `json:"avgPromptTokens,omitempty"`
	CumAvgPromptTokens      *float64 `json:"cumAvgPromptTokens,omitempty"`
	PromptTokensP50         *float64 `json:"promptTokensP50,omitempty"`
	PromptTokensP95         *float64 `json:"promptTokensP95,omitempty"`
	AvgGenTokens            *float64 `json:"avgGenTokens,omitempty"`
	CumAvgGenTokens         *float64 `json:"cumAvgGenTokens,omitempty"`
	GenTokensP50            *float64 `json:"genTokensP50,omitempty"`
	GenTokensP95            *float64 `json:"genTokensP95,omitempty"`
	AvgPrefillKvComputed    *float64 `json:"avgPrefillKvComputed,omitempty"`
	CumAvgPrefillKvComputed *float64 `json:"cumAvgPrefillKvComputed,omitempty"`
	PrefillKvComputedP50    *float64 `json:"prefillKvComputedP50,omitempty"`
	PrefillKvComputedP95    *float64 `json:"prefillKvComputedP95,omitempty"`
	AvgIterTokens           *float64 `json:"avgIterTokens,omitempty"`
	CumAvgIterTokens        *float64 `json:"cumAvgIterTokens,omitempty"`
	IterTokensP50           *float64 `json:"iterTokensP50,omitempty"`
	IterTokensP95           *float64 `json:"iterTokensP95,omitempty"`
	IterStepsPerSec         float64  `json:"iterStepsPerSec"`
	AvgMaxGenTokens         *float64 `json:"avgMaxGenTokens,omitempty"`
	AvgParamsMaxTokens      *float64 `json:"avgParamsMaxTokens,omitempty"`
	AvgParamsN              *float64 `json:"avgParamsN,omitempty"`
}

// ToolCallStats tracks tool_call_parser_invocations_total counts and invocation rates.
type ToolCallStats struct {
	StreamingToolCall      float64 `json:"streamingToolCall"`
	StreamingNoToolCall    float64 `json:"streamingNoToolCall"`
	NonStreamingToolCall   float64 `json:"nonStreamingToolCall"`
	NonStreamingNoToolCall float64 `json:"nonStreamingNoToolCall"`
	TotalInvocations       float64 `json:"totalInvocations"`
	TotalToolCalls         float64 `json:"totalToolCalls"`
	ToolCallRatePct        float64 `json:"toolCallRatePct"`
	InvocationsPerSec      float64 `json:"invocationsPerSec"`
}

// MfuStats holds estimated GPU FLOPs and HBM read/write bandwidth rates.
type MfuStats struct {
	HasMetrics      bool    `json:"hasMetrics"`
	TflopsPerGpu    float64 `json:"tflopsPerGpu"`
	ReadGBPerSec    float64 `json:"readGBPerSec"`
	WriteGBPerSec   float64 `json:"writeGBPerSec"`
	TotalFlops      float64 `json:"totalFlops"`
	TotalReadBytes  float64 `json:"totalReadBytes"`
	TotalWriteBytes float64 `json:"totalWriteBytes"`
}

// HttpHandlerStat summarizes requests and average duration for a single HTTP route/method/status.
type HttpHandlerStat struct {
	Handler       string   `json:"handler"`
	Method        string   `json:"method"`
	Status        string   `json:"status"`
	Total         float64  `json:"total"`
	AvgDurationMs *float64 `json:"avgDurationMs,omitempty"`
}

// HttpStats aggregates API gateway request rates, latencies, and payload throughput.
type HttpStats struct {
	Total2xx         float64           `json:"total2xx"`
	Total4xx         float64           `json:"total4xx"`
	Total5xx         float64           `json:"total5xx"`
	ReqPerSec        float64           `json:"reqPerSec"`
	Err4xxPerSec     float64           `json:"err4xxPerSec"`
	Err5xxPerSec     float64           `json:"err5xxPerSec"`
	DurationP50Ms    *float64          `json:"durationP50Ms,omitempty"`
	DurationP95Ms    *float64          `json:"durationP95Ms,omitempty"`
	DurationAvgMs    *float64          `json:"durationAvgMs,omitempty"`
	DurationCumAvgMs *float64          `json:"durationCumAvgMs,omitempty"`
	ReqBytesPerSec   float64           `json:"reqBytesPerSec"`
	RespBytesPerSec  float64           `json:"respBytesPerSec"`
	AvgReqBytes      *float64          `json:"avgReqBytes,omitempty"`
	AvgRespBytes     *float64          `json:"avgRespBytes,omitempty"`
	Handlers         []HttpHandlerStat `json:"handlers,omitempty"`
}

// ProcessStats captures OS process memory, CPU, file descriptors, and Python GC telemetry.
type ProcessStats struct {
	RssBytes                float64  `json:"rssBytes"`
	VmsBytes                float64  `json:"vmsBytes"`
	CpuPercent              *float64 `json:"cpuPercent,omitempty"`
	CpuSecondsTotal         float64  `json:"cpuSecondsTotal"`
	OpenFds                 float64  `json:"openFds"`
	MaxFds                  float64  `json:"maxFds"`
	PythonVersion           string   `json:"pythonVersion,omitempty"`
	GcCollectionsTotal      float64  `json:"gcCollectionsTotal"`
	GcCollectionsPerMin     float64  `json:"gcCollectionsPerMin"`
	GcObjectsCollectedTotal float64  `json:"gcObjectsCollectedTotal"`
	GcUncollectableTotal    float64  `json:"gcUncollectableTotal"`
}

// ExtendedMetrics holds rich per-node / cluster diagnostics beyond the core time-series.
type ExtendedMetrics struct {
	SleepState     *EngineSleepState     `json:"sleepState,omitempty"`
	CacheConfig    *CacheConfigInfo      `json:"cacheConfig,omitempty"`
	Requests       *RequestStats         `json:"requests,omitempty"`
	CacheBreakdown *CacheBreakdownStats  `json:"cacheBreakdown,omitempty"`
	LatencyDetail  *LatencyDetailStats   `json:"latencyDetail,omitempty"`
	Workload       *WorkloadStats        `json:"workload,omitempty"`
	ToolCalls      *ToolCallStats        `json:"toolCalls,omitempty"`
	Mfu            *MfuStats             `json:"mfu,omitempty"`
	Http           *HttpStats            `json:"http,omitempty"`
	Process        *ProcessStats         `json:"process,omitempty"`
}

// PreemptionEvent captures an exact timestamp where deltaPreemptions > 0 occurred.
type PreemptionEvent struct {
	TimestampMs int64   `json:"ts"`
	NodeID      string  `json:"nodeId"`
	NodeName    string  `json:"nodeName"`
	Delta       float64 `json:"delta"`
	Total       float64 `json:"total"`
	KvCachePct  float64 `json:"kvCachePct"`
}

// NodeSummary describes current health, metadata, alert status, and latest metrics for a node or cluster.
type NodeSummary struct {
	ID                  string           `json:"id"`
	Name                string           `json:"name"`
	URL                 string           `json:"url"`
	ModelName           string           `json:"modelName"`
	Status              string           `json:"status"` // ONLINE | OFFLINE
	ScrapeDurationMs    int64            `json:"scrapeDurationMs"`
	ScrapeMode          string           `json:"scrapeMode,omitempty"` // active | idle
	EffectiveIntervalMs int64            `json:"effectiveIntervalMs,omitempty"`
	UptimeSec           int64            `json:"uptimeSec"`
	LastError         string       `json:"lastError,omitempty"`
	HasSpecDecode     bool         `json:"hasSpecDecode"`
	Dynamic           bool         `json:"dynamic"`
	HasAuth           bool         `json:"hasAuth,omitempty"`
	AlertLevel        string       `json:"alertLevel"` // normal | warn | critical
	AlertReasons      []string     `json:"alertReasons,omitempty"`
	LastPreemptionTs  int64        `json:"lastPreemptionTs,omitempty"`
	TotalGenTokens    float64          `json:"totalGenTokens"`
	TotalPromptTokens float64          `json:"totalPromptTokens"`
	Latest            *MetricPoint     `json:"latest"`
	Ext               *ExtendedMetrics `json:"ext,omitempty"`
}

// SnapshotResponse is returned by GET /api/snapshot.
type SnapshotResponse struct {
	NodeID      string            `json:"nodeId"`
	Range       string            `json:"range"`
	FromMs      int64             `json:"fromMs,omitempty"`
	ToMs        int64             `json:"toMs,omitempty"`
	Summary     NodeSummary       `json:"summary"`
	Points      []MetricPoint     `json:"points"`
	Preemptions []PreemptionEvent `json:"preemptions"`
	Nodes       []NodeSummary     `json:"nodes"`
}

// StreamFrame is broadcast once per second over GET /api/stream.
type StreamFrame struct {
	TimestampMs    int64             `json:"ts"`
	Nodes          []NodeSummary     `json:"nodes"`
	Cluster        NodeSummary       `json:"cluster"`
	NewPreemptions []PreemptionEvent `json:"newPreemptions,omitempty"`
}

// StorageStats describes the local persistence store state and retention configuration.
type StorageStats struct {
	Enabled            bool   `json:"enabled"`
	Dir                string `json:"dir,omitempty"`
	RetentionSec       int64  `json:"retentionSec"`
	CleanupIntervalSec int64  `json:"cleanupIntervalSec"`
	MaxDiskMB          int    `json:"maxDiskMB"`
	DiskUsageBytes     int64  `json:"diskUsageBytes"`
}

// ScrapeSettings exposes configurable active/adaptive polling parameters.
type ScrapeSettings struct {
	IntervalMs     int64 `json:"intervalMs"`
	Adaptive       bool  `json:"adaptive"`
	IdleIntervalMs int64 `json:"idleIntervalMs"`
	IdleAfterSec   int64 `json:"idleAfterSec"`
}

// RuntimeInfo surfaces active polling & storage settings to the API and UI.
type RuntimeInfo struct {
	ScrapeIntervalMs int64          `json:"scrapeIntervalMs"`
	Scrape           ScrapeSettings `json:"scrape"`
	RetentionSec     int64          `json:"retentionSec"`
	Storage          StorageStats   `json:"storage"`
}

// NodeOverride persists runtime UI edits made to a static (--target / --config) node.
type NodeOverride struct {
	Config   config.NodeConfig `json:"config"`
	BaseName string            `json:"baseName"`
	BaseURL  string            `json:"baseUrl"`
}

// NodePersistedState stores crash-safe recent state for fast restart hydration.
type NodePersistedState struct {
	ID                string        `json:"id"`
	ModelName         string        `json:"modelName"`
	HasSpecDecode     bool          `json:"hasSpecDecode"`
	TotalGenTokens    float64       `json:"totalGenTokens"`
	TotalPromptTokens float64       `json:"totalPromptTokens"`
	TotalPreemptions  float64       `json:"totalPreemptions"`
	LastPreemptionTs  int64         `json:"lastPreemptionTs,omitempty"`
	UptimeSec         int64         `json:"uptimeSec"`
	HighFreqPoints    []MetricPoint `json:"highFreqPoints,omitempty"`
}

// Persistence abstracts durable storage of 1-minute history shards and preemption events.
type Persistence interface {
	AppendMinutePoint(nodeID string, pt MetricPoint) error
	AppendPreemption(nodeID string, ev PreemptionEvent) error
	ReadHistory(nodeID string, fromMs, toMs int64) ([]MetricPoint, error)
	ReadPreemptions(nodeID string, fromMs, toMs int64) ([]PreemptionEvent, error)
}
