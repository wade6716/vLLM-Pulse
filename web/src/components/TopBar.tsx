import {
  Activity,
  Calendar,
  Check,
  Clock,
  Copy,
  Cpu,
  LayoutGrid,
  Loader2,
  Maximize2,
  Minimize2,
  Moon,
  RefreshCw,
  ShieldAlert,
  Tv,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { CustomTimeRange, NodeSummary, RuntimeInfo, TimeRange } from '../types';
import { formatBytes, formatModelDisplay, formatRetentionLabel, formatSleepState, formatUptime } from '../utils/format';
import { InfoTip } from './InfoTip';
import { NodeSelector } from './NodeSelector';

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
  onEditNode: (nodeId: string) => void;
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
  onEditNode,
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
  const effectiveMs =
    summary?.effectiveIntervalMs && summary.effectiveIntervalMs > 0
      ? summary.effectiveIntervalMs
      : activeMs;
  const isIdleMode = summary?.scrapeMode === 'idle' && isOnline;
  const fmtInterval = (ms: number) =>
    ms >= 1000 ? `${(ms / 1000).toFixed(ms % 1000 === 0 ? 0 : 1)}s` : `${ms}ms`;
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
    <header className="group h-[7%] min-h-[50px] max-h-[58px] shrink-0 apple-card flex items-center justify-between gap-2 px-3">
      {/* 左舱：品牌脉冲徽标 + 自定义毛玻璃节点选择器 + 大屏轮播 */}
      <div className="flex items-center gap-2 min-w-0">
        <div className="flex items-center gap-2 shrink-0">
          <div className="relative w-7 h-7 rounded-[10px] bg-gradient-to-b from-[#30D158]/28 via-[#30D158]/14 to-[#0A84FF]/12 border border-[#30D158]/35 shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_0_14px_-4px_rgba(48,209,88,0.5)] flex items-center justify-center text-[#30D158]">
            <Activity className="w-3.5 h-3.5 stroke-[2.25]" />
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-[14.5px] font-semibold tracking-[-0.02em] text-[#F5F5F7]">
              vLLM-Pulse
            </span>
            {appVersion && (
              <span
                className="px-1.5 py-0.5 rounded-md bg-white/[0.045] border border-white/[0.06] text-[9.5px] font-medium text-white/40 tabular-nums leading-none"
                title={
                  appCommit && appCommit !== 'none'
                    ? `版本 ${appVersion} (${appCommit})`
                    : `版本 ${appVersion}`
                }
              >
                {appVersion}
              </span>
            )}
            {mockMode && (
              <span className="px-1.5 py-0.5 text-[9.5px] font-semibold rounded-md bg-[#0A84FF]/16 border border-[#0A84FF]/30 text-[#64D2FF] leading-none select-none">
                模拟
              </span>
            )}
          </div>
        </div>

        <div className="h-4 w-px bg-white/[0.08] shrink-0" />

        <NodeSelector
          nodes={nodes}
          activeNodeId={activeNodeId}
          onSelectNode={onSelectNode}
          mockMode={mockMode}
          onOpenAddNode={onOpenAddNode}
          onEditNode={onEditNode}
        />

        {nodes.length > 1 && (
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={onToggleTvRotate}
              className={`h-8 flex items-center gap-1.5 px-2.5 rounded-[10px] text-xs font-medium border transition-all cursor-pointer shrink-0 select-none ${
                lockedByAlert
                  ? 'bg-[#FF453A]/18 text-[#FF6961] border-[#FF453A]/45 shadow-[0_0_14px_-4px_rgba(255,69,58,0.55)] animate-pulse'
                  : tvRotate
                    ? 'bg-[#0A84FF]/18 text-[#64D2FF] border-[#0A84FF]/38 shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]'
                    : 'bg-white/[0.04] text-white/65 border-white/[0.075] hover:bg-white/[0.09] hover:text-[#F5F5F7]'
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
                    {tvRotate ? `轮播 ${secondsRemaining}s` : '轮播'}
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

      {/* 中舱：内凹黑曜石引擎身份铭牌（可复制模型名与运行时长） */}
      <div className="hidden xl:flex items-center gap-2 min-w-0 h-8 px-3 rounded-full bg-black/32 border border-white/[0.07] shadow-[inset_0_1px_2px_rgba(0,0,0,0.4)]">
        <div className="flex items-center gap-1.5 min-w-0">
          <Cpu className="w-3 h-3 text-[#64D2FF]/75 shrink-0" />
          <span
            className="text-xs font-semibold text-[#F5F5F7] truncate max-w-[145px] 2xl:max-w-[200px]"
            title={formatModelDisplay(summary?.modelName)}
          >
            {formatModelDisplay(summary?.modelName)}
          </span>
        </div>

        <div className="hidden 2xl:block h-3 w-px bg-white/[0.09] shrink-0" />

        <div className="hidden 2xl:flex items-center gap-1.5 shrink-0">
          <Clock className="w-3 h-3 text-white/35" />
          <span className="text-[11px] font-medium text-white/75 tabular-nums">
            {formatUptime(summary?.uptimeSec ?? 0)}
          </span>
          <InfoTip
            title="引擎已运行时长"
            formula="vllm:num_preemptions_created / process_start_time_seconds"
            description="基于指标 *_created 暴露的引擎启动时间戳推算连续运行时长；若期间发生容器重启，Counter 基线会自动重置归零。"
          />
        </div>

        {summary?.ext?.sleepState && !summary.ext.sleepState.awake && (
          <div className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#BF5AF2]/20 border border-[#BF5AF2]/35 text-[#DA8FFF] text-[10.5px] font-medium shrink-0">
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

      {/* 右舱：采样连接舱 + 时间区间舱 + 统一玻璃动作工具组 */}
      <div className="flex items-center gap-2 shrink-0">
        {/* 采样连接与立即刷新一体舱 */}
        <div className="apple-toolbar-group h-8 flex items-center pl-2.5 pr-1 gap-1">
          <button
            type="button"
            onClick={onOpenScrapeSettings}
            title="点击调整 /metrics 采集间隔与无请求自动降频策略"
            className="flex items-center gap-1.5 cursor-pointer hover:opacity-90 transition-opacity select-none"
          >
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                !isOnline
                  ? 'bg-[#FF453A]'
                  : isIdleMode
                    ? 'bg-[#5AC8FA]'
                    : 'bg-[#30D158] animate-live-breathe'
              }`}
            />
            <span
              className={`text-[11.5px] font-medium ${
                isOnline ? (isIdleMode ? 'text-[#5AC8FA]' : 'text-[#30D158]') : 'text-[#FF453A]'
              }`}
            >
              {isOnline ? '在线' : sseConnected ? '离线' : '同步中'}
            </span>
            <span className="text-white/15">·</span>
            <span className="text-[11px] text-white/55 tabular-nums">{scrapeMs}ms</span>
            <span className="text-white/15">·</span>
            <span
              className={`text-[11px] font-medium tabular-nums ${
                isIdleMode ? 'text-[#64D2FF]' : 'text-white/75'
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
          <span className="w-px h-3.5 bg-white/[0.08] mx-0.5" />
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
            className={`w-6 h-6 rounded-[7px] flex items-center justify-center transition-all cursor-pointer select-none disabled:opacity-60 ${
              isIdleMode
                ? 'bg-[#5AC8FA]/18 hover:bg-[#5AC8FA]/30 text-[#64D2FF]'
                : 'text-white/60 hover:text-[#F5F5F7] hover:bg-white/[0.09]'
            }`}
          >
            <RefreshCw className={`w-3 h-3 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
        </div>

        {/* 7 档时间窗 + 历史区间查询融合舱 */}
        <div className="apple-segmented h-8 flex items-center select-none" role="group" aria-label="时间区间选择">
          {TIME_RANGES.map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => onSelectRange(r.id)}
              className={`h-full px-1.5 rounded-[7px] text-[11px] font-medium transition-all cursor-pointer tabular-nums ${
                range === r.id
                  ? 'apple-segmented-active text-[#F5F5F7]'
                  : 'text-white/45 hover:text-white/85'
              }`}
            >
              {r.label}
            </button>
          ))}
          <span className="w-px h-3.5 bg-white/[0.09] mx-1 shrink-0" />
          <button
            type="button"
            onClick={onOpenHistoryModal}
            aria-label="历史时间范围查询"
            title="按自定义时间范围查询历史指标并一键导出"
            className={`h-full flex items-center gap-1 px-2 rounded-[7px] text-[11px] font-medium transition-all cursor-pointer focus:outline-none focus-visible:ring-1 focus-visible:ring-[#0A84FF]/70 ${
              isCustom
                ? 'bg-[#0A84FF]/24 text-[#64D2FF] shadow-[inset_0_1px_0_rgba(255,255,255,0.16)]'
                : 'text-white/65 hover:text-[#F5F5F7] hover:bg-white/[0.07]'
            }`}
          >
            <Calendar className="w-3 h-3" />
            <span>{isCustom ? '历史回放' : '历史'}</span>
          </button>
          {isCustom && (
            <button
              type="button"
              onClick={onClearCustomRange}
              aria-label="退出历史回放返回实时"
              title="返回实时监控 (15分钟)"
              className="h-full px-1 ml-0.5 rounded-[7px] text-[#64D2FF] hover:bg-[#0A84FF]/30 transition-colors cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>

        {/* 动作工具组：全景 · 复制5m · 全屏 */}
        <div className="apple-toolbar-group h-8 flex items-center overflow-hidden select-none shrink-0">
          <button
            type="button"
            onClick={onOpenAllMetrics}
            aria-label="打开全量指标全景视图"
            title="查看当前节点/集群全部原始指标全景（QPS、阶段耗时、负载分布、HTTP 网关与进程资源）"
            className="h-full flex items-center gap-1.5 px-2.5 text-[11px] font-medium text-white/75 hover:text-[#F5F5F7] hover:bg-white/[0.08] transition-colors cursor-pointer"
          >
            <LayoutGrid className="w-3.5 h-3.5 text-[#64D2FF]" />
            <span>全景</span>
          </button>

          <span className="w-px h-4 bg-white/[0.08] shrink-0" />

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
            className={`h-full flex items-center gap-1.5 px-2.5 text-[11px] font-medium transition-colors cursor-pointer ${
              copyState === 'copied'
                ? 'bg-[#30D158]/16 text-[#30D158]'
                : copyState === 'error'
                  ? 'bg-[#FF453A]/16 text-[#FF6961]'
                  : 'text-white/75 hover:text-[#F5F5F7] hover:bg-white/[0.08]'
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
                <span>失败</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5 text-white/60" />
                <span>{isCustom ? '复制区间' : '复制5m'}</span>
              </>
            )}
          </button>

          <span className="w-px h-4 bg-white/[0.08] shrink-0" />

          <button
            type="button"
            onClick={onToggleFullscreen}
            title={isFullscreen ? '退出全屏' : '进入全屏'}
            aria-label={isFullscreen ? '退出全屏' : '进入全屏'}
            className="h-full px-2.5 flex items-center justify-center text-white/65 hover:text-[#F5F5F7] hover:bg-white/[0.08] transition-colors cursor-pointer"
          >
            {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>
    </header>
  );
}
