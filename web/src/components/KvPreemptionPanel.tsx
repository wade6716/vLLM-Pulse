import { useEffect, useMemo, useRef, useState } from 'react';
import { Flame, ShieldCheck, Zap } from 'lucide-react';
import type * as echarts from 'echarts';
import type { MetricPoint, NodeSummary, TimeRange } from '../types';
import { summarizeValues } from '../utils/chartSeries';
import {
  CHART_DISPLAY_FONT_FAMILY,
  CHART_FONT_FAMILY,
  formatAgo,
  formatCompact,
  kvStatusLabel,
  kvThresholdColor,
  kvThresholdTextClass,
} from '../utils/format';
import { EChartBox } from './EChartBox';
import { InfoTip } from './InfoTip';

interface KvPreemptionPanelProps {
  summary: NodeSummary | null;
  points: MetricPoint[];
  range: TimeRange;
  nowMs: number;
}

function kvArcGradient(pct: number): echarts.LinearGradientObject {
  if (pct >= 85) {
    return {
      type: 'linear',
      x: 0,
      y: 1,
      x2: 1,
      y2: 0,
      colorStops: [
        { offset: 0, color: '#FF9F0A' },
        { offset: 0.45, color: '#FF453A' },
        { offset: 1, color: '#FF6961' },
      ],
    };
  }
  if (pct >= 70) {
    return {
      type: 'linear',
      x: 0,
      y: 1,
      x2: 1,
      y2: 0,
      colorStops: [
        { offset: 0, color: '#FFD60A' },
        { offset: 0.55, color: '#FF9F0A' },
        { offset: 1, color: '#FF7A00' },
      ],
    };
  }
  return {
    type: 'linear',
    x: 0,
    y: 1,
    x2: 1,
    y2: 0,
    colorStops: [
      { offset: 0, color: '#30D158' },
      { offset: 0.65, color: '#34D399' },
      { offset: 1, color: '#5AC8FA' },
    ],
  };
}

export function KvPreemptionPanel({ summary, points, range, nowMs }: KvPreemptionPanelProps) {
  const isHistory = range === 'custom';
  const latest = summary?.latest;
  const kvRangeStats = useMemo(() => summarizeValues(points.map((p) => p.kvCachePct)), [points]);
  const kvRangePeak = useMemo(
    () => points.reduce((acc, p) => Math.max(acc, p.kvCachePct, p.maxKvCachePct), 0),
    [points],
  );
  const rangePreemptions = useMemo(
    () => points.reduce((acc, p) => acc + (p.deltaPreemptions ?? 0), 0),
    [points],
  );

  const kvPct = isHistory ? (kvRangeStats.avg ?? 0) : (latest?.kvCachePct ?? 0);
  const maxKvPct = isHistory ? kvRangePeak : (latest?.maxKvCachePct ?? kvPct);
  const deltaPreempt = isHistory ? 0 : (latest?.deltaPreemptions ?? 0);
  const totalPreempt = isHistory ? rangePreemptions : (latest?.totalPreemptions ?? 0);
  const lastPreemptTs = summary?.lastPreemptionTs ?? 0;

  const [pulseActive, setPulseActive] = useState(false);
  const [pulseDelta, setPulseDelta] = useState(0);
  const pulseTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (deltaPreempt > 0) {
      setPulseActive(true);
      setPulseDelta(deltaPreempt);
      if (pulseTimerRef.current !== null) {
        window.clearTimeout(pulseTimerRef.current);
      }
      pulseTimerRef.current = window.setTimeout(() => {
        setPulseActive(false);
      }, 3200);
    }
  }, [deltaPreempt, latest?.ts]);

  useEffect(() => {
    return () => {
      if (pulseTimerRef.current !== null) {
        window.clearTimeout(pulseTimerRef.current);
      }
    };
  }, []);

  const ringOption = useMemo<echarts.EChartsOption>(() => {
    const color = kvThresholdColor(kvPct);
    const statusText = kvStatusLabel(kvPct);
    const detailColor = kvPct >= 70 ? color : '#F5F5F7';
    // 固定 data item 的 id，避免跨阈值切换 statusText（name）时 ECharts data.diff 误判为新增项，
    // 从而导致进度条与数值动画从 0 重新播放。
    const gaugeDataItem: NonNullable<echarts.GaugeSeriesOption['data']>[number] & { id: string } = {
      id: 'kv-cache-usage',
      value: Number(kvPct.toFixed(1)),
      name: statusText,
    };

    return {
      animation: true,
      animationDurationUpdate: 450,
      series: [
        // 外圈精密刻度环
        {
          id: 'kv-scale-ticks',
          type: 'gauge',
          startAngle: 218,
          endAngle: -38,
          min: 0,
          max: 100,
          splitNumber: 10,
          radius: '97%',
          center: ['50%', '55%'],
          silent: true,
          pointer: { show: false },
          anchor: { show: false },
          progress: { show: false },
          title: { show: false },
          detail: { show: false },
          axisLabel: { show: false },
          axisLine: { show: false },
          axisTick: {
            show: true,
            splitNumber: 4,
            length: 4,
            distance: 0,
            lineStyle: {
              color: 'rgba(255, 255, 255, 0.13)',
              width: 1,
            },
          },
          splitLine: {
            show: true,
            length: 7,
            distance: 0,
            lineStyle: {
              color: 'rgba(255, 255, 255, 0.24)',
              width: 1.25,
            },
          },
        },
        // 内部微光装饰细环
        {
          id: 'kv-inner-halo',
          type: 'gauge',
          startAngle: 218,
          endAngle: -38,
          min: 0,
          max: 100,
          radius: '76%',
          center: ['50%', '55%'],
          silent: true,
          pointer: { show: false },
          anchor: { show: false },
          progress: { show: false },
          axisTick: { show: false },
          splitLine: { show: false },
          axisLabel: { show: false },
          title: { show: false },
          detail: { show: false },
          axisLine: {
            roundCap: true,
            lineStyle: {
              width: 1.5,
              color: [
                [0.7, 'rgba(255, 255, 255, 0.06)'],
                [0.85, 'rgba(255, 159, 10, 0.28)'],
                [1, 'rgba(255, 69, 58, 0.36)'],
              ],
            },
          },
        },
        // 主渐变进度圆弧
        {
          id: 'kv-cache-gauge',
          type: 'gauge',
          startAngle: 218,
          endAngle: -38,
          min: 0,
          max: 100,
          radius: '87%',
          center: ['50%', '55%'],
          pointer: { show: false },
          anchor: { show: false },
          axisTick: { show: false },
          splitLine: { show: false },
          axisLabel: { show: false },
          axisLine: {
            roundCap: true,
            lineStyle: {
              width: 15,
              color: [[1, 'rgba(255, 255, 255, 0.065)']],
            },
          },
          progress: {
            show: true,
            width: 15,
            roundCap: true,
            itemStyle: {
              color: kvArcGradient(kvPct),
              shadowBlur: 20,
              shadowColor: `${color}62`,
            },
          },
          title: {
            show: true,
            offsetCenter: [0, '26%'],
            fontSize: 12,
            fontWeight: 500,
            fontFamily: CHART_FONT_FAMILY,
            color: kvPct >= 70 ? color : 'rgba(235, 235, 245, 0.56)',
          },
          detail: {
            valueAnimation: true,
            offsetCenter: [0, '-4%'],
            fontSize: 34,
            fontWeight: 600,
            fontFamily: CHART_DISPLAY_FONT_FAMILY,
            color: detailColor,
            formatter: (v: number) => `${v.toFixed(1)}%`,
          },
          data: [gaugeDataItem],
        },
      ],
    };
  }, [kvPct]);

  const cardTone =
    pulseActive || kvPct >= 85
      ? 'apple-card-crit'
      : kvPct >= 70
        ? 'apple-card-warn'
        : '';

  const cc = summary?.ext?.cacheConfig;
  const kvTokensNum = cc?.kvCacheSizeTokens ? Number(cc.kvCacheSizeTokens) : NaN;
  const usedKvTokens =
    !Number.isNaN(kvTokensNum) && kvTokensNum > 0 ? Math.round((kvPct / 100) * kvTokensNum) : NaN;
  const gpuUtilNum = cc?.gpuMemoryUtilization ? Number(cc.gpuMemoryUtilization) : NaN;
  const maxConcNum = cc?.kvCacheMaxConcurrency ? Number(cc.kvCacheMaxConcurrency) : NaN;
  const maxConcDisplay = !Number.isNaN(maxConcNum)
    ? `${maxConcNum.toFixed(2)}x`
    : cc?.kvCacheMaxConcurrency
      ? `${cc.kvCacheMaxConcurrency}x`
      : '--';

  const kvColor = kvThresholdColor(kvPct);

  return (
    <div className={`group apple-card flex flex-col justify-between p-4 min-h-0 ${cardTone}`}>
      {/* 标题栏 */}
      <div className="flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className="w-1.5 h-1.5 rounded-full shrink-0"
            style={{ backgroundColor: kvColor, boxShadow: `0 0 8px ${kvColor}B8` }}
          />
          <span className="text-[13px] font-semibold text-[#F5F5F7] tracking-[-0.015em] shrink-0">
            KV Cache 显存压力
          </span>
          <InfoTip
            title="KV Cache 显存块占用率"
            formula="vllm:kv_cache_usage_perc / gpu_cache_usage_perc"
            description="vLLM 显存中 KV Cache 块的使用比例。70%～85% 进入琥珀预警区，≥ 85% 进入红色高危区，极易触发容量排队与请求抢占重算。历史回放模式下自动展示所选区间均值与峰值。"
          />
          {isHistory && (
            <span className="px-1.5 py-0.5 rounded-md bg-[#0A84FF]/18 text-[#64D2FF] text-[9.5px] font-medium leading-none shrink-0">
              历史均值
            </span>
          )}
          {(isHistory || summary?.id === 'all') && maxKvPct > kvPct + 1 && (
            <span
              className={`text-[10.5px] tabular-nums px-2 py-0.5 rounded-full bg-white/[0.055] border border-white/[0.07] shrink-0 ${kvThresholdTextClass(maxKvPct)}`}
            >
              峰值 {maxKvPct.toFixed(1)}%
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 text-[10.5px] text-white/38 shrink-0 tabular-nums">
          <span className="flex items-center gap-1">
            <span className="w-1.5 h-1.5 rounded-full bg-[#FF9F0A]" />70%
          </span>
          <span className="flex items-center gap-1">
            <span className="w-1.5 h-1.5 rounded-full bg-[#FF453A]" />85%
          </span>
        </div>
      </div>

      {/* 双层刻度渐变圆环仪表 */}
      <div className="flex-1 min-h-0 w-full">
        <EChartBox option={ringOption} />
      </div>

      {/* KV Cache 容量配置信息条（内嵌可视化容量细条） */}
      {cc && (
        <div className="shrink-0 mb-2 px-3 py-2 rounded-xl bg-black/28 border border-white/[0.06] shadow-[inset_0_1px_0_rgba(255,255,255,0.03)]">
          <div className="flex items-center justify-between gap-2 text-[10.5px] text-white/60 tabular-nums">
            <div className="flex items-center gap-1.5 min-w-0 truncate">
              <span className="text-white/80 font-medium">
                {!Number.isNaN(usedKvTokens) && !Number.isNaN(kvTokensNum)
                  ? `已用 ≈${formatCompact(usedKvTokens)} / ${formatCompact(kvTokensNum)} tok`
                  : `容量 ${!Number.isNaN(kvTokensNum) ? `${formatCompact(kvTokensNum)} tok` : '--'}`}
              </span>
              {cc.numGpuBlocks && cc.blockSize && (
                <>
                  <span className="text-white/20">·</span>
                  <span>
                    {cc.numGpuBlocks}×{cc.blockSize} blk
                  </span>
                </>
              )}
              {!Number.isNaN(gpuUtilNum) && (
                <>
                  <span className="text-white/20">·</span>
                  <span>显存 {(gpuUtilNum * 100).toFixed(0)}%</span>
                </>
              )}
              {cc.kvCacheMaxConcurrency && (
                <>
                  <span className="text-white/20">·</span>
                  <span>并发 {maxConcDisplay}</span>
                </>
              )}
            </div>
            <InfoTip
              title="KV Cache 静态配置与已用容量估算 (vllm:cache_config_info)"
              formula={`已用 ≈ kv_cache_usage_perc × kv_cache_size_tokens · dtype=${cc.cacheDtype || 'auto'}`}
              description={`KV 总容量 ${cc.kvCacheSizeTokens || '--'} tokens，共 ${cc.numGpuBlocks || '--'} 个 GPU Block（每块 ${cc.blockSize || '--'}）。Prefix Caching=${cc.enablePrefixCaching || '--'}，Offload=${cc.kvOffloadingBackend || '无'}，最大理论满序列并发=${maxConcDisplay}。`}
            />
          </div>
          <div className="mt-1.5 h-[3px] w-full rounded-full bg-white/[0.07] overflow-hidden">
            <div
              className="h-full rounded-full transition-all duration-300"
              style={{
                width: `${Math.min(100, Math.max(2, kvPct))}%`,
                background:
                  kvPct >= 85
                    ? 'linear-gradient(90deg, #FF9F0A, #FF453A)'
                    : kvPct >= 70
                      ? 'linear-gradient(90deg, #FFD60A, #FF9F0A)'
                      : 'linear-gradient(90deg, #30D158, #5AC8FA)',
              }}
            />
          </div>
        </div>
      )}

      {/* 抢占事件脉冲胶囊 */}
      <div
        className={`shrink-0 flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl border transition-all duration-300 ${
          pulseActive
            ? 'bg-[#FF453A]/[0.14] border-[#FF453A]/45 shadow-[inset_0_1px_0_rgba(255,140,130,0.2)]'
            : 'apple-subcard'
        }`}
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className="relative flex items-center justify-center w-8 h-8 shrink-0">
            {pulseActive && (
              <span className="absolute inset-0 rounded-full bg-[#FF453A]/45 animate-preemption-ripple" />
            )}
            <div
              className={`relative z-10 w-8 h-8 rounded-xl border flex items-center justify-center ${
                pulseActive || (isHistory && rangePreemptions > 0)
                  ? 'bg-[#FF453A]/22 border-[#FF453A]/40 text-[#FF6961]'
                  : 'bg-[#30D158]/10 border-[#30D158]/24 text-[#30D158]'
              }`}
            >
              {pulseActive || (isHistory && rangePreemptions > 0) ? (
                <Flame className="w-4 h-4" />
              ) : (
                <ShieldCheck className="w-4 h-4" />
              )}
            </div>
          </div>

          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-medium text-white/80">
                {isHistory ? '区间抢占事件' : '抢占事件'}
              </span>
              <InfoTip
                title="请求抢占事件 (Preemptions)"
                formula="vllm:num_preemptions_total (周期增量 Δ + 累计)"
                description="当 KV Cache 空间耗尽时，vLLM 会被迫中断运行中请求并回收其显存块，稍后重新计算或换出，导致尾部延迟剧增。首次采集仅作基线不误报，容器重启自动重置。"
              />
              {pulseActive && (
                <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 text-[10px] font-semibold rounded-full bg-[#FF453A] text-white tabular-nums shadow-[0_0_10px_rgba(255,69,58,0.65)]">
                  <Zap className="w-2.5 h-2.5" />+{Math.round(pulseDelta)} 次
                </span>
              )}
            </div>
            <div className="text-[11px] text-white/42 truncate tabular-nums mt-0.5">
              {isHistory ? (
                <span>
                  该时段峰值 KV <span className="text-white/75 font-medium">{kvRangePeak.toFixed(1)}%</span>
                </span>
              ) : (
                <>
                  最近发生：<span className="text-white/75">{formatAgo(lastPreemptTs, nowMs)}</span>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="text-right shrink-0">
          <div className="metric-display text-[19px] font-semibold text-[#F5F5F7] leading-tight">
            {isHistory && totalPreempt > 0
              ? `+${Math.round(totalPreempt).toLocaleString('en-US')}`
              : Math.round(totalPreempt).toLocaleString('en-US')}
          </div>
          <div className="text-[10px] text-white/38">{isHistory ? '区间新增' : '累计次数'}</div>
        </div>
      </div>
    </div>
  );
}
