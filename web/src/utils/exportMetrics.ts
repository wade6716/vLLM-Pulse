import type { MetricPoint, NodeSummary, PreemptionEvent, SnapshotResponse } from '../types';
import {
  formatBytes,
  formatBytesPerSec,
  formatCompact,
  formatMs,
  formatQps,
  formatSleepState,
  formatTimeClock,
  formatUptime,
} from './format';

interface SeriesStats {
  latest: number | null;
  avg: number | null;
  max: number | null;
  min: number | null;
  count: number;
}

function summarizeSeries(values: Array<number | null | undefined>): SeriesStats {
  let sum = 0;
  let count = 0;
  let max: number | null = null;
  let min: number | null = null;
  let latest: number | null = null;

  for (const v of values) {
    if (v === null || v === undefined || Number.isNaN(v)) continue;
    latest = v;
    sum += v;
    count++;
    if (max === null || v > max) max = v;
    if (min === null || v < min) min = v;
  }

  return {
    latest,
    avg: count > 0 ? sum / count : null,
    max,
    min,
    count,
  };
}

function fmtNum(v: number | null, digits = 1, unit = ''): string {
  if (v === null || Number.isNaN(v)) return '--';
  const rounded = digits === 0 ? Math.round(v).toString() : v.toFixed(digits);
  return unit ? `${rounded}${unit}` : rounded;
}

function fmtLocalIso(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function kvAlertText(kv: number): string {
  if (kv >= 85) return '高危 (>=85%)';
  if (kv >= 70) return '预警 (70~85%)';
  return '正常 (<70%)';
}

function chooseStep(spanMs: number): { stepMs: number; label: string; includeDate: boolean } {
  if (spanMs <= 10 * 60_000) return { stepMs: 15_000, label: '15秒', includeDate: false };
  if (spanMs <= 35 * 60_000) return { stepMs: 60_000, label: '1分钟', includeDate: false };
  if (spanMs <= 3 * 3600_000) return { stepMs: 5 * 60_000, label: '5分钟', includeDate: false };
  if (spanMs <= 26 * 3600_000) return { stepMs: 3600_000, label: '1小时', includeDate: false };
  return { stepMs: 6 * 3600_000, label: '6小时', includeDate: true };
}

function fmtBucketTime(ms: number, includeDate: boolean): string {
  if (!includeDate) return formatTimeClock(ms, true);
  const d = new Date(ms);
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function bucketPoints(points: MetricPoint[], stepMs: number, includeDate: boolean): string[] {
  if (points.length === 0) return [];

  const buckets = new Map<
    number,
    {
      ts: number;
      n: number;
      genSum: number;
      promptSum: number;
      kvSum: number;
      kvMax: number;
      runSum: number;
      waitSum: number;
      capMax: number;
      prefixSum: number;
      prefixCnt: number;
      ttft50Sum: number;
      ttft50Cnt: number;
      ttft95Sum: number;
      ttft95Cnt: number;
      itl50Sum: number;
      itl50Cnt: number;
      itl95Sum: number;
      itl95Cnt: number;
      preemptDelta: number;
    }
  >();

  for (const p of points) {
    const bTs = Math.floor(p.ts / stepMs) * stepMs;
    let b = buckets.get(bTs);
    if (!b) {
      b = {
        ts: bTs,
        n: 0,
        genSum: 0,
        promptSum: 0,
        kvSum: 0,
        kvMax: 0,
        runSum: 0,
        waitSum: 0,
        capMax: 0,
        prefixSum: 0,
        prefixCnt: 0,
        ttft50Sum: 0,
        ttft50Cnt: 0,
        ttft95Sum: 0,
        ttft95Cnt: 0,
        itl50Sum: 0,
        itl50Cnt: 0,
        itl95Sum: 0,
        itl95Cnt: 0,
        preemptDelta: 0,
      };
      buckets.set(bTs, b);
    }
    b.n++;
    b.genSum += p.genTokPerSec;
    b.promptSum += p.promptTokPerSec;
    b.kvSum += p.kvCachePct;
    const peakKv = Math.max(p.kvCachePct, p.maxKvCachePct);
    if (peakKv > b.kvMax) b.kvMax = peakKv;
    b.runSum += p.running;
    b.waitSum += p.waiting;
    if (p.waitingCapacity > b.capMax) b.capMax = p.waitingCapacity;
    if (!p.prefixCacheIdle && p.prefixCacheHitRate !== null) {
      b.prefixSum += p.prefixCacheHitRate;
      b.prefixCnt++;
    }
    if (p.ttftP50Ms !== null) {
      b.ttft50Sum += p.ttftP50Ms;
      b.ttft50Cnt++;
    }
    if (p.ttftP95Ms !== null) {
      b.ttft95Sum += p.ttftP95Ms;
      b.ttft95Cnt++;
    }
    if (p.itlP50Ms !== null) {
      b.itl50Sum += p.itlP50Ms;
      b.itl50Cnt++;
    }
    if (p.itlP95Ms !== null) {
      b.itl95Sum += p.itlP95Ms;
      b.itl95Cnt++;
    }
    b.preemptDelta += p.deltaPreemptions;
  }

  const ordered = Array.from(buckets.values()).sort((a, b) => a.ts - b.ts).slice(-24);
  return ordered.map((b) => {
    const gen = (b.genSum / b.n).toFixed(0);
    const prompt = (b.promptSum / b.n).toFixed(0);
    const kvAvg = (b.kvSum / b.n).toFixed(1);
    const kvPeak = b.kvMax.toFixed(1);
    const run = Math.round(b.runSum / b.n);
    const wait = Math.round(b.waitSum / b.n);
    const cap = Math.round(b.capMax);
    const cacheStr = b.prefixCnt > 0 ? `${(b.prefixSum / b.prefixCnt).toFixed(1)}%` : 'IDLE';
    const ttftStr =
      b.ttft50Cnt > 0 && b.ttft95Cnt > 0
        ? `${formatMs(b.ttft50Sum / b.ttft50Cnt)}/${formatMs(b.ttft95Sum / b.ttft95Cnt)}`
        : '--';
    const itlStr =
      b.itl50Cnt > 0 && b.itl95Cnt > 0
        ? `${formatMs(b.itl50Sum / b.itl50Cnt)}/${formatMs(b.itl95Sum / b.itl95Cnt)}`
        : '--';
    const preStr = b.preemptDelta > 0 ? `+${Math.round(b.preemptDelta)}` : '0';
    return `| ${fmtBucketTime(b.ts, includeDate)} | ${gen} | ${prompt} | ${kvAvg}/${kvPeak} | ${run}/${wait} (${cap}) | ${cacheStr} | ${ttftStr} | ${itlStr} | ${preStr} |`;
  });
}

function formatSpanText(spanMs: number): string {
  const sec = Math.max(1, Math.round(spanMs / 1000));
  if (sec < 120) return `${sec} 秒`;
  const min = Math.round(sec / 60);
  if (min < 120) return `${min} 分钟`;
  const hrs = (sec / 3600).toFixed(1);
  return `${hrs} 小时`;
}

export function formatMetricsReport(
  snapshot: SnapshotResponse,
  opts?: { appVersion?: string; mockMode?: boolean; titleOverride?: string },
): string {
  const now = Date.now();
  const points = snapshot.points ?? [];
  const preemptions = snapshot.preemptions ?? [];
  const summary = snapshot.summary;
  const nodes = snapshot.nodes ?? [];
  const isCluster = snapshot.nodeId === 'all';

  const startTs = snapshot.fromMs ?? (points.length > 0 ? points[0].ts : now);
  const endTs = snapshot.toMs ?? (points.length > 0 ? points[points.length - 1].ts : now);
  const spanMs = Math.max(1000, endTs - startTs);
  const stepCfg = chooseStep(spanMs);

  const genStats = summarizeSeries(points.map((p) => p.genTokPerSec));
  const promptStats = summarizeSeries(points.map((p) => p.promptTokPerSec));
  const qpsStats = summarizeSeries(points.map((p) => p.reqPerSec));
  const kvStats = summarizeSeries(points.map((p) => p.kvCachePct));
  const maxKvPeak = points.reduce((acc, p) => Math.max(acc, p.kvCachePct, p.maxKvCachePct), 0);
  const runStats = summarizeSeries(points.map((p) => p.running));
  const waitStats = summarizeSeries(points.map((p) => p.waiting));
  const capStats = summarizeSeries(points.map((p) => p.waitingCapacity));
  const defStats = summarizeSeries(points.map((p) => p.waitingDeferred));
  const prefixStats = summarizeSeries(points.map((p) => (p.prefixCacheIdle ? null : p.prefixCacheHitRate)));
  const ttft50Stats = summarizeSeries(points.map((p) => p.ttftP50Ms));
  const ttft95Stats = summarizeSeries(points.map((p) => p.ttftP95Ms));
  const itl50Stats = summarizeSeries(points.map((p) => p.itlP50Ms));
  const itl95Stats = summarizeSeries(points.map((p) => p.itlP95Ms));
  const tpot50Stats = summarizeSeries(points.map((p) => p.tpotP50Ms));
  const tpot95Stats = summarizeSeries(points.map((p) => p.tpotP95Ms));
  const e2e50Stats = summarizeSeries(points.map((p) => p.e2eP50Ms));
  const e2e95Stats = summarizeSeries(points.map((p) => p.e2eP95Ms));
  const queue50Stats = summarizeSeries(points.map((p) => p.queueP50Ms));
  const queue95Stats = summarizeSeries(points.map((p) => p.queueP95Ms));
  const prefill50Stats = summarizeSeries(points.map((p) => p.prefillP50Ms));
  const prefill95Stats = summarizeSeries(points.map((p) => p.prefillP95Ms));
  const decode50Stats = summarizeSeries(points.map((p) => p.decodeP50Ms));
  const decode95Stats = summarizeSeries(points.map((p) => p.decodeP95Ms));

  const sumPreemptDelta = points.reduce((acc, p) => acc + p.deltaPreemptions, 0);
  const sumReqDelta = points.reduce((acc, p) => acc + (p.deltaRequests ?? 0), 0);
  const totalCompleted = summary?.ext?.requests?.total ?? summary?.latest?.totalRequests ?? (points.length > 0 ? points[points.length - 1].totalRequests : undefined);
  const latestPreemptTotal = summary?.latest?.totalPreemptions ?? (points.length > 0 ? points[points.length - 1].totalPreemptions : 0);

  const title =
    opts?.titleOverride ??
    (snapshot.range === 'custom'
      ? '# vLLM-Pulse 历史区间指标快照'
      : snapshot.range === '5m'
        ? '# vLLM-Pulse 近5分钟指标快照'
        : `# vLLM-Pulse 指标快照 (${snapshot.range})`);

  const lines: string[] = [];
  lines.push(title);
  lines.push('');
  lines.push(`- **导出时间**: ${fmtLocalIso(now)} (${new Date(now).toISOString()})`);
  if (isCluster) {
    lines.push(`- **监控视图**: 集群汇总 (共 ${nodes.length} 个节点)`);
  } else {
    lines.push(`- **监控视图**: 单节点 \`${summary?.name ?? snapshot.nodeId}\` (id=\`${snapshot.nodeId}\`, url=\`${summary?.url ?? ''}\`)`);
  }
  lines.push(`- **模型**: ${summary?.modelName || 'unknown'}`);
  const alertReasons = summary?.alertReasons?.length ? ` (${summary.alertReasons.join(', ')})` : '';
  lines.push(
    `- **状态与环境**: ${summary?.status ?? 'UNKNOWN'} | 采集耗时 ${summary?.scrapeDurationMs ?? 0}ms | 运行时长 ${formatUptime(summary?.uptimeSec ?? 0)} | 告警等级 ${summary?.alertLevel ?? 'normal'}${alertReasons} | 数据源 ${opts?.mockMode ? 'mock' : 'live'}${opts?.appVersion ? ` | 版本 ${opts.appVersion}` : ''}`,
  );
  lines.push(
    `- **查询窗口**: ${fmtLocalIso(startTs)} ~ ${fmtLocalIso(endTs)} (跨度约 ${formatSpanText(spanMs)}, 共 ${points.length} 个采样点)`,
  );
  lines.push('');
  lines.push('## 1. 核心指标统计摘要');
  lines.push('');
  lines.push('| 指标 | 最新/末值 | 均值 | 峰值 | 最小值 | 说明 |');
  lines.push('| --- | ---: | ---: | ---: | ---: | --- |');
  lines.push(`| 生成吞吐 (tok/s) | ${fmtNum(genStats.latest, 1)} | ${fmtNum(genStats.avg, 1)} | ${fmtNum(genStats.max, 1)} | ${fmtNum(genStats.min, 1)} | 解码阶段吞吐速率 |`);
  lines.push(`| 提示词吞吐 (tok/s) | ${fmtNum(promptStats.latest, 1)} | ${fmtNum(promptStats.avg, 1)} | ${fmtNum(promptStats.max, 1)} | ${fmtNum(promptStats.min, 1)} | 预填充阶段吞吐速率 |`);
  if (qpsStats.count > 0) {
    lines.push(`| 请求吞吐 QPS (req/s) | ${formatQps(qpsStats.latest)} | ${formatQps(qpsStats.avg)} | ${formatQps(qpsStats.max)} | ${formatQps(qpsStats.min)} | 30s 滑窗已完成请求速率 |`);
  }
  lines.push(`| KV Cache 使用率 (%) | ${fmtNum(kvStats.latest, 1, '%')} | ${fmtNum(kvStats.avg, 1, '%')} | ${fmtNum(kvStats.max, 1, '%')} | ${fmtNum(kvStats.min, 1, '%')} | 最高峰值 ${maxKvPeak.toFixed(1)}% · ${kvAlertText(maxKvPeak)} |`);
  lines.push(`| 运行中请求 (Running) | ${fmtNum(runStats.latest, 0)} | ${fmtNum(runStats.avg, 1)} | ${fmtNum(runStats.max, 0)} | ${fmtNum(runStats.min, 0)} | GPU 并发处理中请求数 |`);
  lines.push(`| 排队请求 (Waiting) | ${fmtNum(waitStats.latest, 0)} | ${fmtNum(waitStats.avg, 1)} | ${fmtNum(waitStats.max, 0)} | ${fmtNum(waitStats.min, 0)} | 容量不足 末${fmtNum(capStats.latest, 0)}/峰${fmtNum(capStats.max, 0)} · 延后 末${fmtNum(defStats.latest, 0)}/峰${fmtNum(defStats.max, 0)} |`);
  if (prefixStats.count === 0) {
    lines.push('| Prefix Cache 命中率 (%) | IDLE | -- | -- | -- | 该时段内 Δqueries = 0（空闲） |');
  } else {
    const activeNote = summary?.latest?.prefixCacheIdle
      ? `当前空闲 · 时段内 ${prefixStats.count}/${points.length} 点有查询`
      : `时段内 ${prefixStats.count}/${points.length} 点有查询`;
    lines.push(`| Prefix Cache 命中率 (%) | ${fmtNum(prefixStats.latest, 1, '%')} | ${fmtNum(prefixStats.avg, 1, '%')} | ${fmtNum(prefixStats.max, 1, '%')} | ${fmtNum(prefixStats.min, 1, '%')} | ${activeNote} |`);
  }
  lines.push(`| 首字延迟 TTFT P50 (ms) | ${formatMs(ttft50Stats.latest)} | ${formatMs(ttft50Stats.avg)} | ${formatMs(ttft50Stats.max)} | ${formatMs(ttft50Stats.min)} | 30s 滑窗直方图插值 |`);
  lines.push(`| 首字延迟 TTFT P95 (ms) | ${formatMs(ttft95Stats.latest)} | ${formatMs(ttft95Stats.avg)} | ${formatMs(ttft95Stats.max)} | ${formatMs(ttft95Stats.min)} | 30s 滑窗直方图插值 |`);
  lines.push(`| 字间延迟 ITL P50 (ms) | ${formatMs(itl50Stats.latest)} | ${formatMs(itl50Stats.avg)} | ${formatMs(itl50Stats.max)} | ${formatMs(itl50Stats.min)} | Step 间延迟 P50 |`);
  lines.push(`| 字间延迟 ITL P95 (ms) | ${formatMs(itl95Stats.latest)} | ${formatMs(itl95Stats.avg)} | ${formatMs(itl95Stats.max)} | ${formatMs(itl95Stats.min)} | Step 间延迟 P95 |`);
  if (tpot50Stats.count > 0) {
    lines.push(`| 单Token耗时 TPOT P50/P95 | ${formatMs(tpot50Stats.latest)} / ${formatMs(tpot95Stats.latest)} | ${formatMs(tpot50Stats.avg)} / ${formatMs(tpot95Stats.avg)} | ${formatMs(tpot95Stats.max)} | -- | request_time_per_output_token_seconds |`);
  }
  if (e2e50Stats.count > 0) {
    lines.push(`| 端到端延迟 E2E P50/P95 | ${formatMs(e2e50Stats.latest)} / ${formatMs(e2e95Stats.latest)} | ${formatMs(e2e50Stats.avg)} / ${formatMs(e2e95Stats.avg)} | ${formatMs(e2e95Stats.max)} | -- | e2e_request_latency_seconds |`);
  }
  if (queue50Stats.count > 0) {
    lines.push(`| 阶段耗时 Queue/Prefill/Decode (P50) | ${formatMs(queue50Stats.latest)} / ${formatMs(prefill50Stats.latest)} / ${formatMs(decode50Stats.latest)} | P95: ${formatMs(queue95Stats.latest)} / ${formatMs(prefill95Stats.latest)} / ${formatMs(decode95Stats.latest)} | -- | -- | 全链路阶段耗时拆解 |`);
  }
  lines.push(`| 抢占事件 (Preemptions) | +${Math.round(sumPreemptDelta)} | -- | -- | -- | 累计 ${Math.round(latestPreemptTotal)} 次${summary?.lastPreemptionTs ? ` · 最近 ${formatTimeClock(summary.lastPreemptionTs, true)}` : ''} |`);
  lines.push(`| 已完成请求数 (Success) | ${totalCompleted !== undefined ? formatCompact(totalCompleted) : '--'} | -- | -- | -- | 窗内新增 +${Math.round(sumReqDelta)} 次完成请求 |`);
  lines.push(`| 累计 Token 统计 | -- | -- | -- | -- | 生成 ${formatCompact(summary?.totalGenTokens)} · 提示词 ${formatCompact(summary?.totalPromptTokens)} |`);

  const ext = summary?.ext;
  if (ext) {
    lines.push('');
    lines.push('## 1.5 扩展全景遥测（当前实时状态）');
    lines.push('');
    if (ext.sleepState) {
      lines.push(`- **引擎休眠状态**: ${formatSleepState(ext.sleepState.state)}${ext.sleepState.totalNodes ? ` (${ext.sleepState.awakeNodes ?? 0}/${ext.sleepState.totalNodes} 节点运行中)` : ''}`);
    }
    if (ext.cacheConfig) {
      const cc = ext.cacheConfig;
      lines.push(
        `- **KV Cache 配置**: 容量 ${cc.kvCacheSizeTokens ?? '--'} tokens | GPU Blocks ${cc.numGpuBlocks ?? '--'} × Block ${cc.blockSize ?? '--'} | 显存比例 ${cc.gpuMemoryUtilization ?? '--'} | 最大并发 ${cc.kvCacheMaxConcurrency ?? '--'}x | dtype ${cc.cacheDtype ?? '--'}`,
      );
    }
    if (ext.requests) {
      const r = ext.requests;
      lines.push(
        `- **请求完成与结束原因**: QPS ${formatQps(r.qps)} req/s | 累计 ${formatCompact(r.total)} (stop ${formatCompact(r.stop)} / length ${formatCompact(r.length)} / abort ${formatCompact(r.abort)} / error ${formatCompact(r.error)} / repetition ${formatCompact(r.repetition)})`,
      );
    }
    if (ext.workload) {
      const w = ext.workload;
      lines.push(
        `- **负载分布画像**: 输入 ${w.avgPromptTokens?.toFixed(0) ?? '--'} (P95 ${w.promptTokensP95?.toFixed(0) ?? '--'}) | 输出 ${w.avgGenTokens?.toFixed(0) ?? '--'} (P95 ${w.genTokensP95?.toFixed(0) ?? '--'}) | Prefill新算KV ${w.avgPrefillKvComputed?.toFixed(0) ?? '--'} | Step Batch ${w.avgIterTokens?.toFixed(1) ?? '--'} tok (${w.iterStepsPerSec.toFixed(1)} steps/s) | 参数 max_tokens 均值 ${w.avgParamsMaxTokens?.toFixed(0) ?? '--'}`,
      );
    }
    if (ext.cacheBreakdown) {
      const cb = ext.cacheBreakdown;
      lines.push(
        `- **Prompt 来源拆解**: 本地计算 ${formatCompact(cb.localComputeTotal)} (${cb.localComputeRate.toFixed(0)} tok/s) | 本地缓存命中 ${formatCompact(cb.localCacheHitTotal)} (${cb.localCacheHitRate.toFixed(0)} tok/s) | 外部KV传输 ${formatCompact(cb.externalKvTransferTotal)}`,
      );
    }
    if (ext.toolCalls) {
      const tc = ext.toolCalls;
      lines.push(
        `- **Tool Call 解析**: 总调用 ${formatCompact(tc.totalInvocations)} 次 | 触发工具 ${formatCompact(tc.totalToolCalls)} 次 (${tc.toolCallRatePct.toFixed(2)}%) | 速率 ${tc.invocationsPerSec.toFixed(2)} /s`,
      );
    }
    if (ext.http) {
      const h = ext.http;
      lines.push(
        `- **HTTP 网关**: 速率 ${formatQps(h.reqPerSec)} req/s | 2xx ${formatCompact(h.total2xx)} / 4xx ${formatCompact(h.total4xx)} / 5xx ${formatCompact(h.total5xx)} | 耗时 P50/P95 ${formatMs(h.durationP50Ms)} / ${formatMs(h.durationP95Ms)} | 流量 入 ${formatBytesPerSec(h.reqBytesPerSec)} / 出 ${formatBytesPerSec(h.respBytesPerSec)}`,
      );
    }
    if (ext.process) {
      const p = ext.process;
      lines.push(
        `- **进程与运行时**: RSS ${formatBytes(p.rssBytes)} | VMS ${formatBytes(p.vmsBytes)} | CPU ${p.cpuPercent !== undefined && p.cpuPercent !== null ? `${p.cpuPercent.toFixed(1)}%` : '--'} | FD ${Math.round(p.openFds)}/${Math.round(p.maxFds)} | Python ${p.pythonVersion || '--'} (GC ${p.gcCollectionsPerMin.toFixed(1)}/min, 不可回收 ${Math.round(p.gcUncollectableTotal)})`,
      );
    }
  }

  const spec = summary?.latest?.specDecode;
  if (!isCluster && summary?.hasSpecDecode && spec?.enabled) {
    lines.push('');
    lines.push('## 2. 投机解码诊断（当前 30s 窗口）');
    lines.push('');
    lines.push(
      `- **平均接受长度**: ${spec.meanAcceptanceLength.toFixed(2)} | **总体接受率**: ${spec.acceptanceRate.toFixed(1)}% | **Draft 速率**: ${spec.draftTokensPerSec.toFixed(1)} tok/s | **Accepted 速率**: ${spec.acceptedTokensPerSec.toFixed(1)} tok/s`,
    );
    if (spec.perPosition && spec.perPosition.length > 0) {
      const posText = spec.perPosition.map((p) => `位置${p.position}: ${p.acceptanceRate.toFixed(1)}%`).join(' | ');
      lines.push(`- **逐位置接受率**: ${posText}`);
    }
  }

  if (isCluster && nodes.length > 0) {
    lines.push('');
    lines.push('## 2. 集群各节点实时状态');
    lines.push('');
    lines.push('| 节点 | 模型 | 状态 | 告警 | KV% | 生成 tok/s | 提示词 tok/s | 运行/排队(容量) | TTFT P95 | ITL P95 | 累计抢占 | 采集ms |');
    lines.push('| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
    for (const n of nodes) {
      const pt = n.latest;
      lines.push(
        `| ${n.name} | ${n.modelName} | ${n.status} | ${n.alertLevel} | ${pt ? pt.kvCachePct.toFixed(1) + '%' : '--'} | ${pt ? pt.genTokPerSec.toFixed(0) : '--'} | ${pt ? pt.promptTokPerSec.toFixed(0) : '--'} | ${pt ? `${Math.round(pt.running)}/${Math.round(pt.waiting)}(${Math.round(pt.waitingCapacity)})` : '--'} | ${formatMs(pt?.ttftP95Ms)} | ${formatMs(pt?.itlP95Ms)} | ${pt ? Math.round(pt.totalPreemptions) : 0} | ${n.scrapeDurationMs} |`,
      );
    }
  }

  lines.push('');
  lines.push(`## ${isCluster || (summary?.hasSpecDecode && spec?.enabled) ? '3' : '2'}. 该时段抢占事件明细`);
  lines.push('');
  if (preemptions.length === 0) {
    lines.push('该时段内无抢占事件。');
  } else {
    const shown = preemptions.slice(-20);
    if (preemptions.length > 20) {
      lines.push(`共记录 ${preemptions.length} 次抢占事件，以下展示最近 20 条：`);
      lines.push('');
    }
    lines.push('| 时间 | 节点 | 新增(+Δ) | 当时 KV% | 累计抢占 |');
    lines.push('| --- | --- | ---: | ---: | ---: |');
    for (const ev of shown) {
      lines.push(`| ${fmtBucketTime(ev.ts, stepCfg.includeDate)} | ${ev.nodeName} | +${Math.round(ev.delta)} | ${ev.kvCachePct.toFixed(1)}% | ${Math.round(ev.total)} |`);
    }
  }

  const trajSection = isCluster || (summary?.hasSpecDecode && spec?.enabled) ? '4' : '3';
  const bucketRows = bucketPoints(points, stepCfg.stepMs, stepCfg.includeDate);
  lines.push('');
  lines.push(`## ${trajSection}. 时序采样轨迹（${stepCfg.label}聚合步长）`);
  lines.push('');
  if (bucketRows.length === 0) {
    lines.push('暂无采样数据。');
  } else {
    lines.push(`| 时间(${stepCfg.label}) | 生成tok/s | 提示词tok/s | KV%(均/峰) | 运行/排队(cap) | 缓存命中% | TTFT P50/P95 | ITL P50/P95 | 抢占+Δ |`);
    lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
    lines.push(...bucketRows);
  }

  return lines.join('\n');
}

export function formatFiveMinuteReport(
  snapshot: SnapshotResponse,
  opts?: { appVersion?: string; mockMode?: boolean },
): string {
  return formatMetricsReport(snapshot, opts);
}

export async function copyTextToClipboard(text: string): Promise<void> {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Fallback to execCommand below
    }
  }

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.top = '-9999px';
  textarea.style.left = '-9999px';
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  const ok = document.execCommand('copy');
  document.body.removeChild(textarea);
  if (!ok) {
    throw new Error('Clipboard copy failed');
  }
}

export function buildFallbackFiveMinuteSnapshot(
  nodeId: string,
  summary: NodeSummary | null,
  points: MetricPoint[],
  preemptions: PreemptionEvent[],
  nodes: NodeSummary[],
): SnapshotResponse {
  const latestTs = points.length > 0 ? points[points.length - 1].ts : Date.now();
  const cutoff = latestTs - 300_000;
  return {
    nodeId,
    range: '5m',
    summary: summary ?? {
      id: nodeId,
      name: nodeId,
      url: '',
      modelName: 'unknown',
      status: 'OFFLINE',
      scrapeDurationMs: 0,
      uptimeSec: 0,
      hasSpecDecode: false,
      dynamic: false,
      alertLevel: 'normal',
      totalGenTokens: 0,
      totalPromptTokens: 0,
      latest: null,
    },
    points: points.filter((p) => p.ts >= cutoff),
    preemptions: preemptions.filter((e) => e.ts >= cutoff),
    nodes,
  };
}
