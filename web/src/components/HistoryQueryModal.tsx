import { Calendar, Check, Copy, Database, Loader2, RotateCcw, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { CustomTimeRange, RuntimeInfo, SnapshotResponse } from '../types';
import { copyTextToClipboard, formatMetricsReport } from '../utils/exportMetrics';
import { formatBytes, formatRetentionLabel } from '../utils/format';

interface HistoryQueryModalProps {
  open: boolean;
  onClose: () => void;
  activeNodeId: string;
  activeNodeLabel: string;
  currentCustomRange: CustomTimeRange | null;
  runtimeInfo: RuntimeInfo | null;
  appVersion: string;
  mockMode: boolean;
  onApplyRange: (r: CustomTimeRange) => void;
  onResetLive: () => void;
}

const PRESETS: ReadonlyArray<{ label: string; ms: number }> = [
  { label: '近30分钟', ms: 30 * 60_000 },
  { label: '近2小时', ms: 2 * 3600_000 },
  { label: '近12小时', ms: 12 * 3600_000 },
  { label: '近24小时', ms: 24 * 3600_000 },
  { label: '近3天', ms: 3 * 86_400_000 },
  { label: '近7天', ms: 7 * 86_400_000 },
];

const MAX_QUERY_MS = 7 * 86_400_000;

function toLocalDateTimeInput(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function HistoryQueryModal({
  open,
  onClose,
  activeNodeId,
  activeNodeLabel,
  currentCustomRange,
  runtimeInfo,
  appVersion,
  mockMode,
  onApplyRange,
  onResetLive,
}: HistoryQueryModalProps) {
  const [fromInput, setFromInput] = useState('');
  const [toInput, setToInput] = useState('');
  const [error, setError] = useState('');
  const [copyState, setCopyState] = useState<'idle' | 'copying' | 'copied' | 'error'>('idle');

  useEffect(() => {
    if (!open) return;
    const now = Date.now();
    const fromMs = currentCustomRange?.fromMs ?? now - 2 * 3600_000;
    const toMs = currentCustomRange?.toMs ?? now;
    setFromInput(toLocalDateTimeInput(fromMs));
    setToInput(toLocalDateTimeInput(toMs));
    setError('');
    setCopyState('idle');
  }, [open, currentCustomRange]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const parseInputs = (): CustomTimeRange | null => {
    const fromMs = new Date(fromInput).getTime();
    const toMs = new Date(toInput).getTime();
    if (Number.isNaN(fromMs) || Number.isNaN(toMs)) {
      setError('请选择有效的开始与结束时间');
      return null;
    }
    if (toMs <= fromMs) {
      setError('结束时间必须晚于开始时间');
      return null;
    }
    if (toMs - fromMs > MAX_QUERY_MS + 60_000) {
      setError('单次历史查询跨度最长支持 7 天');
      return null;
    }
    setError('');
    return { fromMs, toMs };
  };

  const applyPreset = (ms: number) => {
    const now = Date.now();
    setFromInput(toLocalDateTimeInput(now - ms));
    setToInput(toLocalDateTimeInput(now));
    setError('');
  };

  const handleApply = () => {
    const parsed = parseInputs();
    if (!parsed) return;
    onApplyRange(parsed);
    onClose();
  };

  const handleCopyRange = async () => {
    const parsed = parseInputs();
    if (!parsed) return;
    setCopyState('copying');
    try {
      const res = await fetch(
        `/api/snapshot?node=${encodeURIComponent(activeNodeId)}&from=${parsed.fromMs}&to=${parsed.toMs}`,
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || '查询历史指标失败');
      }
      const snap = (await res.json()) as SnapshotResponse;
      const md = formatMetricsReport(snap, {
        appVersion,
        mockMode,
        titleOverride: '# vLLM-Pulse 历史区间指标快照',
      });
      await copyTextToClipboard(md);
      setCopyState('copied');
      window.setTimeout(() => setCopyState('idle'), 2200);
    } catch (err) {
      setError(err instanceof Error ? err.message : '复制失败');
      setCopyState('error');
    }
  };

  const storage = runtimeInfo?.storage;
  const scrapeSec = runtimeInfo
    ? `${(runtimeInfo.scrapeIntervalMs / 1000).toFixed(runtimeInfo.scrapeIntervalMs % 1000 === 0 ? 0 : 1)}s`
    : '1s';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center modal-backdrop p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div role="dialog" aria-modal="true" className="modal-panel w-full max-w-lg p-5">
        <div className="flex items-center justify-between gap-3 mb-4">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-[#0A84FF]/16 border border-[#0A84FF]/32 flex items-center justify-center text-[#64D2FF] shrink-0">
              <Calendar className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-[#F5F5F7] tracking-tight">
                历史时间范围查询与导出
              </h2>
              <p className="text-[11px] text-white/42">回放历史波形并支持一键导出 Markdown 诊断报告</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭历史查询弹窗"
            className="p-1.5 rounded-xl bg-white/[0.05] hover:bg-white/[0.11] text-white/60 hover:text-[#F5F5F7] border border-white/[0.06] transition-colors cursor-pointer select-none"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* 存储与频率状态栏 */}
        <div className="apple-subcard px-3.5 py-2.5 mb-3.5 flex items-center justify-between gap-3 text-[11px]">
          <div className="flex items-center gap-2 min-w-0">
            <Database
              className={`w-3.5 h-3.5 shrink-0 ${storage?.enabled ? 'text-[#30D158]' : 'text-white/40'}`}
            />
            <span className="text-white/70 truncate">
              对象：<strong className="text-[#F5F5F7] font-medium">{activeNodeLabel}</strong>
            </span>
          </div>
          <div className="flex items-center gap-2 text-white/50 shrink-0 tabular-nums">
            <span>采集 {scrapeSec}</span>
            <span>·</span>
            <span>保存 {formatRetentionLabel(runtimeInfo?.retentionSec)}</span>
            {storage?.enabled && (
              <>
                <span>·</span>
                <span className="text-[#30D158]">{formatBytes(storage.diskUsageBytes)}</span>
              </>
            )}
          </div>
        </div>

        {/* 快捷时段 */}
        <div className="mb-3.5 select-none">
          <div className="text-[11px] font-medium text-white/50 mb-1.5">快捷时间段</div>
          <div className="grid grid-cols-3 gap-1.5">
            {PRESETS.map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => applyPreset(p.ms)}
                className="px-2.5 py-1.5 rounded-xl bg-white/[0.045] hover:bg-[#0A84FF]/14 border border-white/[0.07] hover:border-[#0A84FF]/35 text-xs text-white/80 hover:text-[#64D2FF] transition-all cursor-pointer"
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        {/* 自定义起止时间 */}
        <div className="grid grid-cols-2 gap-3 mb-3">
          <div>
            <label className="block text-[11px] font-medium text-white/55 mb-1">开始时间</label>
            <input
              type="datetime-local"
              value={fromInput}
              onChange={(e) => setFromInput(e.target.value)}
              className="modal-input w-full px-3 py-2 rounded-xl text-xs text-[#F5F5F7] tabular-nums [color-scheme:dark]"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-white/55 mb-1">结束时间</label>
            <input
              type="datetime-local"
              value={toInput}
              onChange={(e) => setToInput(e.target.value)}
              className="modal-input w-full px-3 py-2 rounded-xl text-xs text-[#F5F5F7] tabular-nums [color-scheme:dark]"
            />
          </div>
        </div>

        {!storage?.enabled && (
          <div className="mb-3 px-3 py-2 rounded-xl bg-[#FF9F0A]/10 border border-[#FF9F0A]/25 text-[11px] text-[#FFB340]">
            当前未启用磁盘持久化（仅内存保存）；重启或重建容器时请配置{' '}
            <code className="mono-nums">--data-dir</code> 或挂载 Docker{' '}
            <code className="mono-nums">/data</code> 卷。
          </div>
        )}

        {error && (
          <div className="mb-3 px-3 py-2 rounded-xl bg-[#FF453A]/14 border border-[#FF453A]/35 text-xs text-[#FF6961]">
            {error}
          </div>
        )}

        <div className="flex items-center justify-between gap-2 pt-3 border-t border-white/[0.08] select-none">
          <div>
            {currentCustomRange && (
              <button
                type="button"
                onClick={() => {
                  onResetLive();
                  onClose();
                }}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium text-white/70 hover:text-[#F5F5F7] hover:bg-white/[0.08] transition-colors cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>返回实时</span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleCopyRange}
              disabled={copyState === 'copying'}
              className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-medium border transition-colors cursor-pointer ${
                copyState === 'copied'
                  ? 'bg-[#30D158]/20 text-[#30D158] border-[#30D158]/40'
                  : 'bg-white/[0.06] hover:bg-white/[0.11] text-[#F5F5F7] border-white/[0.1]'
              }`}
            >
              {copyState === 'copying' ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>整理中</span>
                </>
              ) : copyState === 'copied' ? (
                <>
                  <Check className="w-3.5 h-3.5 text-[#30D158]" />
                  <span>已复制</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>一键复制该时段</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleApply}
              className="btn-primary-glass px-4 py-1.5 rounded-xl text-xs font-semibold text-white cursor-pointer"
            >
              应用查询
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
