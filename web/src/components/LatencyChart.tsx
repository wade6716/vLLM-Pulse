import { useMemo, useState } from 'react';
import type * as echarts from 'echarts';
import type { MetricPoint, NodeSummary, TimeRange } from '../types';
import { findNearestPoint, smoothNullableSeries, summarizeValues } from '../utils/chartSeries';
import { CHART_FONT_FAMILY, formatMs, formatTimeAxis, formatTimeClock } from '../utils/format';
import { EChartBox } from './EChartBox';
import { InfoTip } from './InfoTip';

interface LatencyChartProps {
  summary: NodeSummary | null;
  points: MetricPoint[];
  range: TimeRange;
}

type LatencyMode = 'ttft_itl' | 'stages' | 'e2e';

function tooltipRow(color: string, label: string, valueText: string): string {
  return `<div style="display:flex;justify-content:space-between;align-items:center;gap:16px;margin:2.5px 0">
    <span style="color:rgba(245,245,247,0.82)"><span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:${color};margin-right:7px"></span>${label}</span>
    <span style="font-variant-numeric:tabular-nums;font-weight:600;color:#F5F5F7">${valueText}</span>
  </div>`;
}

function tooltipPairRow(
  color: string,
  label: string,
  p50Text: string,
  p95Text: string,
): string {
  return `<div style="display:flex;justify-content:space-between;align-items:center;gap:16px;margin:3px 0">
    <span style="color:rgba(245,245,247,0.84)"><span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:${color};box-shadow:0 0 6px ${color};margin-right:7px"></span>${label}</span>
    <span style="font-variant-numeric:tabular-nums;font-size:11.5px">
      <span style="color:rgba(235,235,245,0.45);font-size:10px;margin-right:3px">P50</span><strong style="color:#F5F5F7">${p50Text}</strong>
      <span style="color:rgba(255,255,255,0.2);margin:0 5px">/</span>
      <span style="color:rgba(235,235,245,0.45);font-size:10px;margin-right:3px">P95</span><strong style="color:#FF9F0A">${p95Text}</strong>
    </span>
  </div>`;
}

export function LatencyChart({ summary, points, range }: LatencyChartProps) {
  const isHistory = range === 'custom';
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

  // History-mode summary averages for top pill synchronization
  const rangeLatencyStats = useMemo(() => {
    if (!isHistory) return null;
    return {
      ttftP50: summarizeValues(points.map((p) => p.ttftP50Ms)).avg,
      ttftP95: summarizeValues(points.map((p) => p.ttftP95Ms)).avg,
      itlP50: summarizeValues(points.map((p) => p.itlP50Ms)).avg,
      itlP95: summarizeValues(points.map((p) => p.itlP95Ms)).avg,
      tpotP50: summarizeValues(points.map((p) => p.tpotP50Ms)).avg,
      tpotP95: summarizeValues(points.map((p) => p.tpotP95Ms)).avg,
      queueP50: summarizeValues(points.map((p) => p.queueP50Ms)).avg,
      queueP95: summarizeValues(points.map((p) => p.queueP95Ms)).avg,
      prefillP50: summarizeValues(points.map((p) => p.prefillP50Ms)).avg,
      prefillP95: summarizeValues(points.map((p) => p.prefillP95Ms)).avg,
      decodeP50: summarizeValues(points.map((p) => p.decodeP50Ms)).avg,
      decodeP95: summarizeValues(points.map((p) => p.decodeP95Ms)).avg,
      e2eP50: summarizeValues(points.map((p) => p.e2eP50Ms)).avg,
      e2eP95: summarizeValues(points.map((p) => p.e2eP95Ms)).avg,
      httpP95: summarizeValues(points.map((p) => p.diag?.httpDurationP95Ms)).avg,
    };
  }, [isHistory, points]);

  const smoothed = useMemo(() => {
    if (mode === 'stages') {
      const isP95 = stageQuantile === 'p95';
      return {
        q: smoothNullableSeries(points, (p) => (isP95 ? p.queueP95Ms : p.queueP50Ms), { min: 0 }),
        p: smoothNullableSeries(points, (p) => (isP95 ? p.prefillP95Ms : p.prefillP50Ms), {
          min: 0,
        }),
        d: smoothNullableSeries(points, (p) => (isP95 ? p.decodeP95Ms : p.decodeP50Ms), { min: 0 }),
      };
    }
    if (mode === 'e2e') {
      return {
        e50: smoothNullableSeries(points, (p) => p.e2eP50Ms, { min: 0 }),
        e95: smoothNullableSeries(points, (p) => p.e2eP95Ms, { min: 0 }),
        inf50: smoothNullableSeries(points, (p) => p.inferenceP50Ms, { min: 0 }),
      };
    }
    return {
      ttft50: smoothNullableSeries(points, (p) => p.ttftP50Ms, { min: 0 }),
      ttft95: smoothNullableSeries(points, (p) => p.ttftP95Ms, { min: 0 }),
      itl50: smoothNullableSeries(points, (p) => p.itlP50Ms, { min: 0 }),
      itl95: smoothNullableSeries(points, (p) => p.itlP95Ms, { min: 0 }),
      tpot50: smoothNullableSeries(points, (p) => p.tpotP50Ms, { min: 0 }),
      tpot95: smoothNullableSeries(points, (p) => p.tpotP95Ms, { min: 0 }),
    };
  }, [points, mode, stageQuantile]);

  const option = useMemo<echarts.EChartsOption>(() => {
    const baseAxis = {
      type: 'time' as const,
      boundaryGap: [0, 0] as [number, number],
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: {
        color: 'rgba(235, 235, 245, 0.38)',
        fontSize: 10,
        fontFamily: CHART_FONT_FAMILY,
        formatter: (val: number) => formatTimeAxis(val, spanMs),
      },
    };

    const tooltipFormatter = (params: unknown) => {
      const list = Array.isArray(params) ? params : [];
      if (list.length === 0) return '';
      const first = list[0] as { axisValue?: number; value?: [number, number | null] };
      const ts =
        typeof first?.axisValue === 'number' ? first.axisValue : (first?.value?.[0] ?? 0);
      const pt = findNearestPoint(points, ts);
      const displayTs = pt ? pt.ts : ts;
      const timeStr = formatTimeClock(displayTs, true);
      let html = `<div style="font-weight:600;margin-bottom:6px;padding-bottom:5px;border-bottom:1px solid rgba(255,255,255,0.08);color:rgba(235,235,245,0.72);font-size:11px;font-variant-numeric:tabular-nums">${timeStr}</div>`;

      if (!pt) return html;

      if (mode === 'stages') {
        const isP95 = stageQuantile === 'p95';
        const qTag = isP95 ? 'P95' : 'P50';
        html += tooltipRow(
          '#FF9F0A',
          `排队 Queue ${qTag}`,
          formatMs(isP95 ? pt.queueP95Ms : pt.queueP50Ms),
        );
        html += tooltipRow(
          '#0A84FF',
          `预填充 Prefill ${qTag}`,
          formatMs(isP95 ? pt.prefillP95Ms : pt.prefillP50Ms),
        );
        html += tooltipRow(
          '#30D158',
          `解码 Decode ${qTag}`,
          formatMs(isP95 ? pt.decodeP95Ms : pt.decodeP50Ms),
        );
        return html;
      }

      if (mode === 'e2e') {
        html += tooltipPairRow('#64D2FF', 'E2E 端到端', formatMs(pt.e2eP50Ms), formatMs(pt.e2eP95Ms));
        html += tooltipRow('#30D158', 'RUNNING 推理 P50', formatMs(pt.inferenceP50Ms));
        return html;
      }

      if (visible.ttft) {
        html += tooltipPairRow(
          '#64D2FF',
          'TTFT 首字',
          formatMs(pt.ttftP50Ms),
          formatMs(pt.ttftP95Ms),
        );
      }
      if (visible.itl) {
        html += tooltipPairRow(
          '#30D158',
          'ITL 步间',
          formatMs(pt.itlP50Ms),
          formatMs(pt.itlP95Ms),
        );
      }
      if (hasTpot && visible.tpot) {
        html += tooltipPairRow(
          '#BF5AF2',
          'TPOT 单Token',
          formatMs(pt.tpotP50Ms),
          formatMs(pt.tpotP95Ms),
        );
      }
      return html;
    };

    const baseTooltip = {
      trigger: 'axis' as const,
      backgroundColor: 'rgba(19, 21, 27, 0.96)',
      borderColor: 'rgba(255, 255, 255, 0.14)',
      borderWidth: 1,
      borderRadius: 12,
      padding: [10, 12],
      textStyle: { color: '#F5F5F7', fontSize: 12, fontFamily: CHART_FONT_FAMILY },
      axisPointer: {
        type: 'line' as const,
        lineStyle: { color: 'rgba(255, 255, 255, 0.24)', type: 'dashed' as const },
      },
      formatter: tooltipFormatter,
    };

    if (mode === 'stages') {
      const isP95 = stageQuantile === 'p95';
      const qTag = isP95 ? 'P95' : 'P50';

      return {
        animation: false,
        grid: { left: 48, right: 16, top: 24, bottom: 20 },
        tooltip: baseTooltip,
        xAxis: baseAxis,
        yAxis: {
          type: 'value',
          name: `${qTag} 耗时`,
          nameGap: 8,
          nameTextStyle: {
            color: 'rgba(235, 235, 245, 0.42)',
            fontSize: 10,
            fontFamily: CHART_FONT_FAMILY,
            align: 'left',
          },
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: {
            color: 'rgba(235, 235, 245, 0.42)',
            fontSize: 10,
            fontFamily: CHART_FONT_FAMILY,
            formatter: (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(1)}s` : `${v}ms`),
          },
          splitLine: { lineStyle: { color: 'rgba(255, 255, 255, 0.05)', type: 'dashed' } },
          min: 0,
        },
        series: [
          {
            name: `排队 Queue ${qTag}`,
            type: 'line',
            data: smoothed.q,
            showSymbol: false,
            connectNulls: false,
            smooth: 0.3,
            smoothMonotone: 'x',
            lineStyle: { width: 2, color: '#FF9F0A', cap: 'round', join: 'round' },
            areaStyle: {
              color: {
                type: 'linear',
                x: 0,
                y: 0,
                x2: 0,
                y2: 1,
                colorStops: [
                  { offset: 0, color: 'rgba(255, 159, 10, 0.12)' },
                  { offset: 1, color: 'rgba(255, 159, 10, 0)' },
                ],
              },
            },
          },
          {
            name: `预填充 Prefill ${qTag}`,
            type: 'line',
            data: smoothed.p,
            showSymbol: false,
            connectNulls: false,
            smooth: 0.3,
            smoothMonotone: 'x',
            lineStyle: { width: 2, color: '#0A84FF', cap: 'round', join: 'round' },
          },
          {
            name: `解码 Decode ${qTag}`,
            type: 'line',
            data: smoothed.d,
            showSymbol: false,
            connectNulls: false,
            smooth: 0.3,
            smoothMonotone: 'x',
            lineStyle: { width: 2, color: '#30D158', cap: 'round', join: 'round' },
          },
        ],
      };
    }

    if (mode === 'e2e') {
      return {
        animation: false,
        grid: { left: 48, right: 16, top: 24, bottom: 20 },
        tooltip: baseTooltip,
        xAxis: baseAxis,
        yAxis: {
          type: 'value',
          name: 'E2E',
          nameGap: 8,
          nameTextStyle: {
            color: 'rgba(100, 210, 255, 0.72)',
            fontSize: 10,
            fontFamily: CHART_FONT_FAMILY,
            align: 'left',
          },
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: {
            color: 'rgba(235, 235, 245, 0.42)',
            fontSize: 10,
            fontFamily: CHART_FONT_FAMILY,
            formatter: (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(1)}s` : `${v}ms`),
          },
          splitLine: { lineStyle: { color: 'rgba(255, 255, 255, 0.05)', type: 'dashed' } },
          min: 0,
        },
        series: [
          {
            name: 'E2E 端到端 P50',
            type: 'line',
            data: smoothed.e50,
            showSymbol: false,
            connectNulls: false,
            smooth: 0.3,
            smoothMonotone: 'x',
            lineStyle: {
              width: 2.1,
              color: '#64D2FF',
              cap: 'round',
              join: 'round',
              shadowBlur: 8,
              shadowColor: 'rgba(100, 210, 255, 0.35)',
            },
            areaStyle: {
              color: {
                type: 'linear',
                x: 0,
                y: 0,
                x2: 0,
                y2: 1,
                colorStops: [
                  { offset: 0, color: 'rgba(100, 210, 255, 0.14)' },
                  { offset: 1, color: 'rgba(100, 210, 255, 0)' },
                ],
              },
            },
          },
          {
            name: 'E2E 端到端 P95',
            type: 'line',
            data: smoothed.e95,
            showSymbol: false,
            connectNulls: false,
            smooth: 0.3,
            smoothMonotone: 'x',
            lineStyle: { width: 1.7, color: '#FF453A', type: 'dashed', cap: 'round', join: 'round' },
          },
          {
            name: 'RUNNING 推理 P50',
            type: 'line',
            data: smoothed.inf50,
            showSymbol: false,
            connectNulls: false,
            smooth: 0.3,
            smoothMonotone: 'x',
            lineStyle: { width: 1.5, color: '#30D158', type: 'dotted', cap: 'round', join: 'round' },
          },
        ],
      };
    }

    const showRightAxis = visible.itl || (hasTpot && visible.tpot);
    const seriesList: echarts.SeriesOption[] = [];
    if (visible.ttft) {
      seriesList.push(
        {
          name: 'TTFT 首字 P50',
          type: 'line',
          yAxisIndex: 0,
          data: smoothed.ttft50,
          showSymbol: false,
          connectNulls: false,
          smooth: 0.3,
          smoothMonotone: 'x',
          lineStyle: {
            width: 2.1,
            color: '#64D2FF',
            cap: 'round',
            join: 'round',
            shadowBlur: 8,
            shadowColor: 'rgba(100, 210, 255, 0.34)',
          },
          areaStyle: {
            color: {
              type: 'linear',
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: 'rgba(100, 210, 255, 0.13)' },
                { offset: 1, color: 'rgba(100, 210, 255, 0)' },
              ],
            },
          },
        },
        {
          name: 'TTFT 首字 P95',
          type: 'line',
          yAxisIndex: 0,
          data: smoothed.ttft95,
          showSymbol: false,
          connectNulls: false,
          smooth: 0.3,
          smoothMonotone: 'x',
          lineStyle: { width: 1.65, color: '#0A84FF', type: 'dashed', cap: 'round', join: 'round' },
        },
      );
    }
    if (visible.itl) {
      seriesList.push(
        {
          name: 'ITL 步间 P50',
          type: 'line',
          yAxisIndex: 1,
          data: smoothed.itl50,
          showSymbol: false,
          connectNulls: false,
          smooth: 0.3,
          smoothMonotone: 'x',
          lineStyle: {
            width: 2.1,
            color: '#30D158',
            cap: 'round',
            join: 'round',
            shadowBlur: 8,
            shadowColor: 'rgba(48, 209, 88, 0.32)',
          },
          areaStyle: {
            color: {
              type: 'linear',
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: 'rgba(48, 209, 88, 0.12)' },
                { offset: 1, color: 'rgba(48, 209, 88, 0)' },
              ],
            },
          },
        },
        {
          name: 'ITL 步间 P95',
          type: 'line',
          yAxisIndex: 1,
          data: smoothed.itl95,
          showSymbol: false,
          connectNulls: false,
          smooth: 0.3,
          smoothMonotone: 'x',
          lineStyle: { width: 1.65, color: '#FF9F0A', type: 'dashed', cap: 'round', join: 'round' },
        },
      );
    }
    if (hasTpot && visible.tpot) {
      seriesList.push(
        {
          name: 'TPOT 单Token P50',
          type: 'line',
          yAxisIndex: 1,
          data: smoothed.tpot50,
          showSymbol: false,
          connectNulls: false,
          smooth: 0.3,
          smoothMonotone: 'x',
          lineStyle: { width: 2, color: '#BF5AF2', cap: 'round', join: 'round' },
        },
        {
          name: 'TPOT 单Token P95',
          type: 'line',
          yAxisIndex: 1,
          data: smoothed.tpot95,
          showSymbol: false,
          connectNulls: false,
          smooth: 0.3,
          smoothMonotone: 'x',
          lineStyle: { width: 1.4, color: '#DA8FFF', type: 'dotted', cap: 'round', join: 'round' },
        },
      );
    }

    return {
      animation: false,
      grid: {
        left: visible.ttft ? 48 : 16,
        right: showRightAxis ? 48 : 16,
        top: 24,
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
          nameTextStyle: {
            color: 'rgba(100, 210, 255, 0.72)',
            fontSize: 10,
            fontFamily: CHART_FONT_FAMILY,
            align: 'left',
          },
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: {
            color: 'rgba(235, 235, 245, 0.42)',
            fontSize: 10,
            fontFamily: CHART_FONT_FAMILY,
          },
          splitLine: { lineStyle: { color: 'rgba(255, 255, 255, 0.05)', type: 'dashed' } },
          min: 0,
        },
        {
          type: 'value',
          show: showRightAxis,
          name: 'ITL/TPOT',
          nameGap: 8,
          nameTextStyle: {
            color: 'rgba(48, 209, 88, 0.72)',
            fontSize: 10,
            fontFamily: CHART_FONT_FAMILY,
            align: 'right',
          },
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: {
            color: 'rgba(235, 235, 245, 0.42)',
            fontSize: 10,
            fontFamily: CHART_FONT_FAMILY,
          },
          splitLine: {
            show: !visible.ttft,
            lineStyle: { color: 'rgba(255, 255, 255, 0.05)', type: 'dashed' },
          },
          min: 0,
        },
      ],
      series: seriesList,
    };
  }, [points, smoothed, spanMs, visible, mode, stageQuantile, hasTpot]);

  const ttft50Display = isHistory ? rangeLatencyStats?.ttftP50 : latest?.ttftP50Ms;
  const ttft95Display = isHistory ? rangeLatencyStats?.ttftP95 : latest?.ttftP95Ms;
  const itl50Display = isHistory ? rangeLatencyStats?.itlP50 : latest?.itlP50Ms;
  const itl95Display = isHistory ? rangeLatencyStats?.itlP95 : latest?.itlP95Ms;
  const tpot50Display = isHistory ? rangeLatencyStats?.tpotP50 : latest?.tpotP50Ms;
  const tpot95Display = isHistory ? rangeLatencyStats?.tpotP95 : latest?.tpotP95Ms;
  const queueDisplay = isHistory
    ? stageQuantile === 'p95'
      ? rangeLatencyStats?.queueP95
      : rangeLatencyStats?.queueP50
    : stageQuantile === 'p95'
      ? latest?.queueP95Ms
      : latest?.queueP50Ms;
  const prefillDisplay = isHistory
    ? stageQuantile === 'p95'
      ? rangeLatencyStats?.prefillP95
      : rangeLatencyStats?.prefillP50
    : stageQuantile === 'p95'
      ? latest?.prefillP95Ms
      : latest?.prefillP50Ms;
  const decodeDisplay = isHistory
    ? stageQuantile === 'p95'
      ? rangeLatencyStats?.decodeP95
      : rangeLatencyStats?.decodeP50
    : stageQuantile === 'p95'
      ? latest?.decodeP95Ms
      : latest?.decodeP50Ms;
  const e2e50Display = isHistory ? rangeLatencyStats?.e2eP50 : latest?.e2eP50Ms;
  const e2e95Display = isHistory ? rangeLatencyStats?.e2eP95 : latest?.e2eP95Ms;
  const httpP95 = isHistory ? rangeLatencyStats?.httpP95 : summary?.ext?.http?.durationP95Ms;
  const e2eAvg = isHistory ? null : summary?.ext?.latencyDetail?.e2e?.windowAvgMs;

  return (
    <div className="group apple-card flex flex-col p-4 min-h-0">
      {/* 第 1 行：与右侧 DiagnosticPanel 像素级水平对齐的标题 + 视角分段器 */}
      <div className="flex items-center justify-between gap-2 mb-1.5 shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="w-1.5 h-1.5 rounded-full bg-[#64D2FF] shadow-[0_0_8px_rgba(100,210,255,0.75)] shrink-0" />
          <span className="text-[13px] font-semibold text-[#F5F5F7] tracking-[-0.015em] shrink-0">
            实时延迟分位数
          </span>
          <InfoTip
            title="全链路延迟分位数与阶段耗时拆解"
            formula="TTFT / ITL / TPOT / Queue / Prefill / Decode / E2E"
            description="曲线采用自适应高斯平滑与单调三次样条渲染（短时无样本自动连续桥接，长时离线/真空闲保持断开，悬停 Tooltip 始终展示未平滑原始精确延迟）。支持「首字/字间」「阶段」「端到端」三视角切换。"
          />
          {isHistory ? (
            <span className="px-1.5 py-0.5 rounded-md bg-[#0A84FF]/18 text-[#64D2FF] text-[9.5px] font-medium leading-none shrink-0">
              历史均值
            </span>
          ) : (
            <span className="px-1.5 py-0.5 rounded-md bg-white/[0.055] text-white/48 text-[9.5px] font-medium leading-none shrink-0">
              近 30s
            </span>
          )}
        </div>

        <div
          className="apple-segmented flex items-center select-none shrink-0"
          role="tablist"
          aria-label="延迟视角"
        >
          {[
            { id: 'ttft_itl' as const, label: '首字/字间' },
            { id: 'stages' as const, label: '阶段' },
            { id: 'e2e' as const, label: '端到端' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={mode === tab.id}
              onClick={() => setMode(tab.id)}
              className={`px-2 py-0.5 rounded-[7px] text-[10px] font-medium transition-all cursor-pointer ${
                mode === tab.id
                  ? 'apple-segmented-active text-[#F5F5F7]'
                  : 'text-white/45 hover:text-white/85'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* 第 2 行：紧凑实时指标开关条 */}
      <div className="flex flex-wrap items-center gap-1.5 mb-0.5 shrink-0 text-[10.5px] tabular-nums">
        {mode === 'ttft_itl' && (
          <>
            <button
              type="button"
              aria-pressed={visible.ttft}
              onClick={() => setVisible((v) => ({ ...v, ttft: !v.ttft }))}
              className={`flex items-center gap-1 px-2 py-0.5 rounded-lg border transition-all cursor-pointer select-none ${
                visible.ttft
                  ? 'bg-[#64D2FF]/10 border-[#64D2FF]/26 text-white/90 hover:bg-[#64D2FF]/16'
                  : 'bg-transparent border-white/[0.05] text-white/30 opacity-50 hover:opacity-80'
              }`}
            >
              <span className="w-1.5 h-1.5 rounded-full bg-[#64D2FF]" />
              <span className="text-white/55">TTFT</span>
              <span className="font-semibold">
                {formatMs(ttft50Display)} / {formatMs(ttft95Display)}
              </span>
            </button>

            <button
              type="button"
              aria-pressed={visible.itl}
              onClick={() => setVisible((v) => ({ ...v, itl: !v.itl }))}
              className={`flex items-center gap-1 px-2 py-0.5 rounded-lg border transition-all cursor-pointer select-none ${
                visible.itl
                  ? 'bg-[#30D158]/10 border-[#30D158]/26 text-white/90 hover:bg-[#30D158]/16'
                  : 'bg-transparent border-white/[0.05] text-white/30 opacity-50 hover:opacity-80'
              }`}
            >
              <span className="w-1.5 h-1.5 rounded-full bg-[#30D158]" />
              <span className="text-white/55">ITL</span>
              <span className="font-semibold">
                {formatMs(itl50Display)} / {formatMs(itl95Display)}
              </span>
            </button>

            {hasTpot && (
              <button
                type="button"
                aria-pressed={visible.tpot}
                onClick={() => setVisible((v) => ({ ...v, tpot: !v.tpot }))}
                className={`flex items-center gap-1 px-2 py-0.5 rounded-lg border transition-all cursor-pointer select-none ${
                  visible.tpot
                    ? 'bg-[#BF5AF2]/10 border-[#BF5AF2]/28 text-white/90 hover:bg-[#BF5AF2]/16'
                    : 'bg-transparent border-white/[0.05] text-white/30 opacity-50 hover:opacity-80'
                }`}
              >
                <span className="w-1.5 h-1.5 rounded-full bg-[#BF5AF2]" />
                <span className="text-white/55">TPOT</span>
                <span className="font-semibold">
                  {formatMs(tpot50Display)} / {formatMs(tpot95Display)}
                </span>
              </button>
            )}
          </>
        )}

        {mode === 'stages' && (
          <div className="flex items-center gap-1.5 text-white/75">
            <span className="text-[#FF9F0A]">排队 Q {formatMs(queueDisplay)}</span>
            <span className="text-white/20">·</span>
            <span className="text-[#0A84FF]">预填充 P {formatMs(prefillDisplay)}</span>
            <span className="text-white/20">·</span>
            <span className="text-[#30D158]">解码 D {formatMs(decodeDisplay)}</span>
            <button
              type="button"
              onClick={() => setStageQuantile((q) => (q === 'p50' ? 'p95' : 'p50'))}
              className="px-1.5 py-0.5 rounded-md bg-white/[0.07] hover:bg-white/[0.13] border border-white/[0.1] text-[10px] font-semibold text-white/90 cursor-pointer select-none"
            >
              {stageQuantile.toUpperCase()}
            </button>
          </div>
        )}

        {mode === 'e2e' && (
          <div className="flex items-center gap-1.5 text-white/75">
            <span>
              E2E P50 <strong className="text-[#64D2FF]">{formatMs(e2e50Display)}</strong>
            </span>
            <span className="text-white/20">·</span>
            <span>
              P95 <strong className="text-[#FF6961]">{formatMs(e2e95Display)}</strong>
            </span>
            {e2eAvg !== undefined && e2eAvg !== null && (
              <>
                <span className="text-white/20">·</span>
                <span className="text-white/50">均 {formatMs(e2eAvg)}</span>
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
