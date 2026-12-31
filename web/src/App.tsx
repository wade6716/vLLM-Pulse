import { useCallback, useEffect, useState } from 'react';
import { AddNodeModal } from './components/AddNodeModal';
import { AllMetricsModal } from './components/AllMetricsModal';
import { DiagnosticPanel } from './components/DiagnosticPanel';
import { HistoryQueryModal } from './components/HistoryQueryModal';
import { KpiRow } from './components/KpiRow';
import { KvPreemptionPanel } from './components/KvPreemptionPanel';
import { LatencyChart } from './components/LatencyChart';
import { MainPulseChart } from './components/MainPulseChart';
import { ScrapeSettingsModal } from './components/ScrapeSettingsModal';
import { TopBar } from './components/TopBar';
import { useMetricsStream } from './hooks/useMetricsStream';
import { useTvRotation } from './hooks/useTvRotation';
import type { CustomTimeRange, SnapshotResponse, TimeRange } from './types';
import {
  buildFallbackFiveMinuteSnapshot,
  copyTextToClipboard,
  formatMetricsReport,
} from './utils/exportMetrics';

export function App() {
  const [activeNodeId, setActiveNodeId] = useState<string>('all');
  const [range, setRange] = useState<TimeRange>('15m');
  const [customRange, setCustomRange] = useState<CustomTimeRange | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
  const [historyModalOpen, setHistoryModalOpen] = useState(false);
  const [allMetricsOpen, setAllMetricsOpen] = useState(false);
  const [scrapeModalOpen, setScrapeModalOpen] = useState(false);

  const {
    nodes,
    clusterSummary,
    activeSummary,
    points,
    preemptions,
    mockMode,
    appVersion,
    appCommit,
    runtimeInfo,
    sseConnected,
    nowMs,
    triggerScrapeNow,
    addNode,
    updateNode,
    deleteNode,
    updateScrapeSettings,
  } = useMetricsStream(activeNodeId, range, customRange);

  // 单节点配置时默认直接展示该节点
  useEffect(() => {
    if (nodes.length === 1 && activeNodeId === 'all') {
      setActiveNodeId(nodes[0].id);
    }
  }, [nodes, activeNodeId]);

  const { tvRotate, setTvRotate, lockedByAlert, secondsRemaining } = useTvRotation(
    nodes,
    activeNodeId,
    setActiveNodeId,
  );

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const toggleFullscreen = useCallback(() => {
    if (!document.fullscreenElement) {
      void document.documentElement.requestFullscreen().catch(() => undefined);
    } else {
      void document.exitFullscreen().catch(() => undefined);
    }
  }, []);

  const handleSelectNode = useCallback(
    (id: string) => {
      setActiveNodeId(id);
      if (id === 'all' && tvRotate) {
        setTvRotate(false);
      }
    },
    [tvRotate, setTvRotate],
  );

  const handleSelectPresetRange = useCallback((r: TimeRange) => {
    setCustomRange(null);
    setRange(r);
  }, []);

  const handleApplyCustomRange = useCallback(
    (cr: CustomTimeRange) => {
      if (tvRotate) {
        setTvRotate(false);
      }
      setCustomRange(cr);
      setRange('custom');
    },
    [tvRotate, setTvRotate],
  );

  const handleClearCustomRange = useCallback(() => {
    setCustomRange(null);
    setRange('15m');
  }, []);

  const displaySummary = activeNodeId === 'all' ? (clusterSummary ?? activeSummary) : activeSummary;
  const isCritical = displaySummary?.alertLevel === 'critical';

  const activeNodeLabel =
    activeNodeId === 'all'
      ? `集群汇总 (${nodes.length} 节点)`
      : (nodes.find((n) => n.id === activeNodeId)?.name ?? activeNodeId);

  const handleCopyMetrics = useCallback(async () => {
    let snap: SnapshotResponse | null = null;
    try {
      const url =
        range === 'custom' && customRange
          ? `/api/snapshot?node=${encodeURIComponent(activeNodeId)}&from=${customRange.fromMs}&to=${customRange.toMs}`
          : `/api/snapshot?node=${encodeURIComponent(activeNodeId)}&range=5m`;
      const res = await fetch(url);
      if (res.ok) {
        snap = (await res.json()) as SnapshotResponse;
      }
    } catch {
      // Fall back to in-memory data if request fails
    }
    if (!snap) {
      snap =
        range === 'custom' && customRange
          ? {
              nodeId: activeNodeId,
              range: 'custom',
              fromMs: customRange.fromMs,
              toMs: customRange.toMs,
              summary: displaySummary ?? {
                id: activeNodeId,
                name: activeNodeLabel,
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
              points,
              preemptions,
              nodes,
            }
          : buildFallbackFiveMinuteSnapshot(
              activeNodeId,
              displaySummary,
              points,
              preemptions,
              nodes,
            );
    }
    const markdown = formatMetricsReport(snap, { appVersion, mockMode });
    await copyTextToClipboard(markdown);
  }, [
    activeNodeId,
    activeNodeLabel,
    range,
    customRange,
    displaySummary,
    points,
    preemptions,
    nodes,
    appVersion,
    mockMode,
  ]);

  return (
    <main
      className={`h-screen w-screen overflow-hidden flex flex-col p-3.5 gap-3 transition-all duration-700 ${
        isCritical ? 'apple-canvas-alert' : 'apple-canvas'
      }`}
    >
      {/* 第一区：悬浮磨砂顶栏 (~7%) */}
      <TopBar
        nodes={nodes}
        activeNodeId={activeNodeId}
        onSelectNode={handleSelectNode}
        summary={displaySummary}
        range={range}
        customRange={customRange}
        onSelectRange={handleSelectPresetRange}
        onClearCustomRange={handleClearCustomRange}
        onOpenHistoryModal={() => setHistoryModalOpen(true)}
        onOpenAllMetrics={() => setAllMetricsOpen(true)}
        onOpenScrapeSettings={() => setScrapeModalOpen(true)}
        tvRotate={tvRotate}
        onToggleTvRotate={() => setTvRotate(!tvRotate)}
        lockedByAlert={lockedByAlert}
        secondsRemaining={secondsRemaining}
        mockMode={mockMode}
        appVersion={appVersion}
        appCommit={appCommit}
        runtimeInfo={runtimeInfo}
        sseConnected={sseConnected}
        isFullscreen={isFullscreen}
        onToggleFullscreen={toggleFullscreen}
        onOpenAddNode={() => {
          setEditingNodeId(null);
          setAddModalOpen(true);
        }}
        onEditNode={(nodeId) => {
          setEditingNodeId(nodeId);
          setAddModalOpen(true);
        }}
        onCopyMetrics={handleCopyMetrics}
        onTriggerScrapeNow={() => triggerScrapeNow(activeNodeId)}
      />

      {/* 第二区：4 张核心 KPI 脉冲卡 (~18.5%) */}
      <KpiRow summary={displaySummary} points={points} range={range} />

      {/* 第三区：视觉主轴 — KV 圆环压力表 (34%) & 主脉搏波形 (66%) (~44.5%) */}
      <section className="h-[44.5%] min-h-0 grid grid-cols-[34fr_66fr] gap-3">
        <KvPreemptionPanel summary={displaySummary} points={points} range={range} nowMs={nowMs} />
        <MainPulseChart points={points} preemptions={preemptions} range={range} />
      </section>

      {/* 第四区：双轴延迟趋势 (50%) & 自适应专项诊断 (50%) (~30%) */}
      <section className="h-[30%] min-h-0 grid grid-cols-2 gap-3">
        <LatencyChart summary={displaySummary} points={points} range={range} />
        <DiagnosticPanel
          activeNodeId={activeNodeId}
          summary={displaySummary}
          nodes={nodes}
          points={points}
          range={range}
          customRange={customRange}
          preemptions={preemptions}
          onSelectNode={handleSelectNode}
        />
      </section>

      <AddNodeModal
        open={addModalOpen}
        editingNodeId={editingNodeId}
        onClose={() => {
          setAddModalOpen(false);
          setEditingNodeId(null);
        }}
        nodes={nodes}
        onAdd={addNode}
        onUpdate={updateNode}
        onDelete={async (id) => {
          await deleteNode(id);
          if (activeNodeId === id) {
            setActiveNodeId('all');
          }
        }}
      />

      <HistoryQueryModal
        open={historyModalOpen}
        onClose={() => setHistoryModalOpen(false)}
        activeNodeId={activeNodeId}
        activeNodeLabel={activeNodeLabel}
        currentCustomRange={customRange}
        runtimeInfo={runtimeInfo}
        appVersion={appVersion}
        mockMode={mockMode}
        onApplyRange={handleApplyCustomRange}
        onResetLive={handleClearCustomRange}
      />

      <AllMetricsModal
        open={allMetricsOpen}
        onClose={() => setAllMetricsOpen(false)}
        summary={displaySummary}
        activeNodeLabel={activeNodeLabel}
      />

      <ScrapeSettingsModal
        open={scrapeModalOpen}
        onClose={() => setScrapeModalOpen(false)}
        current={runtimeInfo?.scrape}
        onSave={async (next) => {
          await updateScrapeSettings(next);
        }}
      />
    </main>
  );
}

export default App;
