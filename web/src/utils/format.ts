export const CHART_FONT_FAMILY =
  '"Inter", -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI Variable Text", "Segoe UI", "HarmonyOS Sans SC", "MiSans", "PingFang SC", "Microsoft YaHei UI", sans-serif';

export const CHART_DISPLAY_FONT_FAMILY =
  '"Inter", "SF Pro Display", "Segoe UI Variable Display", -apple-system, BlinkMacSystemFont, "Segoe UI", "HarmonyOS Sans SC", "PingFang SC", sans-serif';

export function formatRate(val: number | undefined | null): string {
  if (val === undefined || val === null || Number.isNaN(val)) return '--';
  if (val >= 1000) return val.toLocaleString('en-US', { maximumFractionDigits: 0 });
  if (val >= 100) return val.toFixed(0);
  return val.toFixed(1);
}

export function formatCompact(val: number | undefined | null): string {
  if (val === undefined || val === null || Number.isNaN(val)) return '0';
  if (val >= 1_000_000_000) return `${(val / 1_000_000_000).toFixed(2)}B`;
  if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(2)}M`;
  if (val >= 1_000) return `${(val / 1_000).toFixed(1)}K`;
  return Math.round(val).toString();
}

export function formatMs(val: number | null | undefined): string {
  if (val === null || val === undefined || Number.isNaN(val)) return '--';
  if (val >= 1000) return `${(val / 1000).toFixed(2)}s`;
  if (val >= 100) return `${val.toFixed(0)}ms`;
  return `${val.toFixed(1)}ms`;
}

export function formatUptime(sec: number): string {
  if (!sec || sec <= 0) return '00时 00分 00秒';
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  const pad = (n: number) => n.toString().padStart(2, '0');
  if (d > 0) return `${d}天 ${pad(h)}时 ${pad(m)}分`;
  return `${pad(h)}时 ${pad(m)}分 ${pad(s)}秒`;
}

export function formatAgo(tsMs: number | undefined, nowMs: number): string {
  if (!tsMs || tsMs <= 0) return '暂无';
  const diffSec = Math.max(0, Math.floor((nowMs - tsMs) / 1000));
  if (diffSec < 60) return `${diffSec}秒前`;
  const min = Math.floor(diffSec / 60);
  const sec = diffSec % 60;
  if (min < 60) return `${min}分${sec}秒前`;
  const hr = Math.floor(min / 60);
  return `${hr}小时${min % 60}分前`;
}

export function formatTimeClock(tsMs: number, withSeconds = true): string {
  const d = new Date(tsMs);
  const pad = (n: number) => n.toString().padStart(2, '0');
  if (!withSeconds) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function formatTimeAxis(tsMs: number, spanMs: number): string {
  const d = new Date(tsMs);
  const pad = (n: number) => n.toString().padStart(2, '0');
  if (spanMs <= 20 * 60_000) {
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }
  if (spanMs <= 26 * 3600_000) {
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatBytes(bytes: number | undefined): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

export function formatRetentionLabel(sec: number | undefined): string {
  if (!sec || sec <= 0) return '1 天';
  const hours = Math.round(sec / 3600);
  if (hours >= 24 && hours % 24 === 0) return `${hours / 24} 天`;
  return `${hours} 小时`;
}

export function formatModelDisplay(raw?: string): string {
  if (!raw || raw === 'unknown') return '等待采集...';
  if (raw === 'Multi-Node Cluster') return '多节点集群';
  const match = raw.match(/^(\d+)\s+Models Active$/);
  if (match) return `已加载 ${match[1]} 个模型`;
  return raw;
}

export function kvThresholdColor(pct: number): string {
  if (pct >= 85) return '#FF453A'; // Apple System Red
  if (pct >= 70) return '#FF9F0A'; // Apple System Orange
  return '#30D158'; // Apple System Green
}

export function kvThresholdTextClass(pct: number): string {
  if (pct >= 85) return 'text-[#FF453A]';
  if (pct >= 70) return 'text-[#FF9F0A]';
  return 'text-[#30D158]';
}

export function kvStatusLabel(pct: number): string {
  if (pct >= 85) return '显存高危';
  if (pct >= 70) return '水位偏高';
  return '显存平稳';
}

export function formatQps(val: number | undefined | null): string {
  if (val === undefined || val === null || Number.isNaN(val)) return '--';
  if (val >= 100) return val.toFixed(0);
  if (val >= 10) return val.toFixed(1);
  return val.toFixed(2);
}

/** Converts requests-per-second (QPS) to requests-per-minute (RPM) string for main dashboard display. */
export function formatRpm(qps: number | undefined | null): string {
  if (qps === undefined || qps === null || Number.isNaN(qps)) return '--';
  const rpm = Math.max(0, qps * 60);
  if (rpm >= 100) return Math.round(rpm).toString();
  if (rpm >= 10) return rpm.toFixed(1);
  return rpm.toFixed(1);
}

/** Estimates per-user output token speed (tok/s/req) from TPOT P50, ITL P50, or genTokPerSec/running. */
export function computeSingleUserSpeed(
  pt:
    | {
        tpotP50Ms?: number | null;
        itlP50Ms?: number | null;
        genTokPerSec?: number;
        running?: number;
      }
    | null
    | undefined,
): number | null {
  if (!pt) return null;
  if (pt.tpotP50Ms !== null && pt.tpotP50Ms !== undefined && pt.tpotP50Ms > 0) {
    return 1000 / pt.tpotP50Ms;
  }
  if (pt.itlP50Ms !== null && pt.itlP50Ms !== undefined && pt.itlP50Ms > 0) {
    return 1000 / pt.itlP50Ms;
  }
  if (pt.running && pt.running > 0 && pt.genTokPerSec && pt.genTokPerSec > 0) {
    return pt.genTokPerSec / pt.running;
  }
  return null;
}

export function formatBytesPerSec(bytesPerSec: number | undefined | null): string {
  if (bytesPerSec === undefined || bytesPerSec === null || Number.isNaN(bytesPerSec) || bytesPerSec <= 0) {
    return '0 B/s';
  }
  if (bytesPerSec >= 1024 * 1024 * 1024) return `${(bytesPerSec / (1024 * 1024 * 1024)).toFixed(2)} GB/s`;
  if (bytesPerSec >= 1024 * 1024) return `${(bytesPerSec / (1024 * 1024)).toFixed(2)} MB/s`;
  if (bytesPerSec >= 1024) return `${(bytesPerSec / 1024).toFixed(1)} KB/s`;
  return `${Math.round(bytesPerSec)} B/s`;
}

export function formatSleepState(state?: string): string {
  switch (state) {
    case 'awake':
      return '运行中';
    case 'sleep_l1':
      return '休眠 L1 (权重卸载)';
    case 'sleep_l2':
      return '休眠 L2 (全量释放)';
    case 'sleeping':
      return '休眠中';
    default:
      return '未知';
  }
}
