import { useEffect, useState, type FormEvent } from 'react';
import { Server, Trash2, X } from 'lucide-react';
import type { NodeSummary } from '../types';

interface AddNodeModalProps {
  open: boolean;
  onClose: () => void;
  nodes: NodeSummary[];
  onAdd: (payload: { name: string; url: string; headers?: Record<string, string> }) => Promise<NodeSummary>;
  onDelete: (id: string) => Promise<void>;
}

export function AddNodeModal({ open, onClose, nodes, onAdd, onDelete }: AddNodeModalProps) {
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [authHeader, setAuthHeader] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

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
    setSubmitting(true);
    try {
      const headers: Record<string, string> = {};
      if (authHeader.trim()) {
        headers.Authorization = authHeader.trim();
      }
      await onAdd({ name: name.trim(), url: url.trim(), headers });
      setName('');
      setUrl('');
      setAuthHeader('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '添加节点失败');
    } finally {
      setSubmitting(false);
    }
  };

  const dynamicNodes = nodes.filter((n) => n.dynamic);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center modal-backdrop p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div role="dialog" aria-modal="true" className="modal-panel w-full max-w-md p-5">
        <div className="flex items-center justify-between gap-3 mb-4">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-[#0A84FF]/16 border border-[#0A84FF]/32 flex items-center justify-center text-[#64D2FF] shrink-0">
              <Server className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-[#F5F5F7] tracking-tight">添加临时 vLLM 监控节点</h2>
              <p className="text-[11px] text-white/42">无需重启服务，立即接入远端 /metrics 端点</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭弹窗"
            className="p-1.5 rounded-xl bg-white/[0.05] hover:bg-white/[0.11] text-white/60 hover:text-[#F5F5F7] border border-white/[0.06] transition-colors cursor-pointer select-none"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label className="block text-[11px] font-medium text-white/60 mb-1.5">节点别名（可选）</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：gpu-h100-canary"
              className="modal-input w-full px-3.5 py-2 rounded-xl text-xs text-[#F5F5F7] placeholder:text-white/25"
            />
          </div>

          <div>
            <label className="block text-[11px] font-medium text-white/60 mb-1.5">Metrics 地址 *</label>
            <input
              type="url"
              required
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="http://10.0.1.12:11435/metrics"
              className="modal-input w-full px-3.5 py-2 rounded-xl text-xs text-[#F5F5F7] placeholder:text-white/25"
            />
          </div>

          <div>
            <label className="block text-[11px] font-medium text-white/60 mb-1.5">
              Authorization 请求头（可选）
            </label>
            <input
              type="text"
              value={authHeader}
              onChange={(e) => setAuthHeader(e.target.value)}
              placeholder="Bearer <token>"
              className="modal-input w-full px-3.5 py-2 rounded-xl text-xs text-[#F5F5F7] placeholder:text-white/25"
            />
          </div>

          {error && (
            <div className="px-3.5 py-2 rounded-xl bg-[#FF453A]/14 border border-[#FF453A]/35 text-xs text-[#FF6961]">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2 select-none">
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
              {submitting ? '连接中...' : '添加节点'}
            </button>
          </div>
        </form>

        {dynamicNodes.length > 0 && (
          <div className="mt-4 pt-3.5 border-t border-white/[0.08]">
            <div className="text-[11px] font-medium text-white/45 mb-2">已添加的临时节点</div>
            <div className="space-y-1.5 max-h-32 overflow-y-auto noc-inner-scroll">
              {dynamicNodes.map((n) => (
                <div
                  key={n.id}
                  className="apple-subcard flex items-center justify-between px-3 py-1.5 text-xs"
                >
                  <span className="truncate text-[#F5F5F7]">{n.name}</span>
                  <button
                    type="button"
                    onClick={() => void onDelete(n.id)}
                    className="p-1 text-white/45 hover:text-[#FF453A] transition-colors cursor-pointer"
                    title="移除节点"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
