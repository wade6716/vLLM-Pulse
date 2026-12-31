import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AlertCircle, KeyRound, Pencil, Plus, Server, Trash2, X } from 'lucide-react';
import type { NodeSummary } from '../types';

interface AddNodeModalProps {
  open: boolean;
  editingNodeId: string | null;
  onClose: () => void;
  nodes: NodeSummary[];
  onAdd: (payload: { name: string; url: string; headers?: Record<string, string> }) => Promise<NodeSummary>;
  onUpdate: (
    id: string,
    payload: { name: string; url: string; headers?: Record<string, string>; clearAuth?: boolean },
  ) => Promise<NodeSummary>;
  onDelete: (id: string) => Promise<void>;
}

export function AddNodeModal({
  open,
  editingNodeId,
  onClose,
  nodes,
  onAdd,
  onUpdate,
  onDelete,
}: AddNodeModalProps) {
  const [targetId, setTargetId] = useState<string | null>(editingNodeId);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [authHeader, setAuthHeader] = useState('');
  const [clearAuth, setClearAuth] = useState(false);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;

  useEffect(() => {
    if (!open) return;
    setTargetId(editingNodeId);
  }, [open, editingNodeId]);

  useEffect(() => {
    if (!open) return;
    setError('');
    setAuthHeader('');
    setClearAuth(false);
    if (targetId) {
      const target = nodesRef.current.find((n) => n.id === targetId);
      if (target) {
        setName(target.name);
        setUrl(target.url);
        return;
      }
    }
    setName('');
    setUrl('');
  }, [open, targetId]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const editingNode = targetId ? nodes.find((n) => n.id === targetId) ?? null : null;
  const isEditing = editingNode !== null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const trimmedAuth = authHeader.trim();
      const headers: Record<string, string> = {};
      if (trimmedAuth) {
        headers.Authorization = trimmedAuth;
      }

      if (isEditing && editingNode) {
        await onUpdate(editingNode.id, {
          name: name.trim(),
          url: url.trim(),
          headers,
          clearAuth: clearAuth && !trimmedAuth,
        });
      } else {
        await onAdd({ name: name.trim(), url: url.trim(), headers });
      }
      setName('');
      setUrl('');
      setAuthHeader('');
      setClearAuth(false);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : isEditing ? '更新节点配置失败' : '添加节点失败');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteClick = async (id: string) => {
    setError('');
    try {
      await onDelete(id);
      if (targetId === id) {
        setTargetId(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '移除节点失败');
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
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-[#0A84FF]/16 border border-[#0A84FF]/32 flex items-center justify-center text-[#64D2FF] shrink-0">
              {isEditing ? <Pencil className="w-4 h-4" /> : <Server className="w-4 h-4" />}
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-[#F5F5F7] tracking-tight truncate">
                {isEditing ? '编辑监控节点连接' : '添加监控节点连接'}
              </h2>
              <p className="text-[11px] text-white/42 truncate">
                {isEditing
                  ? '修改后立即重连生效，自动保留历史趋势数据'
                  : '无需重启服务，立即接入远端 /metrics 端点'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0 select-none">
            {isEditing && (
              <button
                type="button"
                onClick={() => setTargetId(null)}
                className="flex items-center gap-1 px-2.5 py-1 rounded-xl bg-white/[0.05] hover:bg-white/[0.11] text-[11px] font-medium text-[#64D2FF] border border-white/[0.08] transition-colors cursor-pointer"
              >
                <Plus className="w-3 h-3" />
                <span>切换为新增</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭弹窗"
              className="p-1.5 rounded-xl bg-white/[0.05] hover:bg-white/[0.11] text-white/60 hover:text-[#F5F5F7] border border-white/[0.06] transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {isEditing && editingNode.status === 'OFFLINE' && editingNode.lastError && (
          <div className="mb-3 px-3 py-2 rounded-xl bg-[#FF453A]/12 border border-[#FF453A]/30 flex items-start gap-2 text-[11px] text-[#FF8A80]">
            <AlertCircle className="w-3.5 h-3.5 text-[#FF453A] shrink-0 mt-0.5" />
            <span className="break-all">当前连接异常：{editingNode.lastError}</span>
          </div>
        )}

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
              className="modal-input w-full px-3.5 py-2 rounded-xl text-xs text-[#F5F5F7] placeholder:text-white/25 mono-nums"
            />
          </div>

          <div>
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <label className="text-[11px] font-medium text-white/60">
                Authorization 请求头（可选）
              </label>
              {isEditing && editingNode.hasAuth && (
                <div className="flex items-center gap-1.5 select-none">
                  <span
                    className={`px-1.5 py-0.5 rounded-md text-[10px] font-medium leading-none ${
                      clearAuth
                        ? 'bg-[#FF9F0A]/18 text-[#FFB340] border border-[#FF9F0A]/35'
                        : 'bg-[#30D158]/15 text-[#30D158] border border-[#30D158]/30'
                    }`}
                  >
                    {clearAuth ? '保存后将清除' : '已配置鉴权'}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setClearAuth((prev) => !prev);
                      if (!clearAuth) setAuthHeader('');
                    }}
                    className="text-[10.5px] font-medium text-white/55 hover:text-[#FF6961] transition-colors cursor-pointer"
                  >
                    {clearAuth ? '撤销清除' : '清除鉴权'}
                  </button>
                </div>
              )}
            </div>
            <input
              type="text"
              value={authHeader}
              onChange={(e) => {
                setAuthHeader(e.target.value);
                if (e.target.value.trim()) {
                  setClearAuth(false);
                }
              }}
              placeholder={
                isEditing && editingNode.hasAuth
                  ? clearAuth
                    ? '保存后将移除已有 Authorization 请求头'
                    : '已配置（留空保持原鉴权头不变，输入新值将覆盖）'
                  : 'Bearer <token>'
              }
              className="modal-input w-full px-3.5 py-2 rounded-xl text-xs text-[#F5F5F7] placeholder:text-white/28"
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
              {submitting
                ? isEditing
                  ? '保存并重连...'
                  : '连接中...'
                : isEditing
                  ? '保存修改'
                  : '添加节点'}
            </button>
          </div>
        </form>

        {nodes.length > 0 && (
          <div className="mt-4 pt-3.5 border-t border-white/[0.08]">
            <div className="flex items-center justify-between text-[11px] font-medium text-white/45 mb-2">
              <span>已配置的监控节点 ({nodes.length})</span>
              <span className="text-[10px] text-white/35">点击编辑可修改名称、地址或鉴权头</span>
            </div>
            <div className="space-y-1.5 max-h-44 overflow-y-auto noc-inner-scroll pr-0.5">
              {nodes.map((n) => {
                const isSelectedEdit = targetId === n.id;
                const isOnline = n.status === 'ONLINE';
                return (
                  <div
                    key={n.id}
                    className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl border transition-all ${
                      isSelectedEdit
                        ? 'bg-[#0A84FF]/14 border-[#0A84FF]/40'
                        : 'apple-subcard hover:border-white/[0.11]'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                            isOnline ? 'bg-[#30D158]' : 'bg-[#FF453A]'
                          }`}
                        />
                        <span className="text-xs font-medium text-[#F5F5F7] truncate">{n.name}</span>
                        <span
                          className={`px-1.5 py-0.5 rounded-md text-[9.5px] font-medium leading-none shrink-0 ${
                            n.dynamic
                              ? 'bg-[#0A84FF]/16 text-[#64D2FF]'
                              : 'bg-white/[0.06] text-white/48'
                          }`}
                        >
                          {n.dynamic ? '临时' : '配置'}
                        </span>
                        {n.hasAuth && (
                          <span title="已配置 Authorization 请求头" className="text-[#30D158]/80 shrink-0">
                            <KeyRound className="w-3 h-3" />
                          </span>
                        )}
                      </div>
                      <div
                        className="text-[10.5px] mono-nums text-white/38 truncate mt-0.5 pl-3"
                        title={n.url}
                      >
                        {n.url}
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0 select-none">
                      <button
                        type="button"
                        onClick={() => setTargetId(n.id)}
                        title={`编辑 ${n.name} 连接配置`}
                        aria-label={`编辑 ${n.name} 连接配置`}
                        className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                          isSelectedEdit
                            ? 'bg-[#0A84FF]/24 text-[#64D2FF]'
                            : 'text-white/50 hover:text-[#64D2FF] hover:bg-white/[0.08]'
                        }`}
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      {n.dynamic && (
                        <button
                          type="button"
                          onClick={() => void handleDeleteClick(n.id)}
                          className="p-1.5 rounded-lg text-white/45 hover:text-[#FF453A] hover:bg-[#FF453A]/12 transition-colors cursor-pointer"
                          title="移除临时节点"
                          aria-label={`移除 ${n.name}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
