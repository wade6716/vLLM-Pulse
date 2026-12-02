import { useMemo, useState } from 'react';
import type * as echarts from 'echarts';
import type { MetricPoint, PreemptionEvent, TimeRange } from '../types';
import {
  bucketPreemptions,
  findBucketAt,
  findNearestPoint,
  smoothKvSeries,
  smoothNullableSeries,
} from '../utils/chartSeries';
import { formatRpm, formatTimeAxis, formatTimeClock } from '../utils/format';
import { EChartBox } from './EChartBox';
import { InfoTip } from './InfoTip';

interface MainPulseChartProps {
  points: MetricPoint[];
  preemptions: PreemptionEvent[];
  range: TimeRange;
}

interface SeriesVisibility {
  gen: boolean;
  prompt: boolean;
  kv: boolean;
  prefix: boolean;
  rpm: boolean;
  concurrency: boolean;
  preemptions: boolean;
}

function preemptionBarColor(count: number, maxCount: number): string {
  if (maxCount <= 0 || count <= 0) return 'rgba(255, 105, 97, 0.52)';
  const ratio = count / maxCount;
  if (ratio >= 0.75) return '#FF453A';
  if (ratio >= 0.35) return 'rgba(255, 69, 58, 0.78)';
  return 'rgba(255, 105, 97, 0.52)';
}

function formatRatePerMin(rate: number): string {
  if (rate >= 100) return `${Math.round(rate)}/分`;
  if (rate >= 10) return `${rate.toFixed(1)}/分`;
  if (rate > 0) return `${rate.toFixed(1)}/分`;
  return '0/分';
}

export function MainPulseChart({ points, preemptions, range }: MainPulseChartProps) {
  const spanMs = points.length > 1 ? points[points.length - 1].ts - points[0].ts : 0;
  const withSec =
    range === '1m' ||
    range === '5m' ||
    range === '15m' ||
    (range === 'custom' && spanMs <= 20 * 60_000);

  const [visible, setVisible] = useState<SeriesVisibility>({
    gen: true,
    prompt: true,
    kv: true,
    prefix: false,
    rpm: false,
    concurrency: false,
    preemptions: true,
  });

  const toggleSeries = (key: keyof SeriesVisibility) => {
    setVisible((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const kvSmoothed = useMemo(() => smoothKvSeries(points), [points]);
  const prefixSmoothed = useMemo(
    () =>
      smoothNullableSeries(
        points,
        (p) => (p.prefixCacheIdle ? null : p.prefixCacheHitRate),
        { min: 0, max: 100 },
      ),
    [points],
  );
  const preemptSummary = useMemo(
    () => bucketPreemptions(points, preemptions, range),
    [points, preemptions, range],
  );

  const hasMain =
    visible.gen || visible.prompt || visible.kv || visible.prefix || visible.rpm || visible.concurrency;
  const showPreemptPane = visible.preemptions;
  const dualPane = hasMain && showPreemptPane;
  const allHidden = !hasMain && !showPreemptPane;

  const option = useMemo<echarts.EChartsOption>(() => {
    if (allHidden) {
      return { animation: false };
    }

    const genSeries = points.map((p) => [p.ts, p.genTokPerSec]);
    const promptSeries = points.map((p) => [p.ts, p.promptTokPerSec]);
    const kvSeries = kvSmoothed.map(([ts, smoothed]) => [ts, smoothed]);
    const rpmSeries = points.map((p) => [p.ts, Number(((p.reqPerSec ?? 0) * 60).toFixed(2))]);
    const runningSeries = points.map((p) => [p.ts, p.running]);
    const waitingSeries = points.map((p) => [p.ts, p.waiting]);

    const showThroughputAxis = visible.gen || visible.prompt;
    const showPctAxis = visible.kv || visible.prefix;
    const gridLeft = showThroughputAxis || showPreemptPane ? 50 : 20;
    const gridRight = showPctAxis ? 46 : 18;
    const hasAxisBounds = points.length > 0 && preemptSummary.axisMax > preemptSummary.axisMin;
    const axisMin = hasAxisBounds ? preemptSummary.axisMin : undefined;
    const axisMax = hasAxisBounds ? preemptSummary.axisMax : undefined;

    const grids: echarts.GridComponentOption[] = dualPane
      ? [
          { left: gridLeft, right: gridRight, top: 24, bottom: '34%' },
          { left: gridLeft, right: gridRight, top: '75%', bottom: 22 },
        ]
      : [{ left: gridLeft, right: gridRight, top: 24, bottom: 24 }];

    const xAxes: echarts.XAXisComponentOption[] = dualPane
      ? [
          {
            type: 'time',
            gridIndex: 0,
            min: axisMin,
            max: axisMax,
            boundaryGap: [0, 0],
            axisLine: {
              show: true,
              lineStyle: { color: 'rgba(255, 255, 255, 0.08)', width: 1 },
            },
            axisTick: { show: false },
            axisLabel: { show: false },
            splitLine: { show: false },
          },
          {
            type: 'time',
            gridIndex: 1,
            min: axisMin,
            max: axisMax,
            boundaryGap: [0, 0],
            axisLine: { show: false },
            axisTick: { show: false },
            axisLabel: {
              color: 'rgba(235, 235, 245, 0.38)',
              fontSize: 10,
              formatter: (val: number) => formatTimeAxis(val, spanMs),
            },
            splitLine: { show: false },
          },
        ]
      : [
          {
            type: 'time',
            gridIndex: 0,
            min: axisMin,
            max: axisMax,
            boundaryGap: [0, 0],
            axisLine: { show: false },
            axisTick: { show: false },
            axisLabel: {
              color: 'rgba(235, 235, 245, 0.38)',
              fontSize: 10,
              formatter: (val: number) => formatTimeAxis(val, spanMs),
            },
            splitLine: { show: false },
          },
        ];

    const pctAxisName =
      visible.kv && visible.prefix ? 'KV / 命中 %' : visible.prefix ? '命中 %' : 'KV %';

    const yAxes: echarts.YAXisComponentOption[] = [];
    if (hasMain) {
      yAxes.push(
        {
          type: 'value',
          gridIndex: 0,
          show: showThroughputAxis,
          name: 'tok/s',
          nameTextStyle: { color: 'rgba(235, 235, 245, 0.35)', fontSize: 10, align: 'right' },
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: { color: 'rgba(235, 235, 245, 0.45)', fontSize: 10 },
          splitLine: { lineStyle: { color: 'rgba(255, 255, 255, 0.055)' } },
          min: 0,
        },
        {
          type: 'value',
          gridIndex: 0,
          show: showPctAxis,
          name: pctAxisName,
          nameTextStyle: { color: 'rgba(235, 235, 245, 0.35)', fontSize: 10, align: 'left' },
          min: 0,
          max: 100,
          interval: 25,
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: { color: 'rgba(235, 235, 245, 0.45)', fontSize: 10, formatter: '{value}%' },
          splitLine: { show: !showThroughputAxis, lineStyle: { color: 'rgba(255, 255, 255, 0.05)' } },
        },
        {
          type: 'value',
          gridIndex: 0,
          show: false,
          min: 0,
        },
        {
          type: 'value',
          gridIndex: 0,
          show: false,
          min: 0,
          minInterval: 1,
        },
      );
    }

    const preemptGridIdx = dualPane ? 1 : 0;
    const preemptXAxisIdx = dualPane ? 1 : 0;
    const preemptYAxisIdx = hasMain ? 4 : 0;

    if (showPreemptPane) {
      const { maxBucketCount, bucketLabel } = preemptSummary;
      const preemptYMax =
        maxBucketCount <= 0 ? 1 : Math.max(maxBucketCount + 1, Math.ceil(maxBucketCount * 1.35));

      yAxes.push({
        type: 'value',
        gridIndex: preemptGridIdx,
        min: 0,
        max: preemptYMax,
        minInterval: 1,
        interval: maxBucketCount <= 0 ? 1 : undefined,
        splitNumber: dualPane ? 2 : 4,
        name: `抢占/${bucketLabel}`,
        nameGap: 6,
        nameTextStyle: {
          color: 'rgba(255, 105, 97, 0.72)',
          fontSize: 10,
          align: 'right',
        },
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          color: 'rgba(235, 235, 245, 0.45)',
          fontSize: 10,
          formatter: (v: number) => (Number.isInteger(v) ? String(v) : ''),
        },
        splitLine: { lineStyle: { color: 'rgba(255, 255, 255, 0.045)' } },
      });
    }

    const seriesList: echarts.SeriesOption[] = [];

    if (visible.gen) {
      seriesList.push({
        name: '生成吞吐',
        type: 'line',
        xAxisIndex: 0,
        yAxisIndex: 0,
        data: genSeries,
        showSymbol: false,
        smooth: 0.25,
        smoothMonotone: 'x',
        clip: false,
        itemStyle: { color: '#30D158' },
        lineStyle: { width: 2.2, color: '#30D158', cap: 'round', join: 'round' },
        areaStyle: {
          color: {
            type: 'linear',
            x: 0,
            y: 0,
            x2: 0,
            y2: 1,
            colorStops: [
              { offset: 0, color: 'rgba(48, 209, 88, 0.22)' },
              { offset: 1, color: 'rgba(48, 209, 88, 0.0)' },
            ],
          },
        },
      });
    }

    if (visible.prompt) {
      seriesList.push({
        name: '提示词吞吐',
        type: 'line',
        xAxisIndex: 0,
        yAxisIndex: 0,
        data: promptSeries,
        showSymbol: false,
        smooth: 0.25,
        smoothMonotone: 'x',
        clip: false,
        itemStyle: { color: '#0A84FF' },
        lineStyle: { width: 2, color: '#0A84FF', cap: 'round', join: 'round' },
        areaStyle: {
          color: {
            type: 'linear',
            x: 0,
            y: 0,
            x2: 0,
            y2: 1,
            colorStops: [
              { offset: 0, color: 'rgba(10, 132, 255, 0.16)' },
              { offset: 1, color: 'rgba(10, 132, 255, 0.0)' },
            ],
          },
        },
      });
    }

    if (visible.kv) {
      const kvAreaTop = showThroughputAxis ? 'rgba(255, 159, 10, 0.055)' : 'rgba(255, 159, 10, 0.14)';
      seriesList.push({
        name: 'KV 使用率',
        type: 'line',
        xAxisIndex: 0,
        yAxisIndex: 1,
        data: kvSeries,
        showSymbol: false,
        smooth: 0.25,
        smoothMonotone: 'x',
        clip: false,
        itemStyle: { color: '#FF9F0A' },
        lineStyle: {
          width: 2.2,
          color: '#FF9F0A',
          type: 'solid',
          cap: 'round',
          join: 'round',
        },
        areaStyle: {
          color: {
            type: 'linear',
            x: 0,
            y: 0,
            x2: 0,
            y2: 1,
            colorStops: [
              { offset: 0, color: kvAreaTop },
              { offset: 1, color: 'rgba(255, 159, 10, 0.0)' },
            ],
          },
        },
        markLine: {
          symbol: ['none', 'none'],
          silent: true,
          data: [
            {
              yAxis: 70,
              lineStyle: { color: 'rgba(255, 159, 10, 0.24)', type: 'dotted', width: 1 },
              label: { show: false },
            },
            {
              yAxis: 85,
              lineStyle: { color: 'rgba(255, 69, 58, 0.34)', type: 'dotted', width: 1 },
              label: { show: false },
            },
          ],
        },
        markArea: {
          silent: true,
          itemStyle: { color: 'rgba(255, 69, 58, 0.045)' },
          data: [[{ yAxis: 85 }, { yAxis: 100 }]],
        },
      });
    }

    if (visible.prefix) {
      seriesList.push({
        name: 'Prefix 命中率',
        type: 'line',
        xAxisIndex: 0,
        yAxisIndex: 1,
        data: prefixSmoothed,
        showSymbol: false,
        connectNulls: false,
        smooth: 0.28,
        smoothMonotone: 'x',
        clip: false,
        itemStyle: { color: '#5AC8FA' },
        lineStyle: { width: 2, color: '#5AC8FA', cap: 'round', join: 'round' },
      });
    }

    if (visible.rpm) {
      seriesList.push({
        name: '请求速率',
        type: 'line',
        xAxisIndex: 0,
        yAxisIndex: 2,
        data: rpmSeries,
        showSymbol: false,
        smooth: 0.25,
        smoothMonotone: 'x',
        clip: false,
        itemStyle: { color: '#BF5AF2' },
        lineStyle: { width: 1.8, color: '#BF5AF2', cap: 'round', join: 'round' },
      });
    }

    if (visible.concurrency) {
      seriesList.push(
        {
          name: '运行中请求',
          type: 'line',
          xAxisIndex: 0,
          yAxisIndex: 3,
          data: runningSeries,
          showSymbol: false,
          smooth: 0.25,
          smoothMonotone: 'x',
          clip: false,
          itemStyle: { color: '#FFD60A' },
          lineStyle: { width: 1.8, color: '#FFD60A', cap: 'round', join: 'round' },
        },
        {
          name: '排队请求',
          type: 'line',
          xAxisIndex: 0,
          yAxisIndex: 3,
          data: waitingSeries,
          showSymbol: false,
          smooth: 0.25,
          smoothMonotone: 'x',
          clip: false,
          itemStyle: { color: '#FF6961' },
          lineStyle: { width: 1.5, color: '#FF6961', type: 'dashed', cap: 'round', join: 'round' },
        },
      );
    }

    if (showPreemptPane) {
      const { buckets, maxBucketCount, peakBucket } = preemptSummary;
      const barData = buckets.map((b) => {
        const isPeak = peakBucket !== null && b.startTs === peakBucket.startTs && b.count > 0;
        return {
          value: [b.centerTs, b.count > 0 ? b.count : null],
          itemStyle: {
            color: preemptionBarColor(b.count, maxBucketCount),
            borderRadius: [3, 3, 0, 0],
          },
          ...(isPeak
            ? {
                label: {
                  show: true,
                  position: 'top' as const,
                  distance: 3,
                  formatter: () => `峰值 +${Math.round(b.count)}`,
                  color: '#FFFFFF',
                  fontSize: 10,
                  fontWeight: 600,
                  backgroundColor: 'rgba(255, 69, 58, 0.88)',
                  padding: [2, 6],
                  borderRadius: 5,
                },
              }
            : {}),
        };
      });

      seriesList.push({
        name: '抢占频率',
        type: 'bar',
        xAxisIndex: preemptXAxisIdx,
        yAxisIndex: preemptYAxisIdx,
        data: barData,
        barWidth: '72%',
        barMaxWidth: 14,
        barMinHeight: 3,
        barCategoryGap: '24%',
        itemStyle: { color: '#FF453A', borderRadius: [3, 3, 0, 0] },
        label: { show: false },
      });
    }

    const showQuietHint =
      showPreemptPane && preemptSummary.totalCount === 0 && points.length > 0;

    return {
      animation: false,
      grid: grids,
      axisPointer: dualPane
        ? {
            link: [{ xAxisIndex: 'all' }],
            type: 'line',
            lineStyle: { color: 'rgba(255, 255, 255, 0.22)', width: 1 },
          }
        : undefined,
      tooltip: {
        trigger: 'axis',
        backgroundColor: 'rgba(38, 38, 42, 0.92)',
        borderColor: 'rgba(255, 255, 255, 0.14)',
        borderWidth: 1,
        borderRadius: 12,
        padding: [10, 12],
        textStyle: { color: '#F5F5F7', fontSize: 12 },
        axisPointer: {
          type: 'line',
          lineStyle: { color: 'rgba(255, 255, 255, 0.22)', width: 1 },
        },
        formatter: (params: unknown) => {
          const list = Array.isArray(params) ? params : [];
          if (list.length === 0) return '';
          const first = list[0] as { axisValue?: number; value?: [number, number | null] };
          const ts =
            typeof first?.axisValue === 'number'
              ? first.axisValue
              : (first?.value?.[0] ?? 0);

          const nearestPt = findNearestPoint(points, ts);
          const bucket = showPreemptPane ? findBucketAt(preemptSummary.buckets, ts) : null;
          const displayTs = nearestPt ? nearestPt.ts : ts;
          const timeStr = formatTimeClock(displayTs, true);

          let headerRange = '';
          if (bucket) {
            const bStart = formatTimeClock(bucket.startTs, withSec);
            const bEnd = formatTimeClock(bucket.endTs, withSec);
            headerRange = `<span style="margin-left:8px;font-weight:400;color:rgba(235,235,245,0.38)">${bStart}–${bEnd}</span>`;
          }

          let html = `<div style="font-weight:600;margin-bottom:6px;color:rgba(235,235,245,0.65);font-size:11px">${timeStr}${headerRange}</div>`;

          if (nearestPt) {
            if (visible.gen) {
              html += `<div style="display:flex;justify-content:space-between;align-items:center;gap:16px;margin:2px 0">
                <span style="color:rgba(245,245,247,0.85)"><span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:#30D158;margin-right:7px"></span>生成吞吐</span>
                <span style="font-variant-numeric:tabular-nums;font-weight:600;color:#F5F5F7">${nearestPt.genTokPerSec.toFixed(1)} tok/s</span>
              </div>`;
            }
            if (visible.prompt) {
              html += `<div style="display:flex;justify-content:space-between;align-items:center;gap:16px;margin:2px 0">
                <span style="color:rgba(245,245,247,0.85)"><span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:#0A84FF;margin-right:7px"></span>提示词吞吐</span>
                <span style="font-variant-numeric:tabular-nums;font-weight:600;color:#F5F5F7">${nearestPt.promptTokPerSec.toFixed(1)} tok/s</span>
              </div>`;
            }
            if (visible.kv) {
              const peakSuffix =
                nearestPt.maxKvCachePct > nearestPt.kvCachePct + 0.5
                  ? ` <span style="font-weight:400;font-size:11px;color:rgba(255,159,10,0.8)">(峰值 ${nearestPt.maxKvCachePct.toFixed(1)}%)</span>`
                  : '';
              html += `<div style="display:flex;justify-content:space-between;align-items:center;gap:16px;margin:2px 0">
                <span style="color:rgba(245,245,247,0.85)"><span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:#FF9F0A;margin-right:7px"></span>KV 使用率</span>
                <span style="font-variant-numeric:tabular-nums;font-weight:600;color:#F5F5F7">${nearestPt.kvCachePct.toFixed(1)}%${peakSuffix}</span>
              </div>`;
            }
            if (visible.prefix) {
              const prefixText =
                nearestPt.prefixCacheIdle || nearestPt.prefixCacheHitRate === null
                  ? '空闲'
                  : `${nearestPt.prefixCacheHitRate.toFixed(1)}%`;
              html += `<div style="display:flex;justify-content:space-between;align-items:center;gap:16px;margin:2px 0">
                <span style="color:rgba(245,245,247,0.85)"><span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:#5AC8FA;margin-right:7px"></span>Prefix 命中率</span>
                <span style="font-variant-numeric:tabular-nums;font-weight:600;color:#F5F5F7">${prefixText}</span>
              </div>`;
            }
            if (visible.rpm) {
              html += `<div style="display:flex;justify-content:space-between;align-items:center;gap:16px;margin:2px 0">
                <span style="color:rgba(245,245,247,0.85)"><span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:#BF5AF2;margin-right:7px"></span>请求速率</span>
                <span style="font-variant-numeric:tabular-nums;font-weight:600;color:#F5F5F7">${formatRpm(nearestPt.reqPerSec ?? 0)} req/min</span>
              </div>`;
            }
            if (visible.concurrency) {
              html += `<div style="display:flex;justify-content:space-between;align-items:center;gap:16px;margin:2px 0">
                <span style="color:rgba(245,245,247,0.85)"><span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:#FFD60A;margin-right:7px"></span>并发 / 排队</span>
                <span style="font-variant-numeric:tabular-nums;font-weight:600;color:#F5F5F7">运行 ${Math.round(nearestPt.running)} · 排队 ${Math.round(nearestPt.waiting)}</span>
              </div>`;
            }
          }

          if (showPreemptPane && bucket) {
            const countRounded = Math.round(bucket.count);
            const hasSpike = countRounded > 0;
            const secondNote =
              withSec && nearestPt && nearestPt.deltaPreemptions > 0
                ? `<span style="margin-left:6px;font-weight:500;color:rgba(255,105,97,0.85)">该秒 +${Math.round(nearestPt.deltaPreemptions)}</span>`
                : '';

            html += `<div style="margin-top:6px;padding-top:6px;border-top:1px solid rgba(255,255,255,0.1);display:flex;justify-content:space-between;align-items:center;gap:16px;font-size:11px">
              <span style="color:rgba(245,245,247,0.8)"><span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:${hasSpike ? '#FF453A' : 'rgba(255,255,255,0.28)'};margin-right:7px"></span>桶内抢占 (${preemptSummary.bucketLabel})</span>
              <span style="font-variant-numeric:tabular-nums;font-weight:600;color:${hasSpike ? '#FF6961' : 'rgba(235,235,245,0.45)'}">${hasSpike ? `+${countRounded} 次` : '0 次'}${secondNote}</span>
            </div>`;
          }

          return html;
        },
      },
      xAxis: xAxes,
      yAxis: yAxes,
      series: seriesList,
      graphic: showQuietHint
        ? [
            {
              type: 'text',
              left: 'center',
              top: dualPane ? '84%' : '48%',
              silent: true,
              style: {
                text: '当前窗口无抢占事件',
                fill: 'rgba(235, 235, 245, 0.32)',
                fontSize: 11,
                fontWeight: 500,
              },
            },
          ]
        : undefined,
    };
  }, [
    allHidden,
    dualPane,
    hasMain,
    kvSmoothed,
    points,
    preemptSummary,
    prefixSmoothed,
    showPreemptPane,
    spanMs,
    visible,
    withSec,
  ]);

  const toggles: Array<{
    key: keyof SeriesVisibility;
    label: string;
    dotClass: string;
    isBars?: boolean;
  }> = [
    { key: 'gen', label: '生成吞吐', dotClass: 'bg-[#30D158]' },
    { key: 'prompt', label: '提示词吞吐', dotClass: 'bg-[#0A84FF]' },
    { key: 'kv', label: 'KV 使用率', dotClass: 'bg-[#FF9F0A]' },
    { key: 'prefix', label: 'Prefix 命中', dotClass: 'bg-[#5AC8FA]' },
    { key: 'rpm', label: '请求速率', dotClass: 'bg-[#BF5AF2]' },
    { key: 'concurrency', label: '并发/排队', dotClass: 'bg-[#FFD60A]' },
    { key: 'preemptions', label: '抢占频率', dotClass: 'bg-[#FF453A]', isBars: true },
  ];

  return (
    <div className="apple-card flex flex-col p-4 min-h-0">
      <div className="flex items-center justify-between gap-2 mb-1 shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-[13px] font-semibold text-[#F5F5F7] tracking-tight shrink-0">
            吞吐与 KV 压力主脉搏
          </span>
          <InfoTip
            title="吞吐、KV、Prefix 缓存与并发关联波形"
            formula="上区：吞吐 (tok/s) + 平滑 KV / Prefix (%) + RPM / 并发 · 下区：分桶抢占频率"
            description="KV 使用率与 Prefix 命中率复用右侧百分比轴并采用自适应高斯降噪（悬停浮层保留未平滑原始精确值）；可一键叠加「请求速率 (req/min)」与「并发/排队」对照系统拐点。下方独立泳道按窗口自动分桶统计抢占次数。"
          />
          {preemptSummary.totalCount > 0 && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#FF453A]/15 border border-[#FF453A]/30 text-[#FF6961] text-[10px] font-medium tabular-nums shrink-0">
              <span className="w-1.5 h-1.5 rounded-full bg-[#FF453A]" />
              抢占 {Math.round(preemptSummary.totalCount)} 次 · {formatRatePerMin(preemptSummary.ratePerMin)}
            </span>
          )}
        </div>

        <div
          className="flex items-center gap-1 text-[10px] shrink-0 select-none flex-wrap justify-end"
          role="group"
          aria-label="波形指标开关"
        >
          {toggles.map((item) => {
            const active = visible[item.key];
            return (
              <button
                key={item.key}
                type="button"
                aria-pressed={active}
                onClick={() => toggleSeries(item.key)}
                className={`flex items-center gap-1 px-1.5 py-0.5 rounded-full border transition-all cursor-pointer ${
                  active
                    ? 'bg-white/[0.07] border-white/[0.12] text-white/85 hover:bg-white/[0.12]'
                    : 'bg-transparent border-white/[0.04] text-white/30 opacity-50 hover:opacity-80'
                }`}
              >
                {item.isBars ? (
                  <span className="inline-flex items-end gap-[1.5px] h-2.5" aria-hidden="true">
                    <span className={`w-[2px] h-1.5 rounded-[1px] ${item.dotClass}`} />
                    <span className={`w-[2px] h-2.5 rounded-[1px] ${item.dotClass}`} />
                    <span className={`w-[2px] h-1 rounded-[1px] ${item.dotClass}`} />
                  </span>
                ) : (
                  <span className={`w-1.5 h-1.5 rounded-full ${item.dotClass}`} />
                )}
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex-1 min-h-0 w-full">
        {allHidden ? (
          <div className="h-full w-full flex items-center justify-center text-xs text-white/40">
            点击右上角图例选择要展示的监控指标
          </div>
        ) : (
          <EChartBox option={option} />
        )}
      </div>
    </div>
  );
}
