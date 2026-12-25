import { useEffect, useState, type FormEvent } from 'react';
import { SlidersHorizontal, X, Zap } from 'lucide-react';
import type { ScrapeSettings } from '../types';

interface ScrapeSettingsModalProps {
  open: boolean;
  onClose: () => void;
  current: ScrapeSettings | null | undefined;
  onSave: (next: ScrapeSettings) => Promise<void>;
}

const ACTIVE_PRESETS = [
  { label: '0.5s', ms: 500 },
  { label: '1s', ms: 1000 },
  { label: '2s', ms: 2000 },
  { label: '5s', ms: 5000 },
];

const IDLE_PRESETS = [
  { label: '5s', ms: 5000 },
  { label: '10s', ms: 10000 },
  { label: '15s', ms: 15000 },
  { label: '30s', ms: 30000 },
  { label: '60s', ms: 60000 },
];

const IDLE_AFTER_PRESETS = [
  { label: '15s', sec: 15 },
  { label: '30s', sec: 30 },
  { label: '60s', sec: 60 },
  { label: '120s', sec: 120 },
];

export function ScrapeSettingsModal({ open, onClose, current, onSave }: ScrapeSettingsModalProps) {
  const [intervalMs, setIntervalMs] = useState(1000);
  const [adaptive, setAdaptive] = useState(true);
  const [idleIntervalMs, setIdleIntervalMs] = useState(10000);
  const [idleAfterSec, setIdleAfterSec] = useState(30);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setIntervalMs(current?.intervalMs ?? 1000);
    setAdaptive(current?.adaptive ?? true);
    setIdleIntervalMs(current?.idleIntervalMs ?? 10000);
    setIdleAfterSec(current?.idleAfterSec ?? 30);
    setError('');
  }, [open, current]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (intervalMs < 200 || intervalMs > 60000) {
      setError('活跃采集间隔需在 200ms ~ 60000ms 之间');
      return;
    }
    const clampedIdleMs = Math.max(intervalMs, idleIntervalMs);
    if (clampedIdleMs > 60000) {
      setError('空闲降频间隔不能超过 60000ms (60s)');
      return;
    }
    if (idleAfterSec < 5 || idleAfterSec > 600) {
      setError('空闲判定时长需在 5s ~ 600s 之间');
      return;
    }

    setSubmitting(true);
    try {
      await onSave({
        intervalMs: Math.round(intervalMs),
        adaptive,
        idleIntervalMs: Math.round(clampedIdleMs),
        idleAfterSec: Math.round(idleAfterSec),
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存采集配置失败');
    } finally {
      setSubmitting(false);
    }
  };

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
              <SlidersHorizontal className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-[#F5F5F7] tracking-tight">
                /metrics 采集频率与自适应策略
              </h2>
              <p className="text-[11px] text-white/42">实时热更新生效，有挂载 --data-dir 时自动持久化保存</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭采集设置"
            className="p-1.5 rounded-xl bg-white/[0.05] hover:bg-white/[0.11] text-white/60 hover:text-[#F5F5F7] border border-white/[0.06] transition-colors cursor-pointer select-none"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* 活跃采集间隔 */}
          <div className="apple-subcard p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-xs font-medium text-[#F5F5F7]">活跃采集间隔</div>
                <div className="text-[11px] text-white/42">检测到运行中/排队请求或新增 Token 时的请求频率</div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <input
                  type="number"
                  min={200}
                  max={60000}
                  step={100}
                  value={intervalMs}
                  onChange={(e) => setIntervalMs(Number(e.target.value))}
                  aria-label="活跃采集间隔毫秒"
                  className="modal-input w-20 px-2.5 py-1 rounded-lg text-xs text-right text-[#F5F5F7] tabular-nums"
                />
                <span className="text-[11px] text-white/45">ms</span>
              </div>
            </div>
            <div className="flex items-center gap-1.5 flex-wrap select-none">
              {ACTIVE_PRESETS.map((p) => (
                <button
                  key={p.ms}
                  type="button"
                  onClick={() => setIntervalMs(p.ms)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-all cursor-pointer ${
                    intervalMs === p.ms
                      ? 'bg-[#0A84FF]/22 border-[#0A84FF]/45 text-[#64D2FF]'
                      : 'bg-white/[0.04] border-white/[0.07] text-white/60 hover:bg-white/[0.09] hover:text-white/90'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          {/* 自适应降频开关 */}
          <div className="apple-subcard p-3.5 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-start gap-2">
                <Zap className={`w-4 h-4 mt-0.5 shrink-0 ${adaptive ? 'text-[#5AC8FA]' : 'text-white/30'}`} />
                <div>
                  <div className="text-xs font-medium text-[#F5F5F7]">无有效请求时自动降频</div>
                  <div className="text-[11px] text-white/42">
                    节点连续空闲后自动放慢 `/metrics` 轮询；一旦有请求或 Token 增量立即恢复活跃间隔
                  </div>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={adaptive}
                onClick={() => setAdaptive((v) => !v)}
                className={`relative w-10 h-5.5 rounded-full transition-colors cursor-pointer shrink-0 select-none ${
                  adaptive
                    ? 'bg-[#30D158] shadow-[0_0_12px_-2px_rgba(48,209,88,0.6)]'
                    : 'bg-white/15'
                }`}
              >
                <span
                  className={`absolute top-0.5 left-0.5 w-4.5 h-4.5 rounded-full bg-white shadow transition-transform ${
                    adaptive ? 'translate-x-4.5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            {adaptive && (
              <div className="pt-2.5 border-t border-white/[0.07] space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-white/75">空闲降频间隔</span>
                  <div className="flex items-center gap-1.5 select-none">
                    {IDLE_PRESETS.map((p) => (
                      <button
                        key={p.ms}
                        type="button"
                        onClick={() => setIdleIntervalMs(Math.max(intervalMs, p.ms))}
                        className={`px-2 py-1 rounded-lg text-[11px] font-medium border transition-all cursor-pointer ${
                          idleIntervalMs === p.ms
                            ? 'bg-[#5AC8FA]/20 border-[#5AC8FA]/40 text-[#64D2FF]'
                            : 'bg-white/[0.04] border-white/[0.07] text-white/60 hover:bg-white/[0.09] hover:text-white/90'
                        }`}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-white/75">连续空闲判定阈值</span>
                  <div className="flex items-center gap-1.5 select-none">
                    {IDLE_AFTER_PRESETS.map((p) => (
                      <button
                        key={p.sec}
                        type="button"
                        onClick={() => setIdleAfterSec(p.sec)}
                        className={`px-2 py-1 rounded-lg text-[11px] font-medium border transition-all cursor-pointer ${
                          idleAfterSec === p.sec
                            ? 'bg-[#5AC8FA]/20 border-[#5AC8FA]/40 text-[#64D2FF]'
                            : 'bg-white/[0.04] border-white/[0.07] text-white/60 hover:bg-white/[0.09] hover:text-white/90'
                        }`}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>

          {error && (
            <div className="px-3.5 py-2 rounded-xl bg-[#FF453A]/14 border border-[#FF453A]/35 text-xs text-[#FF6961]">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2 border-t border-white/[0.08] select-none">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-xl text-xs font-medium text-white/65 hover:text-[#F5F5F7] hover:bg-white/[0.08] transition-colors cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="btn-primary-glass px-4 py-1.5 rounded-xl text-xs font-semibold text-white disabled:opacity-50 cursor-pointer"
            >
              {submitting ? '应用中...' : '应用配置'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
