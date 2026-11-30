import { useEffect, useMemo, useState } from 'react';
import { Activity, Cpu, Flame, Globe, Layers, Sparkles } from 'lucide-react';
import type * as echarts from 'echarts';
import type { NodeSummary, PreemptionEvent } from '../types';
import {
  formatBytes,
  formatBytesPerSec,
  formatCompact,
  formatMs,
  formatQps,
  formatRate,
  formatSleepState,
  formatTimeClock,
  kvThresholdColor,
  kvThresholdTextClass,
} from '../utils/format';
import { EChartBox } from './EChartBox';
import { InfoTip } from './InfoTip';

interface DiagnosticPanelProps {
  activeNodeId: string;
  summary: NodeSummary | null;
  nodes: NodeSummary[];
  preemptions: PreemptionEvent[];
  onSelectNode: (id: string) => void;
}

type DiagTab = 'cluster' | 'spec' | 'workload' | 'runtime' | 'preemptions';

export function DiagnosticPanel({
  activeNodeId,
  summary,
  nodes,
  preemptions,
  onSelectNode,
}: DiagnosticPanelProps) {
  const spec = summary?.latest?.specDecode;
  const isCluster = activeNodeId === 'all';
  const showSpecDecode = !isCluster && Boolean(summary?.hasSpecDecode && spec?.enabled);

  const defaultTab: DiagTab = isCluster ? 'cluster' : showSpecDecode ? 'spec' : 'workload';
  const [activeTab, setActiveTab] = useState<DiagTab>(defaultTab);

  // Sync default tab when context changes (e.g., cluster <-> single node <-> spec node)
  useEffect(() => {
    setActiveTab((prev) => {
      if (isCluster) {
        return prev === 'workload' || prev === 'runtime' || prev === 'preemptions' ? prev : 'cluster';
      }
      if (prev === 'cluster') {
        return showSpecDecode ? 'spec' : 'workload';
      }
      if (prev === 'spec' && !showSpecDecode) {
        return 'workload';
      }
      return prev;
    });
  }, [activeNodeId, isCluster, showSpecDecode]);

  const tabs = useMemo(() => {
    const list: Array<{ id: DiagTab; label: string }> = [];
    if (isCluster) list.push({ id: 'cluster', label: '集群排行' });
    if (showSpecDecode) list.push({ id: 'spec', label: '投机解码' });
    list.push({ id: 'workload', label: '负载画像' });
    list.push({ id: 'runtime', label: '网关与进程' });
    list.push({ id: 'preemptions', label: '抢占流水' });
    return list;
  }, [isCluster, showSpecDecode]);

  const specBarOption = useMemo<echarts.EChartsOption>(() => {
    const positions = spec?.perPosition ?? [];
    return {
      animation: false,
      grid: { left: 36, right: 10, top: 20, bottom: 22 },
      tooltip: {
        trigger: 'axis',
        backgroundColor: 'rgba(38, 38, 42, 0.92)',
        borderColor: 'rgba(255, 255, 255, 0.14)',
        borderWidth: 1,
        borderRadius: 12,
        padding: [8, 12],
        textStyle: { color: '#F5F5F7', fontSize: 12 },
        valueFormatter: (v: unknown) => (typeof v === 'number' ? `${v.toFixed(1)}%` : '--'),
      },
      xAxis: {
        type: 'category',
        data: positions.map((p) => `位置 ${p.position}`),
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: 'rgba(235, 235, 245, 0.55)', fontSize: 10 },
      },
      yAxis: {
        type: 'value',
        min: 0,
        max: 100,
        interval: 25,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: 'rgba(235, 235, 245, 0.4)', fontSize: 10, formatter: '{value}%' },
        splitLine: { lineStyle: { color: 'rgba(255, 255, 255, 0.05)' } },
      },
      series: [
        {
          name: '位置接受率',
          type: 'bar',
          barWidth: '44%',
          data: positions.map((p) => p.acceptanceRate),
          itemStyle: {
            borderRadius: [8, 8, 2, 2],
            color: {
              type: 'linear',
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: '#64D2FF' },
                { offset: 1, color: '#5E5CE6' },
              ],
            },
          },
          label: {
            show: true,
            position: 'top',
            color: 'rgba(245, 245, 247, 0.85)',
            fontSize: 10,
            fontWeight: 600,
            formatter: (p: { value: unknown }) => `${Number(p.value).toFixed(0)}%`,
          },
        },
      ],
    };
  }, [spec]);

  const ext = summary?.ext;
  const latest = summary?.latest;
  const recentEvents = [...preemptions].reverse().slice(0, 20);

  const renderHeaderIcon = () => {
    switch (activeTab) {
      case 'cluster':
        return <Layers className="w-3.5 h-3.5 text-[#64D2FF]" />;
      case 'spec':
        return <Sparkles className="w-3.5 h-3.5 text-[#64D2FF]" />;
      case 'workload':
        return <Activity className="w-3.5 h-3.5 text-[#30D158]" />;
      case 'runtime':
        return <Globe className="w-3.5 h-3.5 text-[#BF5AF2]" />;
      default:
        return <Cpu className="w-3.5 h-3.5 text-[#FF9F0A]" />;
    }
  };

  return (
    <div className="apple-card flex flex-col p-4 min-h-0">
      {/* 头部：标题 + Apple 分段多标签 */}
      <div className="flex items-center justify-between gap-2 mb-2 shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          {renderHeaderIcon()}
          <span className="text-[13px] font-semibold text-[#F5F5F7] tracking-tight shrink-0">
            深度诊断面板
          </span>
          <InfoTip
            title="全维度推理与系统诊断"
            formula="QPS · 结束原因 · Token/Batch 分布 · Prompt 来源 · ToolCalls · HTTP · 进程资源"
            description="将投机解码速率、请求结束原因、输入/输出长度分布、Step Batch 饱和度、HTTP 网关与进程 CPU/内存/FD 资源、抢占流水统一收敛于此，随时切换标签互不遮挡。"
          />
        </div>

        <div className="apple-segmented flex items-center select-none shrink-0" role="tablist" aria-label="诊断面板切换">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`px-2 py-0.5 rounded-[7px] text-[10px] font-medium transition-all cursor-pointer ${
                activeTab === tab.id
                  ? 'apple-segmented-active text-[#F5F5F7]'
                  : 'text-white/45 hover:text-white/80'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* 标签 1：集群多节点负载排行 */}
      {activeTab === 'cluster' && isCluster && (
        <div className="flex-1 min-h-0 overflow-y-auto noc-inner-scroll space-y-2 pr-1">
          {[...nodes]
            .sort((a, b) => (b.latest?.kvCachePct ?? 0) - (a.latest?.kvCachePct ?? 0))
            .map((n) => {
              const pt = n.latest;
              const kv = pt?.kvCachePct ?? 0;
              const totalTok = (pt?.genTokPerSec ?? 0) + (pt?.promptTokPerSec ?? 0);
              const barColor = kvThresholdColor(kv);
              const isCrit = n.status === 'OFFLINE' || kv >= 85 || (pt?.deltaPreemptions ?? 0) > 0;

              return (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => onSelectNode(n.id)}
                  className={`w-full text-left px-3.5 py-2 rounded-xl border transition-all cursor-pointer flex items-center justify-between gap-3 ${
                    isCrit
                      ? 'bg-[#FF453A]/[0.09] border-[#FF453A]/35 hover:bg-[#FF453A]/[0.15]'
                      : 'apple-subcard hover:bg-white/[0.08]'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${
                          n.status === 'ONLINE' ? 'bg-[#30D158]' : 'bg-[#FF453A]'
                        }`}
                      />
                      <span className="text-xs font-medium text-[#F5F5F7] truncate">{n.name}</span>
                      {n.hasSpecDecode && (
                        <span className="px-1.5 py-0.5 text-[10px] font-medium rounded-full bg-[#5E5CE6]/25 text-[#A5B4FC] shrink-0">
                          投机解码
                        </span>
                      )}
                    </div>
                    <div className="mt-1.5 flex items-center gap-2.5">
                      <div className="flex-1 h-1.5 rounded-full bg-white/[0.08] overflow-hidden">
                        <div
                          className="h-full rounded-full transition-all duration-300"
                          style={{ width: `${Math.min(100, kv)}%`, backgroundColor: barColor }}
                        />
                      </div>
                      <span className={`text-[11px] font-medium tabular-nums w-10 text-right ${kvThresholdTextClass(kv)}`}>
                        {kv.toFixed(0)}%
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-4 shrink-0 text-right tabular-nums">
                    <div>
                      <div className="text-xs font-semibold text-[#F5F5F7]">{formatRate(totalTok)}</div>
                      <div className="text-[10px] text-white/35">总 tok/s</div>
                    </div>
                    <div>
                      <div className="text-xs font-semibold text-[#DA8FFF]">{formatQps(pt?.reqPerSec)}</div>
                      <div className="text-[10px] text-white/35">QPS</div>
                    </div>
                    <div>
                      <div className="text-xs font-semibold text-[#F5F5F7]">
                        {pt ? `${Math.round(pt.running)}/${Math.round(pt.waiting)}` : '--'}
                      </div>
                      <div className="text-[10px] text-white/35">运行/排队</div>
                    </div>
                  </div>
                </button>
              );
            })}
        </div>
      )}

      {/* 标签 2：投机解码专项诊断 */}
      {activeTab === 'spec' && showSpecDecode && spec && (
        <div className="flex-1 min-h-0 flex flex-col">
          <div className="flex flex-wrap items-center gap-1.5 mb-1.5 text-[11px] tabular-nums shrink-0">
            <span className="px-2 py-0.5 rounded-full bg-white/[0.06] text-white/85 font-medium">
              <span className="text-[#64D2FF] mr-1">平均长度</span>
              {spec.meanAcceptanceLength.toFixed(2)}
            </span>
            <span className="px-2 py-0.5 rounded-full bg-white/[0.06] text-white/85 font-medium">
              <span className="text-[#5E5CE6] mr-1">●</span>
              接受率 {spec.acceptanceRate.toFixed(1)}%
            </span>
            <span className="px-2 py-0.5 rounded-full bg-white/[0.05] text-white/75">
              Draft <strong className="text-[#F5F5F7]">{formatRate(spec.draftTokensPerSec)}</strong> tok/s
            </span>
            <span className="px-2 py-0.5 rounded-full bg-white/[0.05] text-white/75">
              接受 <strong className="text-[#30D158]">{formatRate(spec.acceptedTokensPerSec)}</strong> tok/s
            </span>
          </div>

          <div className="flex-1 min-h-0 w-full">
            {spec.perPosition && spec.perPosition.length > 0 ? (
              <EChartBox option={specBarOption} />
            ) : (
              <div className="h-full flex items-center justify-center text-xs text-white/40">
                投机解码已启用，等待逐位置接受率样本
              </div>
            )}
          </div>
        </div>
      )}

      {/* 标签 3：负载画像（QPS、结束原因、Token分布、Step Batch、Prompt来源、Tool Calls & MFU） */}
      {activeTab === 'workload' && (
        <div className="flex-1 min-h-0 overflow-y-auto noc-inner-scroll grid grid-cols-2 gap-2 pr-1">
          {/* 请求完成与结束原因 */}
          <div className="apple-subcard px-3 py-2 flex flex-col justify-between">
            <div className="flex items-center justify-between text-[10px] text-white/45 mb-1">
              <span>请求完成 & 结束原因</span>
              <span className="text-[#DA8FFF] font-medium tabular-nums">
                {formatQps(ext?.requests?.qps ?? latest?.reqPerSec)} req/s
              </span>
            </div>
            <div className="grid grid-cols-5 gap-1 text-center tabular-nums">
              <div>
                <div className="text-xs font-semibold text-[#30D158]">{formatCompact(ext?.requests?.stop)}</div>
                <div className="text-[9px] text-white/40">stop</div>
              </div>
              <div>
                <div className="text-xs font-semibold text-[#FF9F0A]">{formatCompact(ext?.requests?.length)}</div>
                <div className="text-[9px] text-white/40">length</div>
              </div>
              <div>
                <div className="text-xs font-semibold text-[#FF6961]">{formatCompact(ext?.requests?.abort)}</div>
                <div className="text-[9px] text-white/40">abort</div>
              </div>
              <div>
                <div className="text-xs font-semibold text-[#FF453A]">{formatCompact(ext?.requests?.error)}</div>
                <div className="text-[9px] text-white/40">error</div>
              </div>
              <div>
                <div className="text-xs font-semibold text-[#BF5AF2]">{formatCompact(ext?.requests?.repetition)}</div>
                <div className="text-[9px] text-white/40">repeat</div>
              </div>
            </div>
          </div>

          {/* Token 长度与 Step Batch 饱和度 */}
          <div className="apple-subcard px-3 py-2 flex flex-col justify-between">
            <div className="flex items-center justify-between text-[10px] text-white/45 mb-1">
              <span>Token 分布 & Step Batch</span>
              <span className="text-[#64D2FF] font-medium tabular-nums">
                {ext?.workload ? `${ext.workload.iterStepsPerSec.toFixed(1)} step/s` : '--'}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-1.5 text-[11px] tabular-nums">
              <div>
                <div className="text-white/40 text-[9px]">输入均/P95</div>
                <div className="font-semibold text-[#F5F5F7]">
                  {formatCompact(ext?.workload?.avgPromptTokens ?? ext?.workload?.cumAvgPromptTokens)} /{' '}
                  {formatCompact(ext?.workload?.promptTokensP95)}
                </div>
              </div>
              <div>
                <div className="text-white/40 text-[9px]">输出均/P95</div>
                <div className="font-semibold text-[#F5F5F7]">
                  {formatCompact(ext?.workload?.avgGenTokens ?? ext?.workload?.cumAvgGenTokens)} /{' '}
                  {formatCompact(ext?.workload?.genTokensP95)}
                </div>
              </div>
              <div>
                <div className="text-white/40 text-[9px]">Batch/步</div>
                <div className="font-semibold text-[#30D158]">
                  {ext?.workload?.avgIterTokens !== undefined && ext?.workload?.avgIterTokens !== null
                    ? `${ext.workload.avgIterTokens.toFixed(1)} tok`
                    : '--'}
                </div>
              </div>
            </div>
          </div>

          {/* Prompt 来源与新算 KV */}
          <div className="apple-subcard px-3 py-2 flex flex-col justify-between">
            <div className="flex items-center justify-between text-[10px] text-white/45 mb-1">
              <span>Prompt 来源 & Prefill 新算 KV</span>
              <span className="text-white/55 tabular-nums">
                新算 {formatCompact(ext?.workload?.avgPrefillKvComputed ?? ext?.workload?.cumAvgPrefillKvComputed)}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-1.5 text-[11px] tabular-nums">
              <div>
                <div className="text-white/40 text-[9px]">本地计算</div>
                <div className="font-semibold text-[#F5F5F7]">{formatCompact(ext?.cacheBreakdown?.localComputeTotal)}</div>
              </div>
              <div>
                <div className="text-white/40 text-[9px]">缓存命中</div>
                <div className="font-semibold text-[#5AC8FA]">{formatCompact(ext?.cacheBreakdown?.localCacheHitTotal)}</div>
              </div>
              <div>
                <div className="text-white/40 text-[9px]">外部KV传输</div>
                <div className="font-semibold text-white/75">{formatCompact(ext?.cacheBreakdown?.externalKvTransferTotal)}</div>
              </div>
            </div>
          </div>

          {/* Tool Call 解析 & MFU / 请求参数 */}
          <div className="apple-subcard px-3 py-2 flex flex-col justify-between">
            <div className="flex items-center justify-between text-[10px] text-white/45 mb-1">
              <span>Tool Calling & 参数 / MFU</span>
              <span className="text-white/55 tabular-nums">
                max_tokens≈{formatCompact(ext?.workload?.avgParamsMaxTokens)}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-1.5 text-[11px] tabular-nums">
              <div>
                <div className="text-white/40 text-[9px]">工具调用 / 总解析</div>
                <div className="font-semibold text-[#F5F5F7]">
                  {ext?.toolCalls
                    ? `${formatCompact(ext.toolCalls.totalToolCalls)} / ${formatCompact(ext.toolCalls.totalInvocations)}`
                    : '--'}
                </div>
              </div>
              <div>
                <div className="text-white/40 text-[9px]">MFU 算力 / 带宽</div>
                <div className="font-semibold text-white/80">
                  {ext?.mfu?.hasMetrics
                    ? `${ext.mfu.tflopsPerGpu.toFixed(1)}TF`
                    : '未启用 (0)'}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 标签 4：HTTP 网关与进程/Python 运行时 */}
      {activeTab === 'runtime' && (
        <div className="flex-1 min-h-0 overflow-y-auto noc-inner-scroll grid grid-cols-2 gap-2 pr-1">
          {/* HTTP 网关状态 */}
          <div className="apple-subcard px-3 py-2 flex flex-col justify-between">
            <div className="flex items-center justify-between text-[10px] text-white/45 mb-1">
              <span>HTTP API 网关</span>
              <span className="text-[#64D2FF] font-medium tabular-nums">
                {ext?.http ? `${formatQps(ext.http.reqPerSec)} req/s` : '--'}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-1.5 text-[11px] tabular-nums">
              <div>
                <div className="text-white/40 text-[9px]">2xx / 4xx / 5xx</div>
                <div className="font-semibold text-[#F5F5F7]">
                  {ext?.http
                    ? `${formatCompact(ext.http.total2xx)}/${Math.round(ext.http.total4xx)}/${Math.round(ext.http.total5xx)}`
                    : '--'}
                </div>
              </div>
              <div>
                <div className="text-white/40 text-[9px]">HTTP P50/P95</div>
                <div className="font-semibold text-[#F5F5F7]">
                  {formatMs(ext?.http?.durationP50Ms)}/{formatMs(ext?.http?.durationP95Ms)}
                </div>
              </div>
              <div>
                <div className="text-white/40 text-[9px]">入/出流量</div>
                <div className="font-semibold text-[#30D158] truncate">
                  {ext?.http ? `${formatBytesPerSec(ext.http.respBytesPerSec)}` : '--'}
                </div>
              </div>
            </div>
          </div>

          {/* 进程资源 & Python GC */}
          <div className="apple-subcard px-3 py-2 flex flex-col justify-between">
            <div className="flex items-center justify-between text-[10px] text-white/45 mb-1">
              <span>OS 进程 & Python {ext?.process?.pythonVersion || ''}</span>
              <span className="text-[#30D158] font-medium tabular-nums">
                CPU {ext?.process?.cpuPercent !== undefined && ext?.process?.cpuPercent !== null ? `${ext.process.cpuPercent.toFixed(1)}%` : '--'}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-1.5 text-[11px] tabular-nums">
              <div>
                <div className="text-white/40 text-[9px]">RSS / VMS</div>
                <div className="font-semibold text-[#F5F5F7] truncate">
                  {ext?.process ? formatBytes(ext.process.rssBytes) : '--'}
                </div>
              </div>
              <div>
                <div className="text-white/40 text-[9px]">文件描述符 FD</div>
                <div className="font-semibold text-[#F5F5F7]">
                  {ext?.process ? `${Math.round(ext.process.openFds)}/${formatCompact(ext.process.maxFds)}` : '--'}
                </div>
              </div>
              <div>
                <div className="text-white/40 text-[9px]">GC 频率</div>
                <div className="font-semibold text-[#FF9F0A]">
                  {ext?.process ? `${ext.process.gcCollectionsPerMin.toFixed(1)}/分` : '--'}
                </div>
              </div>
            </div>
          </div>

          {/* Top HTTP Handlers */}
          <div className="apple-subcard px-3 py-2 col-span-2">
            <div className="flex items-center justify-between text-[10px] text-white/45 mb-1">
              <span>API 路由明细 (http_requests_total)</span>
              <span className="text-white/50">
                引擎状态：{formatSleepState(ext?.sleepState?.state)}
              </span>
            </div>
            {ext?.http?.handlers && ext.http.handlers.length > 0 ? (
              <div className="grid grid-cols-3 gap-1.5 text-[10px] tabular-nums">
                {ext.http.handlers.slice(0, 3).map((h, i) => (
                  <div key={`${h.handler}-${h.status}-${i}`} className="px-2 py-1 rounded-lg bg-white/[0.03] flex items-center justify-between gap-2">
                    <span className="truncate text-white/75" title={`${h.method} ${h.handler}`}>
                      {h.method} {h.handler}
                    </span>
                    <span className={h.status.startsWith('2') ? 'text-[#30D158] shrink-0' : 'text-[#FF9F0A] shrink-0'}>
                      {formatCompact(h.total)}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-[11px] text-white/35">暂无 HTTP 路由样本</div>
            )}
          </div>
        </div>
      )}

      {/* 标签 5：抢占事件流与节点健康 */}
      {activeTab === 'preemptions' && (
        <div className="flex-1 min-h-0 flex flex-col">
          <div className="grid grid-cols-4 gap-2 mb-2 shrink-0 text-xs">
            <div className="apple-subcard px-2.5 py-1.5">
              <div className="text-[10px] text-white/45">容量不足排队</div>
              <div className="text-sm font-semibold tabular-nums text-[#F5F5F7]">
                {latest ? Math.round(latest.waitingCapacity) : 0}
              </div>
            </div>
            <div className="apple-subcard px-2.5 py-1.5">
              <div className="text-[10px] text-white/45">延后调度排队</div>
              <div className="text-sm font-semibold tabular-nums text-[#F5F5F7]">
                {latest ? Math.round(latest.waitingDeferred) : 0}
              </div>
            </div>
            <div className="apple-subcard px-2.5 py-1.5">
              <div className="text-[10px] text-white/45">采集耗时</div>
              <div className="text-sm font-semibold tabular-nums text-[#30D158]">
                {summary?.scrapeDurationMs ?? 0} ms
              </div>
            </div>
            <div className="apple-subcard px-2.5 py-1.5">
              <div className="text-[10px] text-white/45">累计生成/提示词</div>
              <div className="text-xs font-semibold tabular-nums text-[#F5F5F7] mt-0.5 truncate">
                {formatCompact(summary?.totalGenTokens)} / {formatCompact(summary?.totalPromptTokens)}
              </div>
            </div>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto noc-inner-scroll space-y-1.5 pr-1">
            {recentEvents.length === 0 ? (
              <div className="h-full flex items-center justify-center text-xs text-white/40">
                当前时间窗内无抢占事件
              </div>
            ) : (
              recentEvents.map((ev, idx) => (
                <div
                  key={`${ev.ts}-${idx}`}
                  className="flex items-center justify-between px-3 py-1.5 rounded-xl bg-[#FF453A]/[0.08] border border-[#FF453A]/20 text-xs"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Flame className="w-3.5 h-3.5 text-[#FF453A] shrink-0" />
                    <span className="tabular-nums text-white/80">{formatTimeClock(ev.ts, true)}</span>
                    <span className="px-2 py-0.5 rounded-full bg-[#FF453A]/20 text-[#FF6961] font-medium tabular-nums text-[10px]">
                      +{Math.round(ev.delta)} 次抢占
                    </span>
                  </div>
                  <div className="tabular-nums text-white/50 text-[11px] shrink-0">
                    KV {ev.kvCachePct.toFixed(1)}% · 累计 {Math.round(ev.total)}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
