import { Check, ChevronDown, Layers, Pencil, Plus, Sparkles } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { NodeSummary } from '../types';
import { formatModelDisplay, formatRate, kvThresholdColor, kvThresholdTextClass } from '../utils/format';

interface NodeSelectorProps {
  nodes: NodeSummary[];
  activeNodeId: string;
  onSelectNode: (id: string) => void;
  mockMode: boolean;
  onOpenAddNode: () => void;
  onEditNode: (nodeId: string) => void;
}

const MENU_WIDTH = 356;
const VIEWPORT_MARGIN = 12;

export function NodeSelector({
  nodes,
  activeNodeId,
  onSelectNode,
  mockMode,
  onOpenAddNode,
  onEditNode,
}: NodeSelectorProps) {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ left: number; top: number }>({ left: 0, top: 0 });

  const updatePosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - MENU_WIDTH - VIEWPORT_MARGIN);
    const left = Math.min(Math.max(VIEWPORT_MARGIN, rect.left), maxLeft);
    setCoords({ left, top: rect.bottom + 8 });
  }, []);

  const toggleOpen = () => {
    if (!open) {
      updatePosition();
    }
    setOpen((prev) => !prev);
  };

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        (triggerRef.current && triggerRef.current.contains(target)) ||
        (menuRef.current && menuRef.current.contains(target))
      ) {
        return;
      }
      setOpen(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    const handleResize = () => updatePosition();

    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleResize);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleResize);
    };
  }, [open, updatePosition]);

  const activeNode = activeNodeId === 'all' ? null : nodes.find((n) => n.id === activeNodeId) ?? null;
  const onlineCount = nodes.filter((n) => n.status === 'ONLINE').length;
  const clusterTotalTok = nodes.reduce(
    (sum, n) => sum + (n.latest?.genTokPerSec ?? 0) + (n.latest?.promptTokPerSec ?? 0),
    0,
  );
  const clusterAvgKv =
    nodes.length > 0
      ? nodes.reduce((sum, n) => sum + (n.latest?.kvCachePct ?? 0), 0) / nodes.length
      : 0;

  const activeKv = activeNode?.latest?.kvCachePct;
  const activeOnline = activeNode ? activeNode.status === 'ONLINE' : onlineCount > 0;
  const activeAlert = activeNode?.alertLevel ?? 'normal';

  const handleSelect = (id: string) => {
    onSelectNode(id);
    setOpen(false);
  };

  return (
    <div className="flex items-center min-w-0 shrink">
      <div className="apple-toolbar-group h-8 flex items-center min-w-0 overflow-hidden">
        <button
          ref={triggerRef}
          type="button"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-label="选择监控节点"
          onClick={toggleOpen}
          className={`h-full flex items-center gap-1.5 px-2.5 text-xs font-medium transition-colors cursor-pointer select-none focus:outline-none focus-visible:ring-1 focus-visible:ring-[#0A84FF]/70 min-w-[136px] max-w-[230px] ${
            open
              ? 'bg-white/[0.11] text-[#F5F5F7]'
              : 'text-[#F5F5F7] hover:bg-white/[0.07]'
          }`}
        >
          {activeNode ? (
            <>
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  !activeOnline
                    ? 'bg-[#FF453A]'
                    : activeAlert === 'critical'
                      ? 'bg-[#FF453A] shadow-[0_0_8px_rgba(255,69,58,0.7)]'
                      : activeAlert === 'warn'
                        ? 'bg-[#FF9F0A] shadow-[0_0_8px_rgba(255,159,10,0.65)]'
                        : 'bg-[#30D158] shadow-[0_0_7px_rgba(48,209,88,0.6)]'
                }`}
              />
              <span className="truncate">{activeNode.name}</span>
              <span
                className={`px-1.5 py-0.5 rounded-md text-[10px] font-semibold tabular-nums shrink-0 ${
                  !activeOnline
                    ? 'bg-[#FF453A]/15 text-[#FF6961]'
                    : 'bg-white/[0.06] ' + kvThresholdTextClass(activeKv ?? 0)
                }`}
                title={!activeOnline ? '节点离线' : `KV Cache 使用率 ${activeKv?.toFixed(1) ?? '--'}%`}
              >
                {!activeOnline ? '离线' : activeKv !== undefined ? `${activeKv.toFixed(0)}%` : '--'}
              </span>
            </>
          ) : (
            <>
              <Layers className="w-3.5 h-3.5 text-[#64D2FF] shrink-0" />
              <span className="truncate">集群汇总</span>
              <span className="px-1.5 py-0.5 rounded-md bg-white/[0.07] text-[10px] font-medium text-white/65 tabular-nums shrink-0">
                {nodes.length}
              </span>
            </>
          )}
          <ChevronDown
            className={`w-3.5 h-3.5 text-white/45 shrink-0 transition-transform duration-200 ${
              open ? 'rotate-180 text-white/80' : ''
            }`}
          />
        </button>

        {!mockMode && activeNode && (
          <>
            <span className="w-px h-4 bg-white/[0.08] shrink-0" />
            <button
              type="button"
              onClick={() => onEditNode(activeNode.id)}
              title="编辑当前节点连接配置"
              aria-label="编辑当前节点连接配置"
              className="h-full px-2 flex items-center justify-center text-white/60 hover:text-[#64D2FF] hover:bg-white/[0.08] transition-colors cursor-pointer select-none shrink-0"
            >
              <Pencil className="w-3 h-3" />
            </button>
          </>
        )}

        {!mockMode && (
          <>
            <span className="w-px h-4 bg-white/[0.08] shrink-0" />
            <button
              type="button"
              onClick={onOpenAddNode}
              title="添加或管理 vLLM 监控节点"
              aria-label="添加或管理 vLLM 监控节点"
              className="h-full px-2 flex items-center justify-center text-white/65 hover:text-[#64D2FF] hover:bg-white/[0.08] transition-colors cursor-pointer select-none shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </>
        )}
      </div>

      {open &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            aria-label="监控节点列表"
            style={{
              position: 'fixed',
              left: `${coords.left}px`,
              top: `${coords.top}px`,
              width: `${MENU_WIDTH}px`,
              zIndex: 9990,
            }}
            className="animate-popover-in"
          >
            <div
              className="relative rounded-2xl p-1.5 overflow-hidden"
              style={{
                background:
                  'linear-gradient(180deg, rgba(255, 255, 255, 0.055) 0%, rgba(255, 255, 255, 0.01) 26%, transparent 100%), rgba(19, 21, 27, 0.96)',
                backdropFilter: 'blur(34px) saturate(185%)',
                WebkitBackdropFilter: 'blur(34px) saturate(185%)',
                border: '1px solid rgba(255, 255, 255, 0.13)',
                boxShadow:
                  '0 24px 56px -10px rgba(0, 0, 0, 0.82), inset 0 1px 0 rgba(255, 255, 255, 0.14)',
              }}
            >
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-[12%] top-0 h-px"
                style={{
                  background:
                    'linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.28), transparent)',
                }}
              />

              {/* 集群汇总入口 */}
              <button
                type="button"
                role="option"
                aria-selected={activeNodeId === 'all'}
                onClick={() => handleSelect('all')}
                className={`w-full text-left px-2.5 py-2 rounded-xl transition-all cursor-pointer flex items-center justify-between gap-2.5 select-none ${
                  activeNodeId === 'all'
                    ? 'bg-[#0A84FF]/16 border border-[#0A84FF]/35'
                    : 'border border-transparent hover:bg-white/[0.06]'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-7 h-7 rounded-lg bg-[#0A84FF]/15 border border-[#0A84FF]/30 flex items-center justify-center text-[#64D2FF] shrink-0">
                    <Layers className="w-3.5 h-3.5" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-semibold text-[#F5F5F7]">集群汇总视图</span>
                      <span className="text-[10px] text-white/45 tabular-nums">
                        {onlineCount}/{nodes.length} 在线
                      </span>
                    </div>
                    <div className="text-[10px] text-white/45 tabular-nums mt-0.5">
                      均值 KV {clusterAvgKv.toFixed(1)}% · 总吞吐 {formatRate(clusterTotalTok)} tok/s
                    </div>
                  </div>
                </div>
                {activeNodeId === 'all' && <Check className="w-3.5 h-3.5 text-[#64D2FF] shrink-0" />}
              </button>

              {nodes.length > 0 && (
                <>
                  <div className="my-1.5 px-2 flex items-center justify-between text-[10px] font-medium text-white/35">
                    <span>推理节点列表</span>
                    <span className="tabular-nums">KV 水位 · 吞吐</span>
                  </div>
                  <div className="max-h-[300px] overflow-y-auto noc-inner-scroll space-y-1 pr-0.5">
                    {nodes.map((n) => {
                      const selected = activeNodeId === n.id;
                      const isOnline = n.status === 'ONLINE';
                      const kv = n.latest?.kvCachePct ?? 0;
                      const totalTok =
                        (n.latest?.genTokPerSec ?? 0) + (n.latest?.promptTokPerSec ?? 0);
                      const barColor = kvThresholdColor(kv);

                      return (
                        <div
                          key={n.id}
                          className={`group/item flex items-stretch rounded-xl border transition-all ${
                            selected
                              ? 'bg-white/[0.10] border-white/[0.15]'
                              : 'border-transparent hover:bg-white/[0.055]'
                          }`}
                        >
                          <button
                            type="button"
                            role="option"
                            aria-selected={selected}
                            onClick={() => handleSelect(n.id)}
                            className="flex-1 min-w-0 text-left px-2.5 py-2 cursor-pointer select-none"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-2 min-w-0">
                                <span
                                  className={`w-2 h-2 rounded-full shrink-0 ${
                                    !isOnline
                                      ? 'bg-[#FF453A]'
                                      : kv >= 85
                                        ? 'bg-[#FF453A]'
                                        : kv >= 70
                                          ? 'bg-[#FF9F0A]'
                                          : 'bg-[#30D158]'
                                  }`}
                                />
                                <span className="text-xs font-medium text-[#F5F5F7] truncate">
                                  {n.name}
                                </span>
                                {n.hasSpecDecode && (
                                  <Sparkles
                                    className="w-3 h-3 text-[#A5B4FC] shrink-0"
                                    aria-label="已启用投机解码"
                                  />
                                )}
                              </div>

                              <div className="flex items-center gap-1.5 shrink-0 tabular-nums">
                                <span className="text-[11px] font-medium text-white/70">
                                  {isOnline ? `${formatRate(totalTok)}` : '离线'}
                                </span>
                                {selected && <Check className="w-3.5 h-3.5 text-[#64D2FF]" />}
                              </div>
                            </div>

                            <div className="mt-1.5 flex items-center justify-between gap-3 pl-4">
                              {!isOnline && n.lastError ? (
                                <span
                                  className="text-[10px] text-[#FF6961]/85 truncate max-w-[165px]"
                                  title={n.lastError}
                                >
                                  离线 · {n.lastError}
                                </span>
                              ) : (
                                <span className="text-[10px] text-white/40 truncate max-w-[140px]">
                                  {formatModelDisplay(n.modelName)}
                                </span>
                              )}
                              <div className="flex items-center gap-2 flex-1 max-w-[115px]">
                                <div className="flex-1 h-1.5 rounded-full bg-white/[0.08] overflow-hidden">
                                  <div
                                    className="h-full rounded-full transition-all duration-300"
                                    style={{
                                      width: `${isOnline ? Math.min(100, kv) : 0}%`,
                                      backgroundColor: barColor,
                                    }}
                                  />
                                </div>
                                <span
                                  className={`text-[10px] font-semibold tabular-nums w-8 text-right ${
                                    isOnline ? kvThresholdTextClass(kv) : 'text-[#FF6961]'
                                  }`}
                                >
                                  {isOnline ? `${kv.toFixed(0)}%` : '--'}
                                </span>
                              </div>
                            </div>
                          </button>

                          {!mockMode && (
                            <button
                              type="button"
                              onClick={() => {
                                setOpen(false);
                                onEditNode(n.id);
                              }}
                              title={`编辑 ${n.name} 连接配置`}
                              aria-label={`编辑 ${n.name} 连接配置`}
                              className="px-2 flex items-center justify-center border-l border-white/[0.06] text-white/38 hover:text-[#64D2FF] hover:bg-[#0A84FF]/14 rounded-r-[11px] transition-colors cursor-pointer select-none shrink-0"
                            >
                              <Pencil className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </>
              )}

              {!mockMode && (
                <div className="mt-1.5 pt-1.5 border-t border-white/[0.07]">
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      onOpenAddNode();
                    }}
                    className="w-full flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-xl text-[11px] font-medium text-[#64D2FF] hover:bg-[#0A84FF]/15 transition-colors cursor-pointer select-none"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>添加 / 管理节点连接</span>
                  </button>
                </div>
              )}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
