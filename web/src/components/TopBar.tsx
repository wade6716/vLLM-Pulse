import {
  Activity,
  Calendar,
  Check,
  Clock,
  Copy,
  LayoutGrid,
  Loader2,
  Maximize2,
  Minimize2,
  Moon,
  Plus,
  RefreshCw,
  ShieldAlert,
  Tv,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { CustomTimeRange, NodeSummary, RuntimeInfo, TimeRange } from '../types';
import { formatBytes, formatModelDisplay, formatRetentionLabel, formatSleepState, formatUptime } from '../utils/format';
import { InfoTip } from './InfoTip';

interface TopBarProps {
  nodes: NodeSummary[];
  activeNodeId: string;
  onSelectNode: (id: string) => void;
  summary: NodeSummary | null;
  range: TimeRange;
  customRange: CustomTimeRange | null;
  onSelectRange: (r: TimeRange) => void;
  onClearCustomRange: () => void;
  onOpenHistoryModal: () => void;
  onOpenAllMetrics: () => void;
  onOpenScrapeSettings: () => void;
  tvRotate: boolean;
  onToggleTvRotate: () => void;
  lockedByAlert: boolean;
  secondsRemaining: number;
  mockMode: boolean;
  appVersion: string;
  appCommit: string;
  runtimeInfo: RuntimeInfo | null;
  sseConnected: boolean;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  onOpenAddNode: () => void;
  onCopyMetrics: () => Promise<void>;
  onTriggerScrapeNow: () => Promise<void>;
}

const TIME_RANGES: ReadonlyArray<{ id: Exclude<TimeRange, 'custom'>; label: string }> = [
  { id: '1m', label: '1分' },
  { id: '5m', label: '5分' },
  { id: '15m', label: '15分' },
  { id: '1h', label: '1时' },
  { id: '6h', label: '6时' },
  { id: '24h', label: '24时' },
  { id: '7d', label: '7天' },
];

export function TopBar({
  nodes,
  activeNodeId,
  onSelectNode,
  summary,
  range,
  customRange,
  onSelectRange,
  onClearCustomRange,
  onOpenHistoryModal,
  onOpenAllMetrics,
  onOpenScrapeSettings,
  tvRotate,
  onToggleTvRotate,
  lockedByAlert,
  secondsRemaining,
  mockMode,
  appVersion,
  appCommit,
  runtimeInfo,
  sseConnected,
  isFullscreen,
  onToggleFullscreen,
  onOpenAddNode,
  onCopyMetrics,
  onTriggerScrapeNow,
}: TopBarProps) {
  const isOnline = summary?.status === 'ONLINE' && sseConnected;
  const scrapeMs = summary?.scrapeDurationMs ?? 0;
  const [copyState, setCopyState] = useState<'idle' | 'copying' | 'copied' | 'error'>('idle');
  const [refreshing, setRefreshing] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleRefreshNow = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await onTriggerScrapeNow();
    } catch {
      // Ignore transient network errors; SSE keeps recovering
    } finally {
      window.setTimeout(() => setRefreshing(false), 350);
    }
  };

  const handleCopyClick = async () => {
    if (copyState === 'copying') return;
    setCopyState('copying');
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    try {
      await onCopyMetrics();
      setCopyState('copied');
    } catch {
      setCopyState('error');
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopyState('idle');
    }, 2200);
  };

  const isCustom = range === 'custom' && customRange !== null;
  const activeMs = runtimeInfo?.scrape?.intervalMs ?? runtimeInfo?.scrapeIntervalMs ?? 1000;
  const effectiveMs = summary?.effectiveIntervalMs && summary.effectiveIntervalMs > 0 ? summary.effectiveIntervalMs : activeMs;
  const isIdleMode = summary?.scrapeMode === 'idle' && isOnline;
  const fmtInterval = (ms: number) =>
    ms >= 1000
      ? `${(ms / 1000).toFixed(ms % 1000 === 0 ? 0 : 1)}s`
      : `${ms}ms`;
  const scrapeIntervalLabel = fmtInterval(activeMs);
  const effectiveIntervalLabel = fmtInterval(effectiveMs);
  const adaptiveSummaryText = runtimeInfo?.scrape?.adaptive
    ? `自适应已开启（空闲 ${runtimeInfo.scrape.idleAfterSec}s 后降频至 ${fmtInterval(runtimeInfo.scrape.idleIntervalMs)}，有请求立即恢复）`
    : '固定周期采样（自适应未开启）';
  const retentionLabel = formatRetentionLabel(runtimeInfo?.retentionSec);
  const storageText = runtimeInfo?.storage?.enabled
    ? `持久化已启用（${formatBytes(runtimeInfo.storage.diskUsageBytes)} / 上限 ${runtimeInfo.storage.maxDiskMB > 0 ? `${runtimeInfo.storage.maxDiskMB}MB` : '不限'}）`
    : '仅内存保存（未挂载 --data-dir）';

  return (
    <header className="h-[7%] min-h-[48px] max-h-[58px] shrink-0 apple-card flex items-center justify-between gap-2 px-3.5">
      {/* 左侧：Apple 风格徽标 + 节点选择胶囊 + 大屏轮播 */}
      <div className="flex items-center gap-2 min-w-0">
        <div className="flex items-center gap-2 shrink-0">
          <div className="w-7 h-7 rounded-xl bg-gradient-to-b from-[#30D158]/25 to-[#30D158]/10 border border-[#30D158]/30 flex items-center justify-center text-[#30D158]">
            <Activity className="w-4 h-4" />
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-[15px] font-semibold tracking-tight text-[#F5F5F7]">vLLM-Pulse</span>
            {appVersion && (
              <span
                className="text-[10px] font-medium text-white/35 tabular-nums"
                title={appCommit && appCommit !== 'none' ? `版本 ${appVersion} (${appCommit})` : `版本 ${appVersion}`}
              >
                {appVersion}
              </span>
            )}
            {mockMode && (
              <span className="px-1.5 py-0.5 text-[10px] font-medium rounded-full bg-[#0A84FF]/15 text-[#64D2FF] select-none">
                模拟
              </span>
            )}
          </div>
        </div>

        <div className="h-4 w-px bg-white/10 shrink-0" />

        <div className="flex items-center gap-1.5 min-w-0">
          <select
            aria-label="选择监控节点"
            value={activeNodeId}
            onChange={(e) => onSelectNode(e.target.value)}
            className="bg-white/[0.06] hover:bg-white/[0.10] text-[#F5F5F7] text-xs font-medium px-2.5 py-1.5 rounded-xl border border-white/[0.08] focus:outline-none focus:border-[#0A84FF]/70 max-w-[205px] truncate cursor-pointer transition-colors"
          >
            <option value="all" className="bg-[#1C1C1E] text-[#F5F5F7]">
              集群汇总 ({nodes.length} 节点)
            </option>
            {nodes.map((n) => {
              const kv = n.latest ? `${n.latest.kvCachePct.toFixed(0)}%` : '--';
              const tag = n.status === 'OFFLINE' ? '离线' : `KV ${kv}`;
              return (
                <option key={n.id} value={n.id} className="bg-[#1C1C1E] text-[#F5F5F7]">
                  {n.name} · {tag}
                </option>
              );
            })}
          </select>

          {!mockMode && (
            <button
              type="button"
              onClick={onOpenAddNode}
              title="添加临时 vLLM 监控节点"
              className="p-1.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] text-white/75 border border-white/[0.08] transition-colors cursor-pointer select-none"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {nodes.length > 1 && (
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={onToggleTvRotate}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-medium border transition-all cursor-pointer shrink-0 select-none ${
                lockedByAlert
                  ? 'bg-[#FF453A]/20 text-[#FF6961] border-[#FF453A]/45 animate-pulse'
                  : tvRotate
                    ? 'bg-[#0A84FF]/20 text-[#64D2FF] border-[#0A84FF]/35'
                    : 'bg-white/[0.06] text-white/65 border-white/[0.08] hover:bg-white/[0.10] hover:text-white/90'
              }`}
            >
              {lockedByAlert ? (
                <>
                  <ShieldAlert className="w-3.5 h-3.5 text-[#FF453A]" />
                  <span>异常锁定</span>
                </>
              ) : (
                <>
                  <Tv className="w-3.5 h-3.5" />
                  <span className="tabular-nums">
                    {tvRotate ? `轮播 ${secondsRemaining}s` : '大屏轮播'}
                  </span>
                </>
              )}
            </button>
            <InfoTip
              title="大屏自动轮播与告警锁定"
              description="开启后每 30 秒自动切换巡检下一个节点；一旦任意节点发生抢占、KV ≥ 85% 或出现容量不足排队，大屏将立即跳转并锁定该异常节点，直到恢复平稳后继续轮播。"
            />
          </div>
        )}
      </div>

      {/* 中间：可复制的当前模型名与引擎运行时长 */}
      <div className="flex items-center gap-2 min-w-0 px-3 py-1 rounded-full bg-white/[0.04] border border-white/[0.06]">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-[11px] text-white/40 font-medium shrink-0">当前模型</span>
          <span className="text-xs font-semibold text-[#F5F5F7] truncate max-w-[175px]" title={formatModelDisplay(summary?.modelName)}>
            {formatModelDisplay(summary?.modelName)}
          </span>
        </div>

        <div className="hidden 2xl:block h-3 w-px bg-white/10 shrink-0" />

        <div className="hidden 2xl:flex items-center gap-1.5 shrink-0">
          <Clock className="w-3 h-3 text-white/40" />
          <span className="text-[11px] text-white/40 font-medium">运行时长</span>
          <span className="text-xs font-medium text-white/85 tabular-nums">
            {formatUptime(summary?.uptimeSec ?? 0)}
          </span>
          <InfoTip
            title="引擎已运行时长"
            formula="vllm:num_preemptions_created / process_start_time_seconds"
            description="基于指标 *_created 暴露的引擎启动时间戳推算连续运行时长；若期间发生容器重启，Counter 基线会自动重置归零。"
          />
        </div>

        {summary?.ext?.sleepState && !summary.ext.sleepState.awake && (
          <div className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#BF5AF2]/20 border border-[#BF5AF2]/35 text-[#DA8FFF] text-[11px] font-medium shrink-0">
            <Moon className="w-3 h-3" />
            <span>{formatSleepState(summary.ext.sleepState.state)}</span>
            <InfoTip
              title="引擎休眠状态 (Sleep Mode)"
              formula="vllm:engine_sleep_state"
              description="当前引擎处于 Sleep Mode（awake=0），吞吐归零属于主动休眠省显存状态而非服务异常。"
            />
          </div>
        )}
      </div>

      {/* 右侧：在线呼吸状态 + 7 档时间窗 + 历史查询 + 一键复制 + 全屏 */}
      <div className="flex items-center gap-1.5 shrink-0">
        <div className="flex items-center gap-1 px-2 py-1 rounded-xl bg-white/[0.04] border border-white/[0.06]">
          <button
            type="button"
            onClick={onOpenScrapeSettings}
            title="点击调整 /metrics 采集间隔与无请求自动降频策略"
            className="flex items-center gap-1.5 cursor-pointer hover:opacity-90 transition-opacity"
          >
            <span
              className={`w-2 h-2 rounded-full ${
                !isOnline
                  ? 'bg-[#FF453A]'
                  : isIdleMode
                    ? 'bg-[#5AC8FA]'
                    : 'bg-[#30D158] animate-live-breathe'
              }`}
            />
            <span className={`text-xs font-medium ${isOnline ? (isIdleMode ? 'text-[#5AC8FA]' : 'text-[#30D158]') : 'text-[#FF453A]'}`}>
              {isOnline ? '在线' : sseConnected ? '离线' : '同步中'}
            </span>
            <span className="text-white/15">·</span>
            <span className="text-xs text-white/55 tabular-nums">{scrapeMs}ms</span>
            <span className="text-white/15">·</span>
            <span
              className={`text-[11px] font-medium tabular-nums ${
                isIdleMode ? 'text-[#64D2FF]' : 'text-white/70'
              }`}
            >
              {isIdleMode ? `节能 ${effectiveIntervalLabel}` : effectiveIntervalLabel}
            </span>
          </button>
          <InfoTip
            title="采集频率、自适应策略与历史存储"
            formula={`活跃 ${scrapeIntervalLabel} · 当前 ${isIdleMode ? `节能 ${effectiveIntervalLabel}` : effectiveIntervalLabel} · 保存 ${retentionLabel}`}
            description={`单次 GET /metrics 耗时 ${scrapeMs}ms。${adaptiveSummaryText}。点击左侧状态胶囊可在线调整间隔，右侧刷新按钮可在节能模式下随时手动触发一次即时抓取。存储状态：${storageText}。`}
          />
          <button
            type="button"
            onClick={handleRefreshNow}
            disabled={refreshing}
            aria-label="立即刷新指标"
            title={
              isIdleMode
                ? '节能模式中：点击立即抓取一次 /metrics（仍空闲时保持节能，有请求自动恢复活跃频率）'
                : '立即触发一次 /metrics 采集刷新'
            }
            className={`ml-0.5 p-1 rounded-lg border transition-all cursor-pointer select-none disabled:opacity-60 ${
              isIdleMode
                ? 'bg-[#5AC8FA]/18 hover:bg-[#5AC8FA]/30 text-[#64D2FF] border-[#5AC8FA]/40'
                : 'bg-white/[0.04] hover:bg-white/[0.12] text-white/65 hover:text-[#F5F5F7] border-white/[0.07]'
            }`}
          >
            <RefreshCw className={`w-3 h-3 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
        </div>

        <div className="apple-segmented flex items-center select-none" role="group" aria-label="时间区间选择">
          {TIME_RANGES.map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => onSelectRange(r.id)}
              className={`px-1.5 py-1 rounded-[8px] text-[11px] font-medium transition-all cursor-pointer tabular-nums ${
                range === r.id
                  ? 'apple-segmented-active text-[#F5F5F7]'
                  : 'text-white/45 hover:text-white/80'
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>

        {/* 历史自定义区间查询 */}
        <div className="flex items-center select-none shrink-0">
          <button
            type="button"
            onClick={onOpenHistoryModal}
            aria-label="历史时间范围查询"
            title="按自定义时间范围查询历史指标并一键导出"
            className={`flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium border transition-all cursor-pointer ${
              isCustom
                ? 'rounded-l-xl bg-[#0A84FF]/20 text-[#64D2FF] border-[#0A84FF]/40'
                : 'rounded-xl bg-white/[0.06] hover:bg-white/[0.12] text-white/75 hover:text-[#F5F5F7] border-white/[0.08]'
            }`}
          >
            <Calendar className="w-3.5 h-3.5" />
            <span>{isCustom ? '历史回放' : '历史'}</span>
          </button>
          {isCustom && (
            <button
              type="button"
              onClick={onClearCustomRange}
              aria-label="退出历史回放返回实时"
              title="返回实时监控 (15分钟)"
              className="px-1.5 py-1.5 rounded-r-xl bg-[#0A84FF]/20 hover:bg-[#0A84FF]/35 text-[#64D2FF] border border-l-0 border-[#0A84FF]/40 transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={onOpenAllMetrics}
          aria-label="打开全量指标全景视图"
          title="查看当前节点/集群全部原始指标全景（QPS、阶段耗时、负载分布、HTTP 网关与进程资源）"
          className="flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-[11px] font-medium border bg-white/[0.06] hover:bg-white/[0.12] text-white/80 hover:text-[#F5F5F7] border-white/[0.08] transition-all cursor-pointer select-none shrink-0"
        >
          <LayoutGrid className="w-3.5 h-3.5 text-[#64D2FF]" />
          <span>全景</span>
        </button>

        <button
          type="button"
          onClick={handleCopyClick}
          disabled={copyState === 'copying'}
          aria-label="复制指标数据给 AI Agent"
          title={
            isCustom
              ? '一键复制当前查询时段的结构化指标（Markdown 格式）'
              : '一键复制当前视图近 5 分钟结构化指标（Markdown 格式，便于直接粘贴给 AI Agent 分析）'
          }
          className={`flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-[11px] font-medium border transition-all cursor-pointer select-none shrink-0 ${
            copyState === 'copied'
              ? 'bg-[#30D158]/15 text-[#30D158] border-[#30D158]/35'
              : copyState === 'error'
                ? 'bg-[#FF453A]/15 text-[#FF6961] border-[#FF453A]/35'
                : 'bg-white/[0.06] hover:bg-white/[0.12] text-white/80 hover:text-[#F5F5F7] border-white/[0.08]'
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
          ) : copyState === 'error' ? (
            <>
              <Copy className="w-3.5 h-3.5" />
              <span>复制失败</span>
            </>
          ) : (
            <>
              <Copy className="w-3.5 h-3.5" />
              <span>{isCustom ? '复制区间' : '复制5m'}</span>
            </>
          )}
        </button>

        <button
          type="button"
          onClick={onToggleFullscreen}
          title={isFullscreen ? '退出全屏' : '进入全屏'}
          className="p-1.5 rounded-xl bg-white/[0.05] hover:bg-white/[0.11] text-white/70 hover:text-[#F5F5F7] border border-white/[0.07] transition-colors cursor-pointer select-none"
        >
          {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
        </button>
      </div>
    </header>
  );
}
