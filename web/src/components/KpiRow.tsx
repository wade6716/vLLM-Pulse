import { useMemo } from 'react';
import type * as echarts from 'echarts';
import type { MetricPoint, NodeSummary, TimeRange } from '../types';
import { summarizeValues } from '../utils/chartSeries';
import {
  CHART_FONT_FAMILY,
  computeSingleUserSpeed,
  formatCompact,
  formatMs,
  formatRate,
  formatRpm,
  formatTimeClock,
} from '../utils/format';
import { EChartBox } from './EChartBox';
import { InfoTip } from './InfoTip';

interface KpiRowProps {
  summary: NodeSummary | null;
  points: MetricPoint[];
  range: TimeRange;
}

function rangeTagLabel(range: TimeRange): string {
  switch (range) {
    case '1m':
      return '1分';
    case '5m':
      return '5分';
    case '15m':
      return '15分';
    case '1h':
      return '1时';
    case '6h':
      return '6时';
    case '24h':
      return '24时';
    case '7d':
      return '7天';
    case 'custom':
      return '历史';
  }
}

function buildSparkOption(
  points: MetricPoint[],
  values: (number | null)[],
  color: string,
  unitLabel: string,
  opts?: {
    isDashed?: boolean;
    isPct?: boolean;
    emptyText?: string;
    valueFmt?: (v: number) => string;
  },
): echarts.EChartsOption {
  const isDashed = opts?.isDashed ?? false;
  const spanMs = points.length > 1 ? points[points.length - 1].ts - points[0].ts : 0;
  const withSeconds = spanMs <= 20 * 60_000;
  const data = points.map((p, i) => [p.ts, values[i] ?? null]);

  let lastValidPoint: [number, number] | null = null;
  if (!isDashed) {
    for (let i = points.length - 1; i >= 0; i--) {
      const v = values[i];
      if (v !== null && v !== undefined && Number.isFinite(v)) {
        lastValidPoint = [points[i].ts, v];
        break;
      }
    }
  }

  const series: echarts.SeriesOption[] = [
    {
      type: 'line',
      data,
      showSymbol: false,
      smooth: 0.34,
      smoothMonotone: 'x',
      connectNulls: false,
      lineStyle: {
        width: 2,
        color,
        type: isDashed ? 'dashed' : 'solid',
        cap: 'round',
        join: 'round',
        shadowBlur: isDashed ? 0 : 8,
        shadowColor: isDashed ? 'transparent' : `${color}4A`,
        shadowOffsetY: 2,
      },
      areaStyle: isDashed
        ? undefined
        : {
            color: {
              type: 'linear',
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: `${color}34` },
                { offset: 0.58, color: `${color}0E` },
                { offset: 1, color: `${color}00` },
              ],
            },
          },
    },
  ];

  if (lastValidPoint) {
    series.push({
      type: 'scatter',
      data: [lastValidPoint],
      silent: true,
      symbolSize: 5.5,
      z: 5,
      itemStyle: {
        color,
        borderColor: 'rgba(255, 255, 255, 0.88)',
        borderWidth: 1.5,
        shadowBlur: 12,
        shadowColor: color,
      },
    });
  }

  return {
    animation: false,
    grid: { left: 2, right: 6, top: 6, bottom: 2 },
    tooltip: {
      trigger: 'axis',
      confine: true,
      backgroundColor: 'rgba(20, 22, 28, 0.95)',
      borderColor: 'rgba(255, 255, 255, 0.14)',
      borderWidth: 1,
      borderRadius: 10,
      padding: [5, 9],
      textStyle: { color: '#F5F5F7', fontSize: 11, fontFamily: CHART_FONT_FAMILY },
      axisPointer: {
        type: 'line',
        lineStyle: { color: 'rgba(255, 255, 255, 0.22)', width: 1, type: 'dashed' },
      },
      formatter: (params: unknown) => {
        const list = Array.isArray(params) ? params : [];
        if (list.length === 0) return '';
        const item = list[0] as { value?: [number, number | null] };
        const ts = item?.value?.[0];
        const val = item?.value?.[1];
        const timeStr = typeof ts === 'number' ? formatTimeClock(ts, withSeconds) : '';
        const valStr =
          val === null || val === undefined || Number.isNaN(val)
            ? (opts?.emptyText ?? '--')
            : opts?.valueFmt
              ? opts.valueFmt(val)
              : opts?.isPct
                ? `${val.toFixed(1)}%`
                : `${formatRate(val)} ${unitLabel}`;
        return `<div style="font-variant-numeric:tabular-nums"><span style="color:rgba(235,235,245,0.52);margin-right:8px">${timeStr}</span><strong style="color:#F5F5F7">${valStr}</strong></div>`;
      },
    },
    xAxis: {
      type: 'time',
      show: false,
      boundaryGap: [0, 0],
    },
    yAxis: {
      type: 'value',
      show: false,
      min: opts?.isPct
        ? 0
        : (v) => (v.min === v.max ? Math.max(0, v.min - 1) : Math.max(0, v.min)),
      max: opts?.isPct ? 100 : undefined,
    },
    series,
  };
}

export function KpiRow({ summary, points, range }: KpiRowProps) {
  const isHistory = range === 'custom';
  const rLabel = rangeTagLabel(range);
  const latest = summary?.latest ?? (points.length > 0 ? points[points.length - 1] : null);

  const genStats = useMemo(() => summarizeValues(points.map((p) => p.genTokPerSec)), [points]);
  const promptStats = useMemo(() => summarizeValues(points.map((p) => p.promptTokPerSec)), [points]);
  const qpsStats = useMemo(() => summarizeValues(points.map((p) => p.reqPerSec)), [points]);
  const runStats = useMemo(() => summarizeValues(points.map((p) => p.running)), [points]);
  const waitStats = useMemo(() => summarizeValues(points.map((p) => p.waiting)), [points]);
  const capStats = useMemo(() => summarizeValues(points.map((p) => p.waitingCapacity)), [points]);
  const prefixStats = useMemo(
    () => summarizeValues(points.map((p) => (p.prefixCacheIdle ? null : p.prefixCacheHitRate))),
    [points],
  );
  const avgGenTokRange = useMemo(
    () => summarizeValues(points.map((p) => p.diag?.avgGenTokens)),
    [points],
  );
  const avgPromptTokRange = useMemo(
    () => summarizeValues(points.map((p) => p.diag?.avgPromptTokens)),
    [points],
  );

  const genSpark = useMemo(
    () =>
      buildSparkOption(
        points,
        points.map((p) => p.genTokPerSec),
        '#30D158',
        'tok/s',
      ),
    [points],
  );
  const promptSpark = useMemo(
    () =>
      buildSparkOption(
        points,
        points.map((p) => p.promptTokPerSec),
        '#0A84FF',
        'tok/s',
      ),
    [points],
  );

  const capWaiting = isHistory ? (capStats.max ?? 0) : (latest?.waitingCapacity ?? 0);
  const defWaiting = latest?.waitingDeferred ?? 0;

  const queueColor = capWaiting >= 5 ? '#FF453A' : capWaiting > 0 ? '#FF9F0A' : '#64D2FF';
  const queueSpark = useMemo(
    () =>
      buildSparkOption(
        points,
        points.map((p) => p.running + p.waiting),
        queueColor,
        'req',
        { valueFmt: (v) => `${Math.round(v)} 请求` },
      ),
    [points, queueColor],
  );

  const isPrefixIdleLive = latest?.prefixCacheIdle ?? true;
  const isPrefixIdleDisplay = isHistory ? prefixStats.count === 0 : isPrefixIdleLive;
  const prefixSpark = useMemo(
    () =>
      buildSparkOption(
        points,
        points.map((p) => (p.prefixCacheIdle ? null : p.prefixCacheHitRate)),
        isPrefixIdleDisplay && prefixStats.count === 0 ? 'rgba(255,255,255,0.22)' : '#5AC8FA',
        '%',
        {
          isDashed: isPrefixIdleDisplay && prefixStats.count === 0,
          isPct: true,
          emptyText: '空闲 (无查询)',
        },
      ),
    [points, isPrefixIdleDisplay, prefixStats.count],
  );

  const queueCardTone =
    !isHistory && capWaiting >= 5
      ? 'apple-card-crit'
      : !isHistory && capWaiting > 0
        ? 'apple-card-warn'
        : 'card-glow-cyan';

  const ext = summary?.ext;
  const displayQps = isHistory ? qpsStats.avg : (ext?.requests?.qps ?? latest?.reqPerSec);
  const avgPromptTok = isHistory
    ? (avgPromptTokRange.avg ?? ext?.workload?.avgPromptTokens ?? ext?.workload?.cumAvgPromptTokens)
    : (ext?.workload?.avgPromptTokens ?? ext?.workload?.cumAvgPromptTokens);
  const avgGenTok = isHistory
    ? (avgGenTokRange.avg ?? ext?.workload?.avgGenTokens ?? ext?.workload?.cumAvgGenTokens)
    : (ext?.workload?.avgGenTokens ?? ext?.workload?.cumAvgGenTokens);
  const cachedPromptTotal = ext?.cacheBreakdown?.promptCachedTotal;
  const rangeCachedPrompt = useMemo(
    () => points.reduce((acc, p) => acc + (p.diag?.deltaLocalCacheHit ?? 0), 0),
    [points],
  );
  const totalCompleted = ext?.requests?.total ?? latest?.totalRequests;
  const windowCompleted = useMemo(
    () => points.reduce((acc, p) => acc + (p.deltaRequests ?? 0), 0),
    [points],
  );

  const singleUserSpeed = useMemo(() => {
    if (isHistory) {
      const speeds = points
        .map((p) => computeSingleUserSpeed(p))
        .filter((v): v is number => v !== null);
      if (speeds.length === 0) return null;
      return speeds.reduce((a, b) => a + b, 0) / speeds.length;
    }
    return computeSingleUserSpeed(latest);
  }, [isHistory, points, latest]);

  const genDisplayVal = isHistory ? genStats.avg : latest?.genTokPerSec;
  const promptDisplayVal = isHistory ? promptStats.avg : latest?.promptTokPerSec;
  const runDisplayVal = isHistory ? runStats.avg : latest?.running;
  const waitDisplayVal = isHistory ? waitStats.avg : latest?.waiting;
  const prefixDisplayVal = isHistory ? prefixStats.avg : latest?.prefixCacheHitRate;

  const hasSavedTokens = isHistory
    ? rangeCachedPrompt > 0
    : cachedPromptTotal !== undefined && cachedPromptTotal > 0;

  return (
    <section className="h-[18.5%] min-h-0 grid grid-cols-4 gap-3">
      {/* 卡片 1：生成吞吐 */}
      <div className="group apple-card card-glow-green flex flex-col justify-between px-4 py-3 min-h-0">
        {/* 第 1 行：统一左右标题与单枚主胶囊 */}
        <div className="flex items-center justify-between gap-2 min-w-0 shrink-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="w-1.5 h-1.5 rounded-full bg-[#30D158] shadow-[0_0_8px_rgba(48,209,88,0.8)] shrink-0" />
            <span className="text-xs font-medium text-white/65 truncate">生成吞吐</span>
            <InfoTip
              title="生成吞吐、单路速度与每分钟请求速率"
              formula="vllm:generation_tokens_total (5s) · RPM = QPS × 60 · 单路速度 ≈ 1000 / TPOT(ITL)"
              description="主数字为输出 Token 吞吐速率（历史回放模式下展示该区间均值），下方同步列出当前所选时间窗的均值/峰值、单用户体感输出速度与平均输出 Token 数；右上角展示每分钟完成请求数 (req/min)。"
            />
            {isHistory && (
              <span className="px-1.5 py-0.5 rounded-md bg-[#0A84FF]/18 text-[#64D2FF] text-[9.5px] font-medium leading-none shrink-0">
                历史均值
              </span>
            )}
          </div>
          {displayQps !== undefined && displayQps !== null ? (
            <span className="h-5 inline-flex items-center px-2 rounded-full bg-[#BF5AF2]/14 border border-[#BF5AF2]/25 text-[#DA8FFF] text-[10.5px] font-medium tabular-nums shrink-0">
              {formatRpm(displayQps)} req/min
            </span>
          ) : (
            <span className="h-5 inline-flex items-center px-2 rounded-full bg-white/[0.045] text-white/40 text-[10.5px] font-medium shrink-0">
              {isHistory ? '历史区间' : '近 5s'}
            </span>
          )}
        </div>

        {/* 第 2 行：大号精密主指标 */}
        <div className="flex items-baseline justify-between gap-2 min-w-0 shrink-0 mt-0.5">
          <div className="flex items-baseline gap-1.5 min-w-0">
            <span className="metric-display text-[29px] xl:text-[33px] font-semibold text-[#F5F5F7] leading-none">
              {formatRate(genDisplayVal)}
            </span>
            <span className="text-[11.5px] font-medium text-white/38">tok/s</span>
          </div>
          {avgGenTok !== undefined && avgGenTok !== null && (
            <span className="text-[10.5px] text-[#30D158]/85 font-medium tabular-nums shrink-0">
              均出 {formatCompact(avgGenTok)}
            </span>
          )}
        </div>

        {/* 第 3 行：统一副指标条 */}
        <div className="flex items-center gap-1.5 text-[10.5px] text-white/42 tabular-nums truncate shrink-0">
          <span>
            {rLabel}均 <strong className="text-white/75 font-medium">{formatRate(genStats.avg)}</strong>
          </span>
          <span className="text-white/18">·</span>
          <span>
            峰 <strong className="text-[#30D158]/90 font-medium">{formatRate(genStats.max)}</strong>
          </span>
          {singleUserSpeed !== null && (
            <>
              <span className="text-white/18">·</span>
              <span title="基于 TPOT / ITL 估算的单请求体感输出速度">
                单路 <strong className="text-[#64D2FF] font-medium">{formatRate(singleUserSpeed)}</strong>
              </span>
            </>
          )}
        </div>

        {/* 第 4 行：实时发光末端微图 */}
        <div className="h-[34%] min-h-[22px] w-full mt-0.5">
          <EChartBox option={genSpark} />
        </div>
      </div>

      {/* 卡片 2：提示词吞吐 */}
      <div className="group apple-card card-glow-blue flex flex-col justify-between px-4 py-3 min-h-0">
        <div className="flex items-center justify-between gap-2 min-w-0 shrink-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="w-1.5 h-1.5 rounded-full bg-[#0A84FF] shadow-[0_0_8px_rgba(10,132,255,0.8)] shrink-0" />
            <span className="text-xs font-medium text-white/65 truncate">提示词吞吐</span>
            <InfoTip
              title="提示词吞吐与输入长度"
              formula="vllm:prompt_tokens_total · vllm:request_prompt_tokens"
              description="每秒处理的输入提示词 Token 数（Prefill 阶段计算压力），下方同步展示当前所选时间窗的均值/峰值；右上角展示单请求平均输入 Token 数。"
            />
            {isHistory && (
              <span className="px-1.5 py-0.5 rounded-md bg-[#0A84FF]/18 text-[#64D2FF] text-[9.5px] font-medium leading-none shrink-0">
                历史均值
              </span>
            )}
          </div>
          {avgPromptTok !== undefined && avgPromptTok !== null ? (
            <span className="h-5 inline-flex items-center px-2 rounded-full bg-[#0A84FF]/14 border border-[#0A84FF]/28 text-[#64D2FF] text-[10.5px] font-medium tabular-nums shrink-0">
              均入 {formatCompact(avgPromptTok)}
            </span>
          ) : (
            <span className="h-5 inline-flex items-center px-2 rounded-full bg-white/[0.045] text-white/40 text-[10.5px] font-medium shrink-0">
              {isHistory ? '历史区间' : '近 5s'}
            </span>
          )}
        </div>

        <div className="flex items-baseline justify-between gap-2 min-w-0 shrink-0 mt-0.5">
          <div className="flex items-baseline gap-1.5 min-w-0">
            <span className="metric-display text-[29px] xl:text-[33px] font-semibold text-[#F5F5F7] leading-none">
              {formatRate(promptDisplayVal)}
            </span>
            <span className="text-[11.5px] font-medium text-white/38">tok/s</span>
          </div>
          <span className="text-[10.5px] text-white/32 font-medium shrink-0">
            {isHistory ? '历史区间' : '近 5s'}
          </span>
        </div>

        <div className="flex items-center gap-1.5 text-[10.5px] text-white/42 tabular-nums truncate shrink-0">
          <span>
            {rLabel}均 <strong className="text-white/75 font-medium">{formatRate(promptStats.avg)}</strong>
          </span>
          <span className="text-white/18">·</span>
          <span>
            峰 <strong className="text-[#64D2FF] font-medium">{formatRate(promptStats.max)}</strong>
          </span>
        </div>

        <div className="h-[34%] min-h-[22px] w-full mt-0.5">
          <EChartBox option={promptSpark} />
        </div>
      </div>

      {/* 卡片 3：并发与排队 */}
      <div className={`group apple-card flex flex-col justify-between px-4 py-3 min-h-0 ${queueCardTone}`}>
        <div className="flex items-center justify-between gap-2 min-w-0 shrink-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0"
              style={{
                backgroundColor: queueColor,
                boxShadow: `0 0 8px ${queueColor}CC`,
              }}
            />
            <span className="text-xs font-medium text-white/65 truncate">并发与排队</span>
            <InfoTip
              title="并发请求、排队与已完成请求数"
              formula="vllm:num_requests_{running,waiting} · vllm:request_success_total"
              description="左侧为正在 GPU 推理的请求数与等待调度请求数（「容量不足」代表 KV Cache 受限阻塞）；历史回放模式下自动展示该区间均值与峰值并发。右上绿色胶囊展示累计已完成请求数及当前时间窗新增数。"
            />
            {isHistory && (
              <span className="px-1.5 py-0.5 rounded-md bg-[#0A84FF]/18 text-[#64D2FF] text-[9.5px] font-medium leading-none shrink-0">
                历史
              </span>
            )}
          </div>
          <span className="h-5 inline-flex items-center px-2 rounded-full bg-[#30D158]/13 border border-[#30D158]/24 text-[#30D158] text-[10.5px] font-medium tabular-nums shrink-0">
            {isHistory
              ? `窗内 +${formatCompact(windowCompleted)}`
              : `完成 ${totalCompleted !== undefined ? formatCompact(totalCompleted) : '--'}${
                  windowCompleted > 0 ? ` (+${formatCompact(windowCompleted)})` : ''
                }`}
          </span>
        </div>

        <div className="flex items-baseline justify-between gap-2 min-w-0 shrink-0 mt-0.5">
          <div className="flex items-baseline gap-1.5 min-w-0">
            <span className="metric-display text-[29px] xl:text-[33px] font-semibold text-[#F5F5F7] leading-none">
              {runDisplayVal !== null && runDisplayVal !== undefined
                ? isHistory
                  ? runDisplayVal.toFixed(1)
                  : Math.round(runDisplayVal)
                : '--'}
            </span>
            <span className="text-white/22 text-xl font-normal">/</span>
            <span
              className={`metric-display text-[22px] xl:text-[25px] font-semibold leading-none ${
                capWaiting >= 5
                  ? 'text-[#FF453A]'
                  : capWaiting > 0
                    ? 'text-[#FF9F0A]'
                    : 'text-white/65'
              }`}
            >
              {waitDisplayVal !== null && waitDisplayVal !== undefined
                ? isHistory
                  ? waitDisplayVal.toFixed(1)
                  : Math.round(waitDisplayVal)
                : '--'}
            </span>
            <span className="text-[11px] text-white/35 ml-0.5">运行 / 排队</span>
          </div>

          {capWaiting > 0 && (
            <span
              className={`px-1.5 py-0.5 rounded-md text-[10px] font-semibold tabular-nums shrink-0 ${
                capWaiting >= 5
                  ? 'bg-[#FF453A]/20 text-[#FF6961] border border-[#FF453A]/35'
                  : 'bg-[#FF9F0A]/18 text-[#FFB340] border border-[#FF9F0A]/30'
              }`}
            >
              {isHistory ? '峰容量' : '容量不足'} {Math.round(capWaiting)}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 text-[10.5px] text-white/42 tabular-nums truncate shrink-0">
          <span>
            峰并发{' '}
            <strong className="text-white/75 font-medium">
              {runStats.max !== null ? Math.round(runStats.max) : '--'}
            </strong>
          </span>
          <span className="text-white/18">·</span>
          <span>
            峰排队{' '}
            <strong className="text-white/75 font-medium">
              {waitStats.max !== null ? Math.round(waitStats.max) : '--'}
            </strong>
          </span>
          {capWaiting === 0 &&
            !isHistory &&
            (latest?.queueP50Ms !== undefined && latest?.queueP50Ms !== null ? (
              <>
                <span className="text-white/18">·</span>
                <span>
                  排队 <strong className="text-white/70 font-medium">{formatMs(latest.queueP50Ms)}</strong>
                </span>
              </>
            ) : defWaiting > 0 ? (
              <>
                <span className="text-white/18">·</span>
                <span>
                  延后 <strong className="text-white/70 font-medium">{Math.round(defWaiting)}</strong>
                </span>
              </>
            ) : null)}
        </div>

        <div className="h-[34%] min-h-[22px] w-full mt-0.5">
          <EChartBox option={queueSpark} />
        </div>
      </div>

      {/* 卡片 4：Prefix Cache 命中率 */}
      <div className="group apple-card card-glow-cyan flex flex-col justify-between px-4 py-3 min-h-0">
        <div className="flex items-center justify-between gap-2 min-w-0 shrink-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                isPrefixIdleDisplay
                  ? 'bg-white/30'
                  : 'bg-[#5AC8FA] shadow-[0_0_8px_rgba(90,200,250,0.8)]'
              }`}
            />
            <span className="text-xs font-medium text-white/65 truncate">Prefix Cache 命中率</span>
            <InfoTip
              title="Prefix Cache 前缀缓存命中率（支持全区间历史查看）"
              formula="Δprefix_cache_hits / Δprefix_cache_queries"
              description="随顶部所选时间区间展示 Prefix Cache 历史趋势（悬停微图可查看任意时间点命中率，亦可在主脉搏图开启「Prefix」大图曲线与 KV 对比）；下方同步给出所选区间内有效查询的均值与峰值。"
            />
            {isHistory && (
              <span className="px-1.5 py-0.5 rounded-md bg-[#0A84FF]/18 text-[#64D2FF] text-[9.5px] font-medium leading-none shrink-0">
                历史均值
              </span>
            )}
          </div>
          {hasSavedTokens ? (
            <span className="h-5 inline-flex items-center px-2 rounded-full bg-[#5AC8FA]/14 border border-[#5AC8FA]/28 text-[#64D2FF] text-[10.5px] font-medium tabular-nums shrink-0">
              {isHistory
                ? `窗内省算 ${formatCompact(rangeCachedPrompt)}`
                : `省算 ${formatCompact(cachedPromptTotal)}`}
            </span>
          ) : (
            <span className="h-5 inline-flex items-center px-2 rounded-full bg-white/[0.045] text-white/40 text-[10.5px] font-medium shrink-0">
              {isHistory ? '历史区间' : isPrefixIdleLive ? '当前空闲' : '近 30s'}
            </span>
          )}
        </div>

        <div className="flex items-baseline justify-between gap-2 min-w-0 shrink-0 mt-0.5">
          <div className="flex items-baseline gap-1.5 min-w-0">
            {isPrefixIdleDisplay ? (
              <span className="text-[24px] xl:text-[27px] font-semibold text-white/35 tracking-tight leading-none">
                空闲
              </span>
            ) : (
              <>
                <span className="metric-display text-[29px] xl:text-[33px] font-semibold text-[#F5F5F7] leading-none">
                  {prefixDisplayVal !== null && prefixDisplayVal !== undefined
                    ? prefixDisplayVal.toFixed(1)
                    : '--'}
                </span>
                <span className="text-[11.5px] font-medium text-white/38">%</span>
              </>
            )}
          </div>
          <span className="text-[10.5px] text-white/32 font-medium shrink-0">
            {isHistory ? '历史区间' : isPrefixIdleLive ? '无查询' : '近 30s'}
          </span>
        </div>

        <div className="flex items-center gap-1.5 text-[10.5px] text-white/42 tabular-nums truncate shrink-0">
          {prefixStats.count > 0 ? (
            <>
              <span>
                {rLabel}均{' '}
                <strong className="text-white/75 font-medium">{prefixStats.avg!.toFixed(1)}%</strong>
              </span>
              <span className="text-white/18">·</span>
              <span>
                峰 <strong className="text-[#5AC8FA] font-medium">{prefixStats.max!.toFixed(1)}%</strong>
              </span>
            </>
          ) : (
            <span>{rLabel}内无有效缓存查询</span>
          )}
        </div>

        <div className="h-[34%] min-h-[22px] w-full mt-0.5">
          <EChartBox option={prefixSpark} />
        </div>
      </div>
    </section>
  );
}
