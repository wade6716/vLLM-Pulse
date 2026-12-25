import { useEffect, useState } from 'react';
import { LayoutGrid, X } from 'lucide-react';
import type { LatencyStageStat, NodeSummary } from '../types';
import {
  formatBytes,
  formatBytesPerSec,
  formatCompact,
  formatMs,
  formatQps,
  formatRate,
  formatSleepState,
  formatUptime,
} from '../utils/format';

interface AllMetricsModalProps {
  open: boolean;
  onClose: () => void;
  summary: NodeSummary | null;
  activeNodeLabel: string;
}

type CategoryKey = 'all' | 'inference' | 'latency' | 'cache' | 'workload' | 'http' | 'process';

const CATEGORIES: Array<{ id: CategoryKey; label: string }> = [
  { id: 'all', label: '全部指标' },
  { id: 'inference', label: '推理与请求' },
  { id: 'latency', label: '全链路延迟' },
  { id: 'cache', label: 'KV 与缓存' },
  { id: 'workload', label: '负载与参数' },
  { id: 'http', label: 'API 网关' },
  { id: 'process', label: '进程与配置' },
];

function MetricRow({
  label,
  prom,
  value,
  highlight,
}: {
  label: string;
  prom: string;
  value: string;
  highlight?: 'green' | 'amber' | 'red' | 'blue' | 'purple';
}) {
  const valColor =
    highlight === 'green'
      ? 'text-[#30D158]'
      : highlight === 'amber'
        ? 'text-[#FF9F0A]'
        : highlight === 'red'
          ? 'text-[#FF453A]'
          : highlight === 'blue'
            ? 'text-[#64D2FF]'
            : highlight === 'purple'
              ? 'text-[#DA8FFF]'
              : 'text-[#F5F5F7]';

  return (
    <div className="flex items-center justify-between gap-3 py-1.5 border-b border-white/[0.045] last:border-b-0">
      <div className="min-w-0">
        <div className="text-xs text-white/85 truncate">{label}</div>
        <div className="text-[10px] mono-nums text-white/35 truncate">{prom}</div>
      </div>
      <div className={`text-xs font-semibold tabular-nums shrink-0 ${valColor}`}>{value}</div>
    </div>
  );
}

function StageRow({ name, prom, st }: { name: string; prom: string; st?: LatencyStageStat }) {
  return (
    <tr className="border-b border-white/[0.045] last:border-b-0 text-xs tabular-nums">
      <td className="py-1.5 pr-2">
        <div className="text-white/85 font-medium">{name}</div>
        <div className="text-[10px] mono-nums text-white/35">{prom}</div>
      </td>
      <td className="py-1.5 px-2 text-right text-[#64D2FF] font-semibold">{formatMs(st?.p50Ms)}</td>
      <td className="py-1.5 px-2 text-right text-[#FF9F0A] font-semibold">{formatMs(st?.p95Ms)}</td>
      <td className="py-1.5 px-2 text-right text-white/80">{formatMs(st?.windowAvgMs)}</td>
      <td className="py-1.5 pl-2 text-right text-white/55">{formatMs(st?.cumAvgMs)}</td>
    </tr>
  );
}

export function AllMetricsModal({ open, onClose, summary, activeNodeLabel }: AllMetricsModalProps) {
  const [cat, setCat] = useState<CategoryKey>('all');

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const latest = summary?.latest;
  const ext = summary?.ext;
  const req = ext?.requests;
  const lat = ext?.latencyDetail;
  const cb = ext?.cacheBreakdown;
  const cc = ext?.cacheConfig;
  const wl = ext?.workload;
  const tc = ext?.toolCalls;
  const mfu = ext?.mfu;
  const http = ext?.http;
  const proc = ext?.process;
  const spec = latest?.specDecode;

  const show = (k: Exclude<CategoryKey, 'all'>) => cat === 'all' || cat === k;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center modal-backdrop p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div role="dialog" aria-modal="true" className="modal-panel w-[94vw] max-w-6xl max-h-[88vh] flex flex-col overflow-hidden">
        {/* 头部 */}
        <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-white/[0.08] shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-[#0A84FF]/16 border border-[#0A84FF]/32 flex items-center justify-center text-[#64D2FF] shrink-0">
              <LayoutGrid className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-[#F5F5F7] tracking-tight">全量指标全景视图</h2>
                <span className="px-2 py-0.5 rounded-full bg-white/[0.06] border border-white/[0.07] text-[11px] text-white/75 truncate max-w-[260px]">
                  {activeNodeLabel}
                </span>
              </div>
              <p className="text-[11px] text-white/42 truncate">
                实时展示当前 /metrics 接口采集到的全部推理、缓存、延迟、工作负载、HTTP 网关及进程运行时指标
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="关闭全景视图"
            className="p-1.5 rounded-xl bg-white/[0.05] hover:bg-white/[0.11] text-white/65 hover:text-[#F5F5F7] border border-white/[0.06] transition-colors cursor-pointer select-none"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 分类过滤栏 */}
        <div className="px-5 py-2.5 border-b border-white/[0.06] flex items-center gap-1.5 overflow-x-auto shrink-0 select-none bg-black/20">
          {CATEGORIES.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => setCat(c.id)}
              className={`px-3 py-1 rounded-lg text-xs font-medium transition-all cursor-pointer shrink-0 border ${
                cat === c.id
                  ? 'bg-[#0A84FF]/22 text-[#64D2FF] border-[#0A84FF]/42 shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]'
                  : 'bg-white/[0.04] text-white/58 border-white/[0.06] hover:bg-white/[0.09] hover:text-white/90'
              }`}
            >
              {c.label}
            </button>
          ))}
        </div>

        {/* 主体滚动区 */}
        <div className="flex-1 min-h-0 overflow-y-auto noc-inner-scroll p-5 grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* 1. 推理与请求 */}
          {show('inference') && (
            <div className="apple-subcard p-4 flex flex-col">
              <div className="text-xs font-semibold text-[#30D158] mb-2">1. 推理吞吐、并发与请求完成</div>
              <MetricRow label="生成吞吐 (5s 滑窗)" prom="vllm:generation_tokens_total" value={`${formatRate(latest?.genTokPerSec)} tok/s`} highlight="green" />
              <MetricRow label="提示词吞吐 (5s 滑窗)" prom="vllm:prompt_tokens_total" value={`${formatRate(latest?.promptTokPerSec)} tok/s`} highlight="blue" />
              <MetricRow label="请求完成速率 QPS (30s)" prom="vllm:request_success_total" value={`${formatQps(req?.qps ?? latest?.reqPerSec)} req/s`} highlight="purple" />
              <MetricRow label="运行中 / 排队请求" prom="vllm:num_requests_{running,waiting}" value={`${Math.round(latest?.running ?? 0)} / ${Math.round(latest?.waiting ?? 0)}`} />
              <MetricRow label="排队原因 (容量不足 / 延后)" prom="vllm:num_requests_waiting_by_reason" value={`${Math.round(latest?.waitingCapacity ?? 0)} / ${Math.round(latest?.waitingDeferred ?? 0)}`} highlight={(latest?.waitingCapacity ?? 0) > 0 ? 'amber' : undefined} />
              <MetricRow label="累计请求完成总数" prom="sum(vllm:request_success_total)" value={formatCompact(req?.total)} />
              <MetricRow label="结束原因 stop / length" prom='finished_reason="stop" | "length"' value={`${formatCompact(req?.stop)} / ${formatCompact(req?.length)}`} />
              <MetricRow label="异常结束 abort / error / repetition" prom='finished_reason="abort"|"error"|"repetition"' value={`${Math.round(req?.abort ?? 0)} / ${Math.round(req?.error ?? 0)} / ${Math.round(req?.repetition ?? 0)}`} highlight={(req?.error ?? 0) > 0 ? 'red' : undefined} />
              <MetricRow label="累计生成 / 提示词 Token" prom="generation_tokens_total / prompt_tokens_total" value={`${formatCompact(summary?.totalGenTokens)} / ${formatCompact(summary?.totalPromptTokens)}`} />
              <MetricRow label="引擎休眠状态" prom="vllm:engine_sleep_state" value={formatSleepState(ext?.sleepState?.state)} highlight={ext?.sleepState?.awake === false ? 'purple' : 'green'} />
              {spec?.enabled && (
                <MetricRow
                  label="投机解码 (长度 / 接受率 / Draft / Acc)"
                  prom="vllm:spec_decode_*"
                  value={`${spec.meanAcceptanceLength.toFixed(2)} · ${spec.acceptanceRate.toFixed(1)}% · ${formatRate(spec.draftTokensPerSec)}/${formatRate(spec.acceptedTokensPerSec)} tok/s`}
                  highlight="blue"
                />
              )}
            </div>
          )}

          {/* 2. 全链路延迟拆解 */}
          {show('latency') && (
            <div className="apple-subcard p-4 flex flex-col">
              <div className="text-xs font-semibold text-[#64D2FF] mb-2">2. 全链路阶段延迟拆解 (近30s P50/P95/均值 vs 累计均值)</div>
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-white/[0.08] text-[10px] text-white/45">
                    <th className="pb-1.5 font-medium">阶段指标</th>
                    <th className="pb-1.5 px-2 text-right font-medium">P50</th>
                    <th className="pb-1.5 px-2 text-right font-medium">P95</th>
                    <th className="pb-1.5 px-2 text-right font-medium">30s均</th>
                    <th className="pb-1.5 pl-2 text-right font-medium">累计均</th>
                  </tr>
                </thead>
                <tbody>
                  <StageRow name="首字延迟 TTFT" prom="vllm:time_to_first_token_seconds" st={lat?.ttft} />
                  <StageRow name="步间延迟 ITL" prom="vllm:inter_token_latency_seconds" st={lat?.itl} />
                  <StageRow name="单Token耗时 TPOT (真实)" prom="vllm:request_time_per_output_token_seconds" st={lat?.tpot} />
                  <StageRow name="端到端 E2E" prom="vllm:e2e_request_latency_seconds" st={lat?.e2e} />
                  <StageRow name="排队等待 Queue" prom="vllm:request_queue_time_seconds" st={lat?.queue} />
                  <StageRow name="RUNNING 推理总耗时" prom="vllm:request_inference_time_seconds" st={lat?.inference} />
                  <StageRow name="预填充 Prefill" prom="vllm:request_prefill_time_seconds" st={lat?.prefill} />
                  <StageRow name="解码 Decode" prom="vllm:request_decode_time_seconds" st={lat?.decode} />
                </tbody>
              </table>
            </div>
          )}

          {/* 3. KV 与缓存 */}
          {show('cache') && (
            <div className="apple-subcard p-4 flex flex-col">
              <div className="text-xs font-semibold text-[#FF9F0A] mb-2">3. KV Cache 压力、抢占与多级缓存拆解</div>
              <MetricRow label="KV Cache 使用率 (均值 / 峰值)" prom="vllm:kv_cache_usage_perc" value={`${(latest?.kvCachePct ?? 0).toFixed(1)}% / ${(latest?.maxKvCachePct ?? 0).toFixed(1)}%`} highlight={(latest?.kvCachePct ?? 0) >= 85 ? 'red' : (latest?.kvCachePct ?? 0) >= 70 ? 'amber' : 'green'} />
              <MetricRow label="请求抢占 (周期增量 / 累计)" prom="vllm:num_preemptions_total" value={`+${Math.round(latest?.deltaPreemptions ?? 0)} / ${Math.round(latest?.totalPreemptions ?? 0)}`} highlight={(latest?.deltaPreemptions ?? 0) > 0 ? 'red' : undefined} />
              <MetricRow label="Prefix Cache 命中率 (30s)" prom="vllm:prefix_cache_{hits,queries}_total" value={latest?.prefixCacheIdle ? '空闲' : `${(latest?.prefixCacheHitRate ?? 0).toFixed(1)}%`} highlight="blue" />
              <MetricRow label="Prefix Cache 累计命中 / 查询" prom="vllm:prefix_cache_{hits,queries}_total" value={`${formatCompact(cb?.prefixHitsTotal)} / ${formatCompact(cb?.prefixQueriesTotal)}`} />
              <MetricRow label="Prompt 本地计算 (累计 / 速率)" prom='source="local_compute"' value={`${formatCompact(cb?.localComputeTotal)} (${(cb?.localComputeRate ?? 0).toFixed(0)} tok/s)`} />
              <MetricRow label="Prompt 本地缓存命中 (累计 / 速率)" prom='source="local_cache_hit"' value={`${formatCompact(cb?.localCacheHitTotal)} (${(cb?.localCacheHitRate ?? 0).toFixed(0)} tok/s)`} highlight="blue" />
              <MetricRow label="Prompt 外部 KV 传输" prom='source="external_kv_transfer"' value={`${formatCompact(cb?.externalKvTransferTotal)} (${(cb?.externalKvTransferRate ?? 0).toFixed(0)} tok/s)`} />
              <MetricRow label="累计已缓存 Prompt Tokens" prom="vllm:prompt_tokens_cached_total" value={formatCompact(cb?.promptCachedTotal)} />
              <MetricRow label="外部 Prefix Cache (命中 / 查询)" prom="vllm:external_prefix_cache_*" value={`${formatCompact(cb?.externalPrefixHitsTotal)} / ${formatCompact(cb?.externalPrefixQueriesTotal)}`} />
              <MetricRow label="多模态 MM Cache (命中 / 查询)" prom="vllm:mm_cache_*" value={`${formatCompact(cb?.mmCacheHitsTotal)} / ${formatCompact(cb?.mmCacheQueriesTotal)}`} />
            </div>
          )}

          {/* 4. 工作负载分布与请求参数 */}
          {show('workload') && (
            <div className="apple-subcard p-4 flex flex-col">
              <div className="text-xs font-semibold text-[#DA8FFF] mb-2">4. 工作负载长度分布、Batch 饱和度与 Tool Calls</div>
              <MetricRow label="单请求输入长度 (30s均 / 累计均 / P95)" prom="vllm:request_prompt_tokens" value={`${formatCompact(wl?.avgPromptTokens)} / ${formatCompact(wl?.cumAvgPromptTokens)} / ${formatCompact(wl?.promptTokensP95)}`} />
              <MetricRow label="单请求输出长度 (30s均 / 累计均 / P95)" prom="vllm:request_generation_tokens" value={`${formatCompact(wl?.avgGenTokens)} / ${formatCompact(wl?.cumAvgGenTokens)} / ${formatCompact(wl?.genTokensP95)}`} />
              <MetricRow label="Prefill 新算 KV Tokens (30s均 / P95)" prom="vllm:request_prefill_kv_computed_tokens" value={`${formatCompact(wl?.avgPrefillKvComputed)} / ${formatCompact(wl?.prefillKvComputedP95)}`} />
              <MetricRow label="每 Step Batch Tokens (30s均 / P50 / P95)" prom="vllm:iteration_tokens_total" value={`${wl?.avgIterTokens?.toFixed(1) ?? '--'} / ${wl?.iterTokensP50?.toFixed(0) ?? '--'} / ${wl?.iterTokensP95?.toFixed(0) ?? '--'}`} highlight="green" />
              <MetricRow label="Engine Step 调度频率" prom="rate(vllm:iteration_tokens_total_count)" value={`${wl ? wl.iterStepsPerSec.toFixed(1) : '--'} step/s`} />
              <MetricRow label="请求参数均值 (max_tokens / max_gen / n)" prom="vllm:request_params_* / max_num_generation" value={`${formatCompact(wl?.avgParamsMaxTokens)} / ${formatCompact(wl?.avgMaxGenTokens)} / ${wl?.avgParamsN?.toFixed(2) ?? '--'}`} />
              <MetricRow label="Tool Parser 总解析 / 命中工具调用" prom="vllm:tool_call_parser_invocations_total" value={tc ? `${formatCompact(tc.totalInvocations)} / ${formatCompact(tc.totalToolCalls)} (${tc.toolCallRatePct.toFixed(2)}%)` : '--'} />
              <MetricRow label="Tool Parser 模式 (流式 / 非流式触发)" prom='mode="streaming"|"non_streaming"' value={tc ? `${Math.round(tc.streamingToolCall)} / ${Math.round(tc.nonStreamingToolCall)}` : '--'} />
              <MetricRow label="MFU 算力与 HBM 读写带宽" prom="vllm:estimated_{flops,read_bytes,write_bytes}_per_gpu" value={mfu?.hasMetrics ? `${mfu.tflopsPerGpu.toFixed(2)} TFLOPs · R ${mfu.readGBPerSec.toFixed(1)} / W ${mfu.writeGBPerSec.toFixed(1)} GB/s` : '未上报 (0)'} />
            </div>
          )}

          {/* 5. API 网关 */}
          {show('http') && (
            <div className="apple-subcard p-4 flex flex-col">
              <div className="text-xs font-semibold text-[#5AC8FA] mb-2">5. HTTP API 网关状态与流量</div>
              <MetricRow label="HTTP 请求速率 (总 / 4xx / 5xx)" prom="http_requests_total" value={http ? `${formatQps(http.reqPerSec)} / ${formatQps(http.err4xxPerSec)} / ${formatQps(http.err5xxPerSec)} req/s` : '--'} highlight={(http?.err5xxPerSec ?? 0) > 0 ? 'red' : undefined} />
              <MetricRow label="累计状态码 (2xx / 4xx / 5xx)" prom='status="2xx"|"4xx"|"5xx"' value={http ? `${formatCompact(http.total2xx)} / ${Math.round(http.total4xx)} / ${Math.round(http.total5xx)}` : '--'} />
              <MetricRow label="HTTP 响应耗时 (P50 / P95 / 30s均)" prom="http_request_duration_highr_seconds" value={`${formatMs(http?.durationP50Ms)} / ${formatMs(http?.durationP95Ms)} / ${formatMs(http?.durationAvgMs)}`} />
              <MetricRow label="请求体带宽 / 平均请求大小" prom="http_request_size_bytes" value={http ? `${formatBytesPerSec(http.reqBytesPerSec)} · 均 ${formatBytes(http.avgReqBytes ?? 0)}` : '--'} />
              <MetricRow label="响应体带宽 / 平均响应大小" prom="http_response_size_bytes" value={http ? `${formatBytesPerSec(http.respBytesPerSec)} · 均 ${formatBytes(http.avgRespBytes ?? 0)}` : '--'} />
              {http?.handlers && http.handlers.length > 0 && (
                <div className="mt-2 pt-2 border-t border-white/[0.06] space-y-1">
                  <div className="text-[10px] text-white/45">路由分布明细</div>
                  {http.handlers.map((h, i) => (
                    <div key={`${h.handler}-${h.method}-${h.status}-${i}`} className="flex items-center justify-between text-[11px] tabular-nums">
                      <span className="mono-nums text-white/75 truncate">
                        {h.method} {h.handler} [{h.status}]
                      </span>
                      <span className="text-white/85 font-medium shrink-0">
                        {formatCompact(h.total)}
                        {h.avgDurationMs !== undefined && h.avgDurationMs !== null ? ` · 均 ${formatMs(h.avgDurationMs)}` : ''}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* 6. 进程资源与 KV 静态配置 */}
          {show('process') && (
            <div className="apple-subcard p-4 flex flex-col">
              <div className="text-xs font-semibold text-[#F5F5F7] mb-2">6. OS 进程、Python 运行时与 KV 静态配置</div>
              <MetricRow label="常驻内存 RSS / 虚拟内存 VMS" prom="process_{resident,virtual}_memory_bytes" value={proc ? `${formatBytes(proc.rssBytes)} / ${formatBytes(proc.vmsBytes)}` : '--'} />
              <MetricRow label="进程 CPU 利用率 / 累计核秒" prom="process_cpu_seconds_total" value={proc ? `${proc.cpuPercent !== undefined && proc.cpuPercent !== null ? proc.cpuPercent.toFixed(1) + '%' : '--'} · ${proc.cpuSecondsTotal.toFixed(1)}s` : '--'} />
              <MetricRow label="打开文件描述符 Open / Max FDs" prom="process_{open,max}_fds" value={proc ? `${Math.round(proc.openFds)} / ${Math.round(proc.maxFds)}` : '--'} />
              <MetricRow label="Python 运行时 & 引擎时长" prom="python_info / process_start_time_seconds" value={`${proc?.pythonVersion || '--'} · ${formatUptime(summary?.uptimeSec ?? 0)}`} />
              <MetricRow label="Python GC 回收频率 / 累计次数" prom="python_gc_collections_total" value={proc ? `${proc.gcCollectionsPerMin.toFixed(1)}/min · ${formatCompact(proc.gcCollectionsTotal)}` : '--'} />
              <MetricRow label="GC 回收对象 / 不可回收对象" prom="python_gc_objects_{collected,uncollectable}_total" value={proc ? `${formatCompact(proc.gcObjectsCollectedTotal)} / ${Math.round(proc.gcUncollectableTotal)}` : '--'} highlight={(proc?.gcUncollectableTotal ?? 0) > 0 ? 'red' : undefined} />
              {cc && (
                <>
                  <MetricRow label="KV 容量 (Tokens / Blocks × BlockSize)" prom="vllm:cache_config_info" value={`${cc.kvCacheSizeTokens ?? '--'} tok · ${cc.numGpuBlocks ?? '--'}×${cc.blockSize ?? '--'}`} />
                  <MetricRow label="显存比例 / 最大满序列并发" prom="gpu_memory_utilization / kv_cache_max_concurrency" value={`${cc.gpuMemoryUtilization ?? '--'} · ${cc.kvCacheMaxConcurrency ?? '--'}x`} />
                  <MetricRow label="缓存类型 / 前缀哈希 / Offload" prom="cache_dtype / hash_algo / kv_offloading_backend" value={`${cc.cacheDtype ?? '--'} / ${cc.prefixCachingHashAlgo ?? '--'} / ${cc.kvOffloadingBackend ?? 'none'}`} />
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
