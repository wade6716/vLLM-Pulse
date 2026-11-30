import { useMemo, useState } from 'react';
import type * as echarts from 'echarts';
import type { MetricPoint, NodeSummary, TimeRange } from '../types';
import { formatMs, formatTimeAxis } from '../utils/format';
import { EChartBox } from './EChartBox';
import { InfoTip } from './InfoTip';

interface LatencyChartProps {
  summary: NodeSummary | null;
  points: MetricPoint[];
  range: TimeRange;
}

type LatencyMode = 'ttft_itl' | 'stages' | 'e2e';

export function LatencyChart({ summary, points }: LatencyChartProps) {
  const spanMs = points.length > 1 ? points[points.length - 1].ts - points[0].ts : 0;
  const latest = summary?.latest ?? (points.length > 0 ? points[points.length - 1] : null);
  const [mode, setMode] = useState<LatencyMode>('ttft_itl');
  const [visible, setVisible] = useState({ ttft: true, itl: true, tpot: true });
  const [stageQuantile, setStageQuantile] = useState<'p50' | 'p95'>('p50');

  const hasTpot = useMemo(
    () =>
      (latest?.tpotP50Ms !== null && latest?.tpotP50Ms !== undefined) ||
      points.some((p) => p.tpotP50Ms !== null && p.tpotP50Ms !== undefined),
    [latest?.tpotP50Ms, points],
  );

  const option = useMemo<echarts.EChartsOption>(() => {
    const baseAxis = {
      type: 'time' as const,
      boundaryGap: false,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: {
        color: 'rgba(235, 235, 245, 0.38)',
        fontSize: 10,
        formatter: (val: number) => formatTimeAxis(val, spanMs),
      },
    };
    const baseTooltip = {
      trigger: 'axis' as const,
      backgroundColor: 'rgba(38, 38, 42, 0.92)',
      borderColor: 'rgba(255, 255, 255, 0.14)',
      borderWidth: 1,
      borderRadius: 12,
      padding: [10, 12],
      textStyle: { color: '#F5F5F7', fontSize: 12 },
      axisPointer: {
        type: 'line' as const,
        lineStyle: { color: 'rgba(255, 255, 255, 0.22)' },
      },
      valueFormatter: (v: unknown) => (typeof v === 'number' ? formatMs(v) : '--'),
    };

    if (mode === 'stages') {
      const isP95 = stageQuantile === 'p95';
      const qData = points.map((p) => [p.ts, isP95 ? p.queueP95Ms ?? null : p.queueP50Ms ?? null]);
      const pData = points.map((p) => [p.ts, isP95 ? p.prefillP95Ms ?? null : p.prefillP50Ms ?? null]);
      const dData = points.map((p) => [p.ts, isP95 ? p.decodeP95Ms ?? null : p.decodeP50Ms ?? null]);
      const qTag = isP95 ? 'P95' : 'P50';

      return {
        animation: false,
        grid: { left: 48, right: 18, top: 26, bottom: 20 },
        tooltip: baseTooltip,
        xAxis: baseAxis,
        yAxis: {
          type: 'value',
          name: `${qTag} 耗时`,
          nameGap: 8,
          nameTextStyle: { color: 'rgba(235, 235, 245, 0.45)', fontSize: 10, align: 'left' },
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: {
            color: 'rgba(235, 235, 245, 0.45)',
            fontSize: 10,
            formatter: (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(1)}s` : `${v}ms`),
          },
          splitLine: { lineStyle: { color: 'rgba(255, 255, 255, 0.05)' } },
          min: 0,
        },
        series: [
          {
            name: `排队 Queue ${qTag}`,
            type: 'line',
            data: qData,
            showSymbol: false,
            connectNulls: false,
            smooth: 0.35,
            lineStyle: { width: 2, color: '#FF9F0A' },
          },
          {
            name: `预填充 Prefill ${qTag}`,
            type: 'line',
            data: pData,
            showSymbol: false,
            connectNulls: false,
            smooth: 0.35,
            lineStyle: { width: 2, color: '#0A84FF' },
          },
          {
            name: `解码 Decode ${qTag}`,
            type: 'line',
            data: dData,
            showSymbol: false,
            connectNulls: false,
            smooth: 0.35,
            lineStyle: { width: 2, color: '#30D158' },
          },
        ],
      };
    }

    if (mode === 'e2e') {
      const e50 = points.map((p) => [p.ts, p.e2eP50Ms ?? null]);
      const e95 = points.map((p) => [p.ts, p.e2eP95Ms ?? null]);
      const inf50 = points.map((p) => [p.ts, p.inferenceP50Ms ?? null]);
      return {
        animation: false,
        grid: { left: 48, right: 18, top: 26, bottom: 20 },
        tooltip: baseTooltip,
        xAxis: baseAxis,
        yAxis: {
          type: 'value',
          name: 'E2E',
          nameGap: 8,
          nameTextStyle: { color: 'rgba(100, 210, 255, 0.72)', fontSize: 10, align: 'left' },
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: {
            color: 'rgba(235, 235, 245, 0.45)',
            fontSize: 10,
            formatter: (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(1)}s` : `${v}ms`),
          },
          splitLine: { lineStyle: { color: 'rgba(255, 255, 255, 0.05)' } },
          min: 0,
        },
        series: [
          {
            name: 'E2E 端到端 P50',
            type: 'line',
            data: e50,
            showSymbol: false,
            connectNulls: false,
            smooth: 0.35,
            lineStyle: { width: 2, color: '#64D2FF' },
          },
          {
            name: 'E2E 端到端 P95',
            type: 'line',
            data: e95,
            showSymbol: false,
            connectNulls: false,
            smooth: 0.35,
            lineStyle: { width: 1.8, color: '#FF453A', type: 'dashed' },
          },
          {
            name: 'RUNNING 推理 P50',
            type: 'line',
            data: inf50,
            showSymbol: false,
            connectNulls: false,
            smooth: 0.35,
            lineStyle: { width: 1.5, color: '#30D158', type: 'dotted' },
          },
        ],
      };
    }

    const ttft50 = points.map((p) => [p.ts, p.ttftP50Ms]);
    const ttft95 = points.map((p) => [p.ts, p.ttftP95Ms]);
    const itl50 = points.map((p) => [p.ts, p.itlP50Ms]);
    const itl95 = points.map((p) => [p.ts, p.itlP95Ms]);
    const tpot50 = points.map((p) => [p.ts, p.tpotP50Ms ?? null]);
    const tpot95 = points.map((p) => [p.ts, p.tpotP95Ms ?? null]);

    const showRightAxis = visible.itl || (hasTpot && visible.tpot);
    const seriesList: echarts.SeriesOption[] = [];
    if (visible.ttft) {
      seriesList.push(
        {
          name: 'TTFT 首字 P50',
          type: 'line',
          yAxisIndex: 0,
          data: ttft50,
          showSymbol: false,
          connectNulls: false,
          smooth: 0.35,
          lineStyle: { width: 2, color: '#64D2FF' },
        },
        {
          name: 'TTFT 首字 P95',
          type: 'line',
          yAxisIndex: 0,
          data: ttft95,
          showSymbol: false,
          connectNulls: false,
          smooth: 0.35,
          lineStyle: { width: 1.75, color: '#0A84FF', type: 'dashed' },
        },
      );
    }
    if (visible.itl) {
      seriesList.push(
        {
          name: 'ITL 步间 P50',
          type: 'line',
          yAxisIndex: 1,
          data: itl50,
          showSymbol: false,
          connectNulls: false,
          smooth: 0.35,
          lineStyle: { width: 2, color: '#30D158' },
        },
        {
          name: 'ITL 步间 P95',
          type: 'line',
          yAxisIndex: 1,
          data: itl95,
          showSymbol: false,
          connectNulls: false,
          smooth: 0.35,
          lineStyle: { width: 1.75, color: '#FF9F0A', type: 'dashed' },
        },
      );
    }
    if (hasTpot && visible.tpot) {
      seriesList.push(
        {
          name: 'TPOT 单Token P50',
          type: 'line',
          yAxisIndex: 1,
          data: tpot50,
          showSymbol: false,
          connectNulls: false,
          smooth: 0.35,
          lineStyle: { width: 2, color: '#BF5AF2' },
        },
        {
          name: 'TPOT 单Token P95',
          type: 'line',
          yAxisIndex: 1,
          data: tpot95,
          showSymbol: false,
          connectNulls: false,
          smooth: 0.35,
          lineStyle: { width: 1.5, color: '#DA8FFF', type: 'dotted' },
        },
      );
    }

    return {
      animation: false,
      grid: {
        left: visible.ttft ? 48 : 18,
        right: showRightAxis ? 48 : 18,
        top: 26,
        bottom: 20,
      },
      tooltip: baseTooltip,
      xAxis: baseAxis,
      yAxis: [
        {
          type: 'value',
          show: visible.ttft,
          name: 'TTFT',
          nameGap: 8,
          nameTextStyle: { color: 'rgba(100, 210, 255, 0.72)', fontSize: 10, align: 'left' },
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: { color: 'rgba(235, 235, 245, 0.45)', fontSize: 10 },
          splitLine: { lineStyle: { color: 'rgba(255, 255, 255, 0.05)' } },
          min: 0,
        },
        {
          type: 'value',
          show: showRightAxis,
          name: 'ITL/TPOT',
          nameGap: 8,
          nameTextStyle: { color: 'rgba(48, 209, 88, 0.72)', fontSize: 10, align: 'right' },
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: { color: 'rgba(235, 235, 245, 0.45)', fontSize: 10 },
          splitLine: { show: !visible.ttft, lineStyle: { color: 'rgba(255, 255, 255, 0.05)' } },
          min: 0,
        },
      ],
      series: seriesList,
    };
  }, [points, spanMs, visible, mode, stageQuantile, hasTpot]);

  const httpP95 = summary?.ext?.http?.durationP95Ms;
  const e2eAvg = summary?.ext?.latencyDetail?.e2e?.windowAvgMs;

  return (
    <div className="apple-card flex flex-col p-4 min-h-0">
      {/* 第 1 行：标题 + 视角切换 */}
      <div className="flex items-center justify-between gap-2 mb-1.5 shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-[13px] font-semibold text-[#F5F5F7] tracking-tight shrink-0">
            实时延迟分位数
          </span>
          <InfoTip
            title="全链路延迟分位数与阶段耗时拆解（近30s滑窗）"
            formula="TTFT / ITL / TPOT / Queue / Prefill / Decode / E2E"
            description="支持三视角切换：「首字/字间」可同时对比 step 间延迟 ITL 与用户真实感知的每 Token 耗时 TPOT（开启投机解码时差异显著）；「阶段拆解」定位排队/预填充/解码瓶颈；「端到端」展示完整 E2E 延迟与推理耗时。"
          />
          <span className="text-[11px] text-white/35 shrink-0">近 30s</span>
        </div>

        <div className="apple-segmented flex items-center select-none shrink-0" role="tablist" aria-label="延迟视角">
          {[
            { id: 'ttft_itl' as const, label: '首字/字间' },
            { id: 'stages' as const, label: '阶段拆解' },
            { id: 'e2e' as const, label: '端到端' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={mode === tab.id}
              onClick={() => setMode(tab.id)}
              className={`px-2 py-0.5 rounded-[7px] text-[10px] font-medium transition-all cursor-pointer ${
                mode === tab.id ? 'apple-segmented-active text-[#F5F5F7]' : 'text-white/45 hover:text-white/80'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* 第 2 行：紧凑型指标开关/数值胶囊栏（自动换行防裁切） */}
      <div className="flex flex-wrap items-center gap-1.5 mb-1 shrink-0 text-[11px] tabular-nums">
        {mode === 'ttft_itl' && (
          <>
            <button
              type="button"
              aria-pressed={visible.ttft}
              onClick={() => setVisible((v) => ({ ...v, ttft: !v.ttft }))}
              className={`flex items-center gap-1 px-2 py-0.5 rounded-full border transition-all cursor-pointer select-none ${
                visible.ttft
                  ? 'bg-white/[0.06] border-white/[0.1] text-white/85 hover:bg-white/[0.11]'
                  : 'bg-transparent border-white/[0.04] text-white/30 opacity-45 hover:opacity-75'
              }`}
            >
              <span className="w-1.5 h-1.5 rounded-full bg-[#64D2FF]" />
              <span className="text-white/55">TTFT</span>
              <span className="font-medium">
                {formatMs(latest?.ttftP50Ms)} / {formatMs(latest?.ttftP95Ms)}
              </span>
            </button>

            <button
              type="button"
              aria-pressed={visible.itl}
              onClick={() => setVisible((v) => ({ ...v, itl: !v.itl }))}
              className={`flex items-center gap-1 px-2 py-0.5 rounded-full border transition-all cursor-pointer select-none ${
                visible.itl
                  ? 'bg-white/[0.06] border-white/[0.1] text-white/85 hover:bg-white/[0.11]'
                  : 'bg-transparent border-white/[0.04] text-white/30 opacity-45 hover:opacity-75'
              }`}
            >
              <span className="w-1.5 h-1.5 rounded-full bg-[#30D158]" />
              <span className="text-white/55">ITL</span>
              <span className="font-medium">
                {formatMs(latest?.itlP50Ms)} / {formatMs(latest?.itlP95Ms)}
              </span>
            </button>

            {hasTpot && (
              <button
                type="button"
                aria-pressed={visible.tpot}
                onClick={() => setVisible((v) => ({ ...v, tpot: !v.tpot }))}
                className={`flex items-center gap-1 px-2 py-0.5 rounded-full border transition-all cursor-pointer select-none ${
                  visible.tpot
                    ? 'bg-white/[0.06] border-white/[0.1] text-white/85 hover:bg-white/[0.11]'
                    : 'bg-transparent border-white/[0.04] text-white/30 opacity-45 hover:opacity-75'
                }`}
              >
                <span className="w-1.5 h-1.5 rounded-full bg-[#BF5AF2]" />
                <span className="text-white/55">TPOT</span>
                <span className="font-medium">
                  {formatMs(latest?.tpotP50Ms)} / {formatMs(latest?.tpotP95Ms)}
                </span>
              </button>
            )}
          </>
        )}

        {mode === 'stages' && (
          <div className="flex items-center gap-2 text-white/75">
            <span className="text-[#FF9F0A]">
              排队 Q {formatMs(stageQuantile === 'p95' ? latest?.queueP95Ms : latest?.queueP50Ms)}
            </span>
            <span className="text-white/20">·</span>
            <span className="text-[#0A84FF]">
              预填充 P {formatMs(stageQuantile === 'p95' ? latest?.prefillP95Ms : latest?.prefillP50Ms)}
            </span>
            <span className="text-white/20">·</span>
            <span className="text-[#30D158]">
              解码 D {formatMs(stageQuantile === 'p95' ? latest?.decodeP95Ms : latest?.decodeP50Ms)}
            </span>
            <button
              type="button"
              onClick={() => setStageQuantile((q) => (q === 'p50' ? 'p95' : 'p50'))}
              className="px-2 py-0.5 rounded-full bg-white/[0.07] hover:bg-white/[0.12] border border-white/[0.1] text-[10px] font-semibold text-white/85 cursor-pointer select-none"
            >
              {stageQuantile.toUpperCase()}
            </button>
          </div>
        )}

        {mode === 'e2e' && (
          <div className="flex items-center gap-2 text-white/75">
            <span>
              E2E P50 <strong className="text-[#64D2FF]">{formatMs(latest?.e2eP50Ms)}</strong>
            </span>
            <span className="text-white/20">·</span>
            <span>
              P95 <strong className="text-[#FF6961]">{formatMs(latest?.e2eP95Ms)}</strong>
            </span>
            {e2eAvg !== undefined && e2eAvg !== null && (
              <>
                <span className="text-white/20">·</span>
                <span className="text-white/55">均值 {formatMs(e2eAvg)}</span>
              </>
            )}
            {httpP95 !== undefined && httpP95 !== null && (
              <>
                <span className="text-white/20">·</span>
                <span className="text-white/45">HTTP P95 {formatMs(httpP95)}</span>
              </>
            )}
          </div>
        )}
      </div>

      <div className="flex-1 min-h-0 w-full">
        <EChartBox option={option} />
      </div>
    </div>
  );
}
