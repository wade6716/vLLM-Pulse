import { useEffect, useMemo, useRef, useState } from 'react';
import { Flame, ShieldCheck, Zap } from 'lucide-react';
import type * as echarts from 'echarts';
import type { MetricPoint, NodeSummary, TimeRange } from '../types';
import { summarizeValues } from '../utils/chartSeries';
import { formatAgo, formatCompact, kvStatusLabel, kvThresholdColor, kvThresholdTextClass } from '../utils/format';
import { EChartBox } from './EChartBox';
import { InfoTip } from './InfoTip';

interface KvPreemptionPanelProps {
  summary: NodeSummary | null;
  points: MetricPoint[];
  range: TimeRange;
  nowMs: number;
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
        {
          id: 'kv-cache-gauge',
          type: 'gauge',
          startAngle: 215,
          endAngle: -35,
          min: 0,
          max: 100,
          radius: '92%',
          center: ['50%', '54%'],
          pointer: { show: false },
          anchor: { show: false },
          axisTick: { show: false },
          splitLine: { show: false },
          axisLabel: { show: false },
          axisLine: {
            roundCap: true,
            lineStyle: {
              width: 16,
              color: [[1, 'rgba(255, 255, 255, 0.08)']],
            },
          },
          progress: {
            show: true,
            width: 16,
            roundCap: true,
            itemStyle: {
              color,
              shadowBlur: 18,
              shadowColor: `${color}66`,
            },
          },
          title: {
            show: true,
            offsetCenter: [0, '26%'],
            fontSize: 12,
            fontWeight: 500,
            color: kvPct >= 70 ? color : 'rgba(235, 235, 245, 0.55)',
          },
          detail: {
            valueAnimation: true,
            offsetCenter: [0, '-4%'],
            fontSize: 38,
            fontWeight: 600,
            fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Display", "PingFang SC", sans-serif',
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

  return (
    <div className={`apple-card flex flex-col justify-between p-4 transition-all duration-300 min-h-0 ${cardTone}`}>
      {/* 标题栏 */}
      <div className="flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-[13px] font-semibold text-[#F5F5F7] tracking-tight shrink-0">
            KV Cache 显存压力
          </span>
          <InfoTip
            title="KV Cache 显存块占用率"
            formula="vllm:kv_cache_usage_perc / gpu_cache_usage_perc"
            description="vLLM 显存中 KV Cache 块的使用比例。70%～85% 进入琥珀预警区，≥ 85% 进入红色高危区，极易触发容量排队与请求抢占重算。历史回放模式下自动展示所选区间均值与峰值。"
          />
          {isHistory && (
            <span className="px-1.5 py-0.5 rounded-full bg-[#0A84FF]/20 text-[#64D2FF] text-[10px] font-medium shrink-0">
              历史均值
            </span>
          )}
          {(isHistory || summary?.id === 'all') && maxKvPct > kvPct + 1 && (
            <span className={`text-[11px] tabular-nums px-2 py-0.5 rounded-full bg-white/[0.06] shrink-0 ${kvThresholdTextClass(maxKvPct)}`}>
              峰值 {maxKvPct.toFixed(1)}%
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 text-[11px] text-white/40 shrink-0 tabular-nums">
          <span className="flex items-center gap-1">
            <span className="w-1.5 h-1.5 rounded-full bg-[#FF9F0A]" />70% 预警
          </span>
          <span className="flex items-center gap-1">
            <span className="w-1.5 h-1.5 rounded-full bg-[#FF453A]" />85% 告警
          </span>
        </div>
      </div>

      {/* Apple Watch 活动圆环仪表 */}
      <div className="flex-1 min-h-0 w-full">
        <EChartBox option={ringOption} />
      </div>

      {/* KV Cache 容量配置信息条（含已用 / 总计 KV Tokens 估算） */}
      {cc && (
        <div className="shrink-0 mb-2 flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl bg-white/[0.03] border border-white/[0.05] text-[11px] text-white/60 tabular-nums">
          <div className="flex items-center gap-1.5 min-w-0 truncate">
            <span>
              {!Number.isNaN(usedKvTokens) && !Number.isNaN(kvTokensNum)
                ? `已用 ≈${formatCompact(usedKvTokens)} / ${formatCompact(kvTokensNum)} tok`
                : `容量 ${!Number.isNaN(kvTokensNum) ? `${formatCompact(kvTokensNum)} tok` : '--'}`}
            </span>
            {cc.numGpuBlocks && cc.blockSize && (
              <>
                <span className="text-white/20">·</span>
                <span>{cc.numGpuBlocks}×{cc.blockSize} blk</span>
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
                <span>最大并发 {maxConcDisplay}</span>
              </>
            )}
          </div>
          <InfoTip
            title="KV Cache 静态配置与已用容量估算 (vllm:cache_config_info)"
            formula={`已用 ≈ kv_cache_usage_perc × kv_cache_size_tokens · dtype=${cc.cacheDtype || 'auto'}`}
            description={`KV 总容量 ${cc.kvCacheSizeTokens || '--'} tokens，共 ${cc.numGpuBlocks || '--'} 个 GPU Block（每块 ${cc.blockSize || '--'}）。Prefix Caching=${cc.enablePrefixCaching || '--'}，Offload=${cc.kvOffloadingBackend || '无'}，最大理论满序列并发=${maxConcDisplay}。`}
          />
        </div>
      )}

      {/* 抢占事件脉冲胶囊 */}
      <div
        className={`shrink-0 flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl border transition-all duration-300 ${
          pulseActive
            ? 'bg-[#FF453A]/[0.14] border-[#FF453A]/45'
            : 'apple-subcard'
        }`}
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className="relative flex items-center justify-center w-8 h-8 shrink-0">
            {pulseActive && (
              <span className="absolute inset-0 rounded-full bg-[#FF453A]/45 animate-preemption-ripple" />
            )}
            <div
              className={`relative z-10 w-8 h-8 rounded-full flex items-center justify-center ${
                pulseActive || (isHistory && rangePreemptions > 0)
                  ? 'bg-[#FF453A]/25 text-[#FF6961]'
                  : 'bg-white/[0.06] text-[#30D158]'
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
              <span className="text-xs font-medium text-white/75">
                {isHistory ? '区间抢占事件' : '抢占事件'}
              </span>
              <InfoTip
                title="请求抢占事件 (Preemptions)"
                formula="vllm:num_preemptions_total (周期增量 Δ + 累计)"
                description="当 KV Cache 空间耗尽时，vLLM 会被迫中断运行中请求并回收其显存块，稍后重新计算或换出，导致尾部延迟剧增。首次采集仅作基线不误报，容器重启自动重置。"
              />
              {pulseActive && (
                <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 text-[10px] font-semibold rounded-full bg-[#FF453A] text-white tabular-nums">
                  <Zap className="w-2.5 h-2.5" />+{Math.round(pulseDelta)} 次
                </span>
              )}
            </div>
            <div className="text-[11px] text-white/45 truncate tabular-nums">
              {isHistory ? (
                <span>
                  该时段峰值 KV <span className="text-white/75">{kvRangePeak.toFixed(1)}%</span>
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
          <div className="text-lg font-semibold text-[#F5F5F7] tabular-nums leading-tight">
            {isHistory && totalPreempt > 0 ? `+${Math.round(totalPreempt).toLocaleString('en-US')}` : Math.round(totalPreempt).toLocaleString('en-US')}
          </div>
          <div className="text-[10px] text-white/40">{isHistory ? '区间新增' : '累计次数'}</div>
        </div>
      </div>
    </div>
  );
}
