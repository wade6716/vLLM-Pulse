import { useEffect, useMemo, useState } from 'react';
import { Activity, Cpu, Flame, Globe, Layers, Sparkles } from 'lucide-react';
import type * as echarts from 'echarts';
import type { CustomTimeRange, MetricPoint, NodeSummary, PreemptionEvent, TimeRange } from '../types';
import { aggregateHistoryDiagnostics } from '../utils/chartSeries';
import {
  CHART_FONT_FAMILY,
  formatBytes,
  formatBytesPerSec,
  formatCompact,
  formatMs,
  formatRate,
  formatRpm,
  formatSleepState,
  formatTimeClock,
  kvThresholdTextClass,
} from '../utils/format';
import { EChartBox } from './EChartBox';
import { InfoTip } from './InfoTip';

interface DiagnosticPanelProps {
  activeNodeId: string;
  summary: NodeSummary | null;
  nodes: NodeSummary[];
  points: MetricPoint[];
  range: TimeRange;
  customRange: CustomTimeRange | null;
  preemptions: PreemptionEvent[];
  onSelectNode: (id: string) => void;
}

type DiagTab = 'cluster' | 'spec' | 'workload' | 'runtime' | 'preemptions';

function rangeBadgeLabel(range: TimeRange): string {
  switch (range) {
    case '1m':
      return '近 1分';
    case '5m':
      return '近 5分';
    case '15m':
      return '近 15分';
    case '1h':
      return '近 1时';
    case '6h':
      return '近 6时';
    case '24h':
      return '近 24时';
    case '7d':
      return '近 7天';
    case 'custom':
      return '历史回放';
  }
}

function SegmentedBar({
  segments,
}: {
  segments: Array<{ value: number; color: string; label?: string }>;
}) {
  const total = segments.reduce((sum, s) => sum + Math.max(0, s.value), 0);
  if (total <= 0) {
    return <div className="h-[3.5px] w-full rounded-full bg-white/[0.06]" />;
  }
  return (
    <div className="h-[3.5px] w-full rounded-full bg-white/[0.06] overflow-hidden flex gap-[1.5px]">
      {segments
        .filter((s) => s.value > 0)
        .map((s, i) => {
          const pct = Math.max(2, (s.value / total) * 100);
          return (
            <div
              key={s.label ?? i}
              title={s.label ? `${s.label}: ${((s.value / total) * 100).toFixed(1)}%` : undefined}
              className="h-full rounded-full transition-all duration-300"
              style={{ width: `${pct}%`, backgroundColor: s.color }}
            />
          );
        })}
    </div>
  );
}

export function DiagnosticPanel({
  activeNodeId,
  summary,
  nodes,
  points,
  range,
  customRange,
  preemptions,
  onSelectNode,
}: DiagnosticPanelProps) {
  const isHistory = range === 'custom';
  const hist = useMemo(() => aggregateHistoryDiagnostics(points), [points]);
  const hasHistDiag = hist.diagPointCount > 0;

  const liveSpec = summary?.latest?.specDecode;
  const displaySpec = hist.specDecode ?? liveSpec;
  const isCluster = activeNodeId === 'all';
  const showSpecDecode =
    !isCluster && Boolean((summary?.hasSpecDecode || hist.specDecode?.enabled) && displaySpec?.enabled);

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
    const positions = displaySpec?.perPosition ?? [];
    return {
      animation: false,
      grid: { left: 36, right: 10, top: 20, bottom: 22 },
      tooltip: {
        trigger: 'axis',
        backgroundColor: 'rgba(19, 21, 27, 0.96)',
        borderColor: 'rgba(255, 255, 255, 0.14)',
        borderWidth: 1,
        borderRadius: 12,
        padding: [8, 12],
        textStyle: { color: '#F5F5F7', fontSize: 12, fontFamily: CHART_FONT_FAMILY },
        valueFormatter: (v: unknown) => (typeof v === 'number' ? `${v.toFixed(1)}%` : '--'),
      },
      xAxis: {
        type: 'category',
        data: positions.map((p) => `位置 ${p.position}`),
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          color: 'rgba(235, 235, 245, 0.56)',
          fontSize: 10,
          fontFamily: CHART_FONT_FAMILY,
        },
      },
      yAxis: {
        type: 'value',
        min: 0,
        max: 100,
        interval: 25,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          color: 'rgba(235, 235, 245, 0.42)',
          fontSize: 10,
          fontFamily: CHART_FONT_FAMILY,
          formatter: '{value}%',
        },
        splitLine: { lineStyle: { color: 'rgba(255, 255, 255, 0.05)', type: 'dashed' } },
      },
      series: [
        {
          name: '位置接受率',
          type: 'bar',
          barWidth: '42%',
          showBackground: true,
          backgroundStyle: {
            color: 'rgba(255, 255, 255, 0.036)',
            borderRadius: [8, 8, 2, 2],
          },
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
                { offset: 0.52, color: '#0A84FF' },
                { offset: 1, color: '#5E5CE6' },
              ],
            },
            shadowBlur: 10,
            shadowColor: 'rgba(10, 132, 255, 0.25)',
          },
          label: {
            show: true,
            position: 'top',
            color: 'rgba(245, 245, 247, 0.9)',
            fontSize: 10,
            fontWeight: 600,
            fontFamily: CHART_FONT_FAMILY,
            formatter: (p: { value: unknown }) => `${Number(p.value).toFixed(0)}%`,
          },
        },
      ],
    };
  }, [displaySpec]);

  const ext = summary?.ext;
  const latest = summary?.latest;
  const recentEvents = [...preemptions].reverse().slice(0, 20);

  // Resolve range-aggregated values with graceful fallback to live ext for pre-upgrade shards
  const useRangeDiag = hasHistDiag;
  const reqRateQps = useRangeDiag
    ? (hist.avgReqPerSec ?? ext?.requests?.qps ?? latest?.reqPerSec)
    : (ext?.requests?.qps ?? latest?.reqPerSec);
  const stopVal = useRangeDiag ? hist.totalStop : ext?.requests?.stop;
  const lengthVal = useRangeDiag ? hist.totalLength : ext?.requests?.length;
  const abortVal = useRangeDiag ? hist.totalAbort : ext?.requests?.abort;
  const errorVal = useRangeDiag ? hist.totalError : ext?.requests?.error;
  const repeatVal = useRangeDiag ? hist.totalRepetition : ext?.requests?.repetition;

  const iterStepsVal = useRangeDiag
    ? (hist.avgIterStepsPerSec ?? ext?.workload?.iterStepsPerSec)
    : ext?.workload?.iterStepsPerSec;
  const avgPromptVal = useRangeDiag
    ? (hist.avgPromptTokens ?? ext?.workload?.avgPromptTokens ?? ext?.workload?.cumAvgPromptTokens)
    : (ext?.workload?.avgPromptTokens ?? ext?.workload?.cumAvgPromptTokens);
  const promptP95Val = useRangeDiag
    ? (hist.promptTokensP95 ?? ext?.workload?.promptTokensP95)
    : ext?.workload?.promptTokensP95;
  const avgGenVal = useRangeDiag
    ? (hist.avgGenTokens ?? ext?.workload?.avgGenTokens ?? ext?.workload?.cumAvgGenTokens)
    : (ext?.workload?.avgGenTokens ?? ext?.workload?.cumAvgGenTokens);
  const genP95Val = useRangeDiag
    ? (hist.genTokensP95 ?? ext?.workload?.genTokensP95)
    : ext?.workload?.genTokensP95;
  const avgIterTokVal = useRangeDiag
    ? (hist.avgIterTokens ?? ext?.workload?.avgIterTokens)
    : ext?.workload?.avgIterTokens;
  const avgPrefillKvVal = useRangeDiag
    ? (hist.avgPrefillKvComputed ??
      ext?.workload?.avgPrefillKvComputed ??
      ext?.workload?.cumAvgPrefillKvComputed)
    : (ext?.workload?.avgPrefillKvComputed ?? ext?.workload?.cumAvgPrefillKvComputed);

  const localCompVal = useRangeDiag ? hist.totalLocalCompute : ext?.cacheBreakdown?.localComputeTotal;
  const localCacheVal = useRangeDiag ? hist.totalLocalCacheHit : ext?.cacheBreakdown?.localCacheHitTotal;
  const extKvVal = useRangeDiag ? hist.totalExtKvTransfer : ext?.cacheBreakdown?.externalKvTransferTotal;

  const toolCallsVal = useRangeDiag ? hist.totalToolCalls : ext?.toolCalls?.totalToolCalls;
  const toolInvVal = useRangeDiag ? hist.totalToolInvocations : ext?.toolCalls?.totalInvocations;
  const hasToolData = useRangeDiag
    ? (toolInvVal !== undefined && toolInvVal > 0) || Boolean(ext?.toolCalls)
    : Boolean(ext?.toolCalls);

  const hasMfuData = useRangeDiag ? hist.hasMfu : Boolean(ext?.mfu?.hasMetrics);
  const mfuTflopsVal = useRangeDiag ? hist.avgMfuTflops : (ext?.mfu?.tflopsPerGpu ?? 0);

  const hasHttpData = useRangeDiag ? hist.hasHttp : Boolean(ext?.http);
  const httpReqQps = useRangeDiag ? (hist.avgHttpReqPerSec ?? ext?.http?.reqPerSec) : ext?.http?.reqPerSec;
  const http2xxVal = useRangeDiag ? hist.totalHttp2xx : (ext?.http?.total2xx ?? 0);
  const http4xxVal = useRangeDiag ? hist.totalHttp4xx : (ext?.http?.total4xx ?? 0);
  const http5xxVal = useRangeDiag ? hist.totalHttp5xx : (ext?.http?.total5xx ?? 0);
  const httpP50Val = useRangeDiag ? (hist.avgHttpP50Ms ?? ext?.http?.durationP50Ms) : ext?.http?.durationP50Ms;
  const httpP95Val = useRangeDiag ? (hist.avgHttpP95Ms ?? ext?.http?.durationP95Ms) : ext?.http?.durationP95Ms;
  const httpRespBpsVal = useRangeDiag ? hist.avgHttpRespBytesPerSec : (ext?.http?.respBytesPerSec ?? 0);

  const hasProcData = useRangeDiag ? hist.hasProcess : Boolean(ext?.process);
  const procCpuVal = useRangeDiag ? (hist.avgCpuPercent ?? ext?.process?.cpuPercent) : ext?.process?.cpuPercent;
  const procRssVal = useRangeDiag
    ? hist.avgRssBytes || ext?.process?.rssBytes || 0
    : (ext?.process?.rssBytes ?? 0);
  const procOpenFdsVal = useRangeDiag ? hist.avgOpenFds : (ext?.process?.openFds ?? 0);
  const procMaxFdsVal = useRangeDiag
    ? hist.maxFds || ext?.process?.maxFds || 0
    : (ext?.process?.maxFds ?? 0);
  const procGcVal = useRangeDiag
    ? hist.avgGcCollectionsPerMin
    : (ext?.process?.gcCollectionsPerMin ?? 0);

  const fdUsagePct = procMaxFdsVal > 0 ? Math.min(100, (procOpenFdsVal / procMaxFdsVal) * 100) : 0;
  const cpuBarPct = procCpuVal !== undefined && procCpuVal !== null ? Math.min(100, procCpuVal) : 0;

  const scopeBadgeText =
    activeTab === 'cluster'
      ? '实时节点'
      : useRangeDiag || activeTab === 'preemptions' || (activeTab === 'spec' && hist.specDecode !== null)
        ? `${rangeBadgeLabel(range)}汇总`
        : '实时快照';

  const customRangeHint =
    isHistory && customRange
      ? `${formatTimeClock(customRange.fromMs, false)}–${formatTimeClock(customRange.toMs, false)}`
      : null;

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
    <div className="group apple-card flex flex-col p-4 min-h-0">
      {/* 头部：标题 + 区间标识 + Apple 分段多标签 */}
      <div className="flex items-center justify-between gap-2 mb-2 shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          {renderHeaderIcon()}
          <span className="text-[13px] font-semibold text-[#F5F5F7] tracking-[-0.015em] shrink-0">
            深度诊断面板
          </span>
          <InfoTip
            title="全维度历史推理与系统诊断"
            formula="RPM · 结束原因 · Token/Batch 分布 · Prompt 来源 · ToolCalls · HTTP · 进程资源"
            description="支持随顶部所选时间区间（1分～7天及自定义历史回放）聚合展示请求结束原因、Token 长度分布、Step Batch、Prompt 来源、HTTP 网关、进程资源与投机解码；若遇到旧版未落盘历史分片则自动回退至实时快照。"
          />
          <span
            className={`px-1.5 py-0.5 rounded-md text-[9.5px] font-medium shrink-0 tabular-nums leading-none ${
              isHistory && activeTab !== 'cluster'
                ? 'bg-[#0A84FF]/18 text-[#64D2FF]'
                : 'bg-white/[0.055] text-white/50'
            }`}
            title={customRangeHint ? `历史区间 ${customRangeHint}` : undefined}
          >
            {scopeBadgeText}
          </span>
        </div>

        <div
          className="apple-segmented flex items-center select-none shrink-0"
          role="tablist"
          aria-label="诊断面板切换"
        >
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
                  : 'text-white/45 hover:text-white/85'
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
          {isHistory && (
            <div className="text-[10px] text-white/45 px-1">
              节点排行反映当前实时状态；点击任意节点可查看该节点的历史诊断聚合
            </div>
          )}
          {[...nodes]
            .sort((a, b) => (b.latest?.kvCachePct ?? 0) - (a.latest?.kvCachePct ?? 0))
            .map((n, idx) => {
              const pt = n.latest;
              const kv = pt?.kvCachePct ?? 0;
              const totalTok = (pt?.genTokPerSec ?? 0) + (pt?.promptTokPerSec ?? 0);
              const isCrit = n.status === 'OFFLINE' || kv >= 85 || (pt?.deltaPreemptions ?? 0) > 0;
              const barGradient =
                kv >= 85
                  ? 'linear-gradient(90deg, #FF9F0A, #FF453A)'
                  : kv >= 70
                    ? 'linear-gradient(90deg, #FFD60A, #FF9F0A)'
                    : 'linear-gradient(90deg, #30D158, #5AC8FA)';

              return (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => onSelectNode(n.id)}
                  className={`w-full text-left px-3 py-2 rounded-xl border transition-all cursor-pointer flex items-center justify-between gap-3 ${
                    isCrit
                      ? 'bg-[#FF453A]/[0.09] border-[#FF453A]/35 hover:bg-[#FF453A]/[0.15]'
                      : 'apple-subcard hover:bg-white/[0.075] hover:border-white/[0.11]'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <span
                      className={`w-5 h-5 rounded-md text-[10px] font-semibold tabular-nums flex items-center justify-center shrink-0 ${
                        idx === 0
                          ? 'bg-[#FF9F0A]/16 text-[#FFB340] border border-[#FF9F0A]/30'
                          : 'bg-white/[0.05] text-white/45 border border-white/[0.06]'
                      }`}
                    >
                      {idx + 1}
                    </span>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                            n.status === 'ONLINE'
                              ? 'bg-[#30D158] shadow-[0_0_6px_rgba(48,209,88,0.8)]'
                              : 'bg-[#FF453A]'
                          }`}
                        />
                        <span className="text-xs font-medium text-[#F5F5F7] truncate">{n.name}</span>
                        {n.hasSpecDecode && (
                          <span className="px-1.5 py-0.5 text-[9.5px] font-medium rounded-md bg-[#5E5CE6]/22 border border-[#5E5CE6]/32 text-[#A5B4FC] leading-none shrink-0">
                            投机解码
                          </span>
                        )}
                      </div>
                      <div className="mt-1.5 flex items-center gap-2">
                        <div className="flex-1 h-1.5 rounded-full bg-white/[0.07] overflow-hidden">
                          <div
                            className="h-full rounded-full transition-all duration-300"
                            style={{ width: `${Math.min(100, kv)}%`, background: barGradient }}
                          />
                        </div>
                        <span
                          className={`text-[11px] font-semibold tabular-nums w-9 text-right ${kvThresholdTextClass(kv)}`}
                        >
                          {kv.toFixed(0)}%
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-3 shrink-0 text-right tabular-nums">
                    <div>
                      <div className="text-xs font-semibold text-[#F5F5F7]">{formatRate(totalTok)}</div>
                      <div className="text-[9.5px] text-white/35">总 tok/s</div>
                    </div>
                    <span className="w-px h-5 bg-white/[0.07]" />
                    <div>
                      <div className="text-xs font-semibold text-[#DA8FFF]">{formatRpm(pt?.reqPerSec)}</div>
                      <div className="text-[9.5px] text-white/35">req/min</div>
                    </div>
                    <span className="w-px h-5 bg-white/[0.07]" />
                    <div>
                      <div className="text-xs font-semibold text-[#F5F5F7]">
                        {pt ? `${Math.round(pt.running)}/${Math.round(pt.waiting)}` : '--'}
                      </div>
                      <div className="text-[9.5px] text-white/35">运行/排队</div>
                    </div>
                  </div>
                </button>
              );
            })}
        </div>
      )}

      {/* 标签 2：投机解码专项诊断（带满额底轨柱状图） */}
      {activeTab === 'spec' && showSpecDecode && displaySpec && (
        <div className="flex-1 min-h-0 flex flex-col">
          <div className="flex flex-wrap items-center gap-1.5 mb-1.5 text-[10.5px] tabular-nums shrink-0">
            <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-lg bg-[#64D2FF]/10 border border-[#64D2FF]/22 text-white/90 font-medium">
              <span className="text-[#64D2FF]">平均长度</span>
              <strong>{displaySpec.meanAcceptanceLength.toFixed(2)}</strong>
            </span>
            <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-lg bg-[#5E5CE6]/14 border border-[#5E5CE6]/28 text-white/90 font-medium">
              <span className="w-1.5 h-1.5 rounded-full bg-[#A5B4FC]" />
              接受率 <strong>{displaySpec.acceptanceRate.toFixed(1)}%</strong>
            </span>
            <span className="px-2 py-0.5 rounded-lg bg-white/[0.045] border border-white/[0.06] text-white/75">
              Draft <strong className="text-[#F5F5F7]">{formatRate(displaySpec.draftTokensPerSec)}</strong> tok/s
            </span>
            <span className="px-2 py-0.5 rounded-lg bg-white/[0.045] border border-white/[0.06] text-white/75">
              接受 <strong className="text-[#30D158]">{formatRate(displaySpec.acceptedTokensPerSec)}</strong> tok/s
            </span>
          </div>

          <div className="flex-1 min-h-0 w-full">
            {displaySpec.perPosition && displaySpec.perPosition.length > 0 ? (
              <EChartBox option={specBarOption} />
            ) : (
              <div className="h-full flex items-center justify-center text-xs text-white/40">
                投机解码已启用，等待逐位置接受率样本
              </div>
            )}
          </div>
        </div>
      )}

      {/* 标签 3：负载画像（内嵌微型比例可视化条） */}
      {activeTab === 'workload' && (
        <div className="flex-1 min-h-0 overflow-y-auto noc-inner-scroll grid grid-cols-2 gap-2 pr-1">
          {/* 请求完成与结束原因 + 5 色比例条 */}
          <div className="apple-subcard px-3 py-2 flex flex-col justify-between gap-1.5">
            <div className="flex items-center justify-between text-[10px] text-white/48">
              <span>{useRangeDiag ? '区间结束原因' : '请求完成 & 结束原因'}</span>
              <span className="text-[#DA8FFF] font-semibold tabular-nums">
                {formatRpm(reqRateQps)} req/min
              </span>
            </div>
            <div className="grid grid-cols-5 gap-1 text-center tabular-nums">
              <div>
                <div className="text-xs font-semibold text-[#30D158]">{formatCompact(stopVal)}</div>
                <div className="text-[9px] text-white/40">stop</div>
              </div>
              <div>
                <div className="text-xs font-semibold text-[#FF9F0A]">{formatCompact(lengthVal)}</div>
                <div className="text-[9px] text-white/40">length</div>
              </div>
              <div>
                <div className="text-xs font-semibold text-[#FF6961]">{formatCompact(abortVal)}</div>
                <div className="text-[9px] text-white/40">abort</div>
              </div>
              <div>
                <div className="text-xs font-semibold text-[#FF453A]">{formatCompact(errorVal)}</div>
                <div className="text-[9px] text-white/40">error</div>
              </div>
              <div>
                <div className="text-xs font-semibold text-[#BF5AF2]">{formatCompact(repeatVal)}</div>
                <div className="text-[9px] text-white/40">repeat</div>
              </div>
            </div>
            <SegmentedBar
              segments={[
                { value: stopVal ?? 0, color: '#30D158', label: 'stop' },
                { value: lengthVal ?? 0, color: '#FF9F0A', label: 'length' },
                { value: abortVal ?? 0, color: '#FF6961', label: 'abort' },
                { value: errorVal ?? 0, color: '#FF453A', label: 'error' },
                { value: repeatVal ?? 0, color: '#BF5AF2', label: 'repeat' },
              ]}
            />
          </div>

          {/* Token 长度与 Step Batch 饱和度 */}
          <div className="apple-subcard px-3 py-2 flex flex-col justify-between gap-1.5">
            <div className="flex items-center justify-between text-[10px] text-white/48">
              <span>Token 分布 & Step Batch</span>
              <span className="text-[#64D2FF] font-semibold tabular-nums">
                {iterStepsVal !== undefined && iterStepsVal !== null
                  ? `${iterStepsVal.toFixed(1)} step/s`
                  : '--'}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-1.5 text-[11px] tabular-nums">
              <div>
                <div className="text-white/40 text-[9px]">输入均/P95</div>
                <div className="font-semibold text-[#F5F5F7]">
                  {formatCompact(avgPromptVal)} / {formatCompact(promptP95Val)}
                </div>
              </div>
              <div>
                <div className="text-white/40 text-[9px]">输出均/P95</div>
                <div className="font-semibold text-[#F5F5F7]">
                  {formatCompact(avgGenVal)} / {formatCompact(genP95Val)}
                </div>
              </div>
              <div>
                <div className="text-white/40 text-[9px]">Batch/步</div>
                <div className="font-semibold text-[#30D158]">
                  {avgIterTokVal !== undefined && avgIterTokVal !== null
                    ? `${avgIterTokVal.toFixed(1)} tok`
                    : '--'}
                </div>
              </div>
            </div>
            <SegmentedBar
              segments={[
                { value: avgPromptVal ?? 0, color: '#0A84FF', label: '平均输入' },
                { value: avgGenVal ?? 0, color: '#30D158', label: '平均输出' },
              ]}
            />
          </div>

          {/* Prompt 来源与新算 KV + 来源占比条 */}
          <div className="apple-subcard px-3 py-2 flex flex-col justify-between gap-1.5">
            <div className="flex items-center justify-between text-[10px] text-white/48">
              <span>{useRangeDiag ? '区间 Prompt 来源 & 新算 KV' : 'Prompt 来源 & Prefill 新算 KV'}</span>
              <span className="text-white/55 tabular-nums">新算 {formatCompact(avgPrefillKvVal)}</span>
            </div>
            <div className="grid grid-cols-3 gap-1.5 text-[11px] tabular-nums">
              <div>
                <div className="text-white/40 text-[9px]">本地计算</div>
                <div className="font-semibold text-[#F5F5F7]">{formatCompact(localCompVal)}</div>
              </div>
              <div>
                <div className="text-white/40 text-[9px]">缓存命中</div>
                <div className="font-semibold text-[#5AC8FA]">{formatCompact(localCacheVal)}</div>
              </div>
              <div>
                <div className="text-white/40 text-[9px]">外部KV传输</div>
                <div className="font-semibold text-[#A5B4FC]">{formatCompact(extKvVal)}</div>
              </div>
            </div>
            <SegmentedBar
              segments={[
                { value: localCacheVal ?? 0, color: '#5AC8FA', label: '缓存命中' },
                { value: localCompVal ?? 0, color: '#0A84FF', label: '本地计算' },
                { value: extKvVal ?? 0, color: '#5E5CE6', label: '外部KV传输' },
              ]}
            />
          </div>

          {/* Tool Call 解析 & MFU / 请求参数 */}
          <div className="apple-subcard px-3 py-2 flex flex-col justify-between gap-1.5">
            <div className="flex items-center justify-between text-[10px] text-white/48">
              <span>Tool Calling & 参数 / MFU</span>
              <span className="text-white/55 tabular-nums">
                max_tokens≈{formatCompact(ext?.workload?.avgParamsMaxTokens)}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-1.5 text-[11px] tabular-nums">
              <div>
                <div className="text-white/40 text-[9px]">
                  {useRangeDiag ? '区间工具 / 总解析' : '工具调用 / 总解析'}
                </div>
                <div className="font-semibold text-[#F5F5F7]">
                  {hasToolData
                    ? `${formatCompact(toolCallsVal)} / ${formatCompact(toolInvVal)}`
                    : '--'}
                </div>
              </div>
              <div>
                <div className="text-white/40 text-[9px]">MFU 算力 / 带宽</div>
                <div className="font-semibold text-white/80">
                  {hasMfuData ? `${mfuTflopsVal.toFixed(1)}TF` : '未启用 (0)'}
                </div>
              </div>
            </div>
            <SegmentedBar
              segments={[
                { value: toolCallsVal ?? 0, color: '#BF5AF2', label: '命中工具调用' },
                {
                  value: Math.max(0, (toolInvVal ?? 0) - (toolCallsVal ?? 0)),
                  color: 'rgba(255,255,255,0.18)',
                  label: '普通解析',
                },
              ]}
            />
          </div>
        </div>
      )}

      {/* 标签 4：HTTP 网关与进程/Python 运行时（含状态比例条与 CPU/FD 水位槽） */}
      {activeTab === 'runtime' && (
        <div className="flex-1 min-h-0 overflow-y-auto noc-inner-scroll grid grid-cols-2 gap-2 pr-1">
          {/* HTTP 网关状态 */}
          <div className="apple-subcard px-3 py-2 flex flex-col justify-between gap-1.5">
            <div className="flex items-center justify-between text-[10px] text-white/48">
              <span>{useRangeDiag ? '区间 HTTP API 网关' : 'HTTP API 网关'}</span>
              <span className="text-[#64D2FF] font-semibold tabular-nums">
                {hasHttpData ? `${formatRpm(httpReqQps)} req/min` : '--'}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-1.5 text-[11px] tabular-nums">
              <div>
                <div className="text-white/40 text-[9px]">2xx / 4xx / 5xx</div>
                <div className="font-semibold text-[#F5F5F7]">
                  {hasHttpData
                    ? `${formatCompact(http2xxVal)}/${Math.round(http4xxVal)}/${Math.round(http5xxVal)}`
                    : '--'}
                </div>
              </div>
              <div>
                <div className="text-white/40 text-[9px]">HTTP P50/P95</div>
                <div className="font-semibold text-[#F5F5F7]">
                  {formatMs(httpP50Val)}/{formatMs(httpP95Val)}
                </div>
              </div>
              <div>
                <div className="text-white/40 text-[9px]">响应出流量</div>
                <div className="font-semibold text-[#30D158] truncate">
                  {hasHttpData ? `${formatBytesPerSec(httpRespBpsVal)}` : '--'}
                </div>
              </div>
            </div>
            <SegmentedBar
              segments={[
                { value: http2xxVal, color: '#30D158', label: '2xx' },
                { value: http4xxVal, color: '#FF9F0A', label: '4xx' },
                { value: http5xxVal, color: '#FF453A', label: '5xx' },
              ]}
            />
          </div>

          {/* 进程资源 & Python GC */}
          <div className="apple-subcard px-3 py-2 flex flex-col justify-between gap-1.5">
            <div className="flex items-center justify-between text-[10px] text-white/48">
              <span>OS 进程 & Python {ext?.process?.pythonVersion || ''}</span>
              <span className="text-[#30D158] font-semibold tabular-nums">
                CPU {procCpuVal !== undefined && procCpuVal !== null ? `${procCpuVal.toFixed(1)}%` : '--'}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-1.5 text-[11px] tabular-nums">
              <div>
                <div className="text-white/40 text-[9px]">{useRangeDiag ? '均 RSS 内存' : 'RSS / VMS'}</div>
                <div className="font-semibold text-[#F5F5F7] truncate">
                  {hasProcData ? formatBytes(procRssVal) : '--'}
                </div>
              </div>
              <div>
                <div className="text-white/40 text-[9px]">文件描述符 FD</div>
                <div className="font-semibold text-[#F5F5F7]">
                  {hasProcData ? `${Math.round(procOpenFdsVal)}/${formatCompact(procMaxFdsVal)}` : '--'}
                </div>
              </div>
              <div>
                <div className="text-white/40 text-[9px]">GC 频率</div>
                <div className="font-semibold text-[#FF9F0A]">
                  {hasProcData ? `${procGcVal.toFixed(1)}/分` : '--'}
                </div>
              </div>
            </div>
            {/* CPU + FD 双迷你水位槽 */}
            <div className="grid grid-cols-2 gap-2">
              <div className="h-[3.5px] rounded-full bg-white/[0.06] overflow-hidden" title={`CPU ${cpuBarPct.toFixed(1)}%`}>
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{
                    width: `${Math.max(hasProcData ? 2 : 0, cpuBarPct)}%`,
                    background: 'linear-gradient(90deg, #30D158, #64D2FF)',
                  }}
                />
              </div>
              <div className="h-[3.5px] rounded-full bg-white/[0.06] overflow-hidden" title={`FD ${fdUsagePct.toFixed(1)}%`}>
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{
                    width: `${Math.max(hasProcData ? 2 : 0, fdUsagePct)}%`,
                    background: fdUsagePct >= 80 ? '#FF453A' : '#0A84FF',
                  }}
                />
              </div>
            </div>
          </div>

          {/* Top HTTP Handlers */}
          <div className="apple-subcard px-3 py-2 col-span-2">
            <div className="flex items-center justify-between text-[10px] text-white/48 mb-1">
              <span>API 路由明细 (累计 Top · 实时)</span>
              <span className="text-white/55">引擎状态：{formatSleepState(ext?.sleepState?.state)}</span>
            </div>
            {ext?.http?.handlers && ext.http.handlers.length > 0 ? (
              <div className="grid grid-cols-3 gap-1.5 text-[10px] tabular-nums">
                {ext.http.handlers.slice(0, 3).map((h, i) => (
                  <div
                    key={`${h.handler}-${h.status}-${i}`}
                    className="px-2 py-1 rounded-lg bg-black/25 border border-white/[0.05] flex items-center justify-between gap-2"
                  >
                    <span className="truncate text-white/75" title={`${h.method} ${h.handler}`}>
                      {h.method} {h.handler}
                    </span>
                    <span
                      className={
                        h.status.startsWith('2')
                          ? 'text-[#30D158] font-medium shrink-0'
                          : 'text-[#FF9F0A] font-medium shrink-0'
                      }
                    >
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
              <div className="text-[10px] text-white/45">{isHistory ? '峰容量排队' : '容量不足排队'}</div>
              <div className="metric-display text-[15px] font-semibold text-[#F5F5F7]">
                {isHistory
                  ? Math.round(hist.peakWaitingCapacity)
                  : latest
                    ? Math.round(latest.waitingCapacity)
                    : 0}
              </div>
            </div>
            <div className="apple-subcard px-2.5 py-1.5">
              <div className="text-[10px] text-white/45">{isHistory ? '峰延后排队' : '延后调度排队'}</div>
              <div className="metric-display text-[15px] font-semibold text-[#F5F5F7]">
                {isHistory
                  ? Math.round(hist.peakWaitingDeferred)
                  : latest
                    ? Math.round(latest.waitingDeferred)
                    : 0}
              </div>
            </div>
            <div className="apple-subcard px-2.5 py-1.5">
              <div className="text-[10px] text-white/45">{isHistory ? '区间抢占数' : '采集耗时'}</div>
              <div
                className={`metric-display text-[15px] font-semibold ${
                  isHistory && hist.totalDeltaPreemptions > 0 ? 'text-[#FF6961]' : 'text-[#30D158]'
                }`}
              >
                {isHistory
                  ? `+${Math.round(hist.totalDeltaPreemptions)}`
                  : `${summary?.scrapeDurationMs ?? 0} ms`}
              </div>
            </div>
            <div className="apple-subcard px-2.5 py-1.5">
              <div className="text-[10px] text-white/45">
                {isHistory ? '区间完成请求' : '累计生成/提示词'}
              </div>
              <div className="text-xs font-semibold tabular-nums text-[#F5F5F7] mt-0.5 truncate">
                {isHistory
                  ? `${formatCompact(hist.totalDeltaRequests)} req`
                  : `${formatCompact(summary?.totalGenTokens)} / ${formatCompact(summary?.totalPromptTokens)}`}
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
                  className="flex items-center justify-between px-3 py-1.5 rounded-xl bg-[#FF453A]/[0.08] border border-[#FF453A]/22 text-xs"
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
