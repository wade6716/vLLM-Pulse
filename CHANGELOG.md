# 更新日志 (Changelog)

本项目遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 规范与 [语义化版本 2.0.0](https://semver.org/lang/zh-CN/)。

每次发版只需更新根目录 `VERSION` 文件并在本文件顶部添加对应 `## [x.y.z]` 段落，推送至 `main` 分支后 GitHub Actions 将自动打 Tag、提取此处更新说明并发布 Release 与多架构镜像。

## [0.8.0] - 2026-12-31

### ✨ 新特性
- **监控节点连接配置在线编辑（全量支持动态节点与静态配置节点）**：
  - **后端接口与安全热重连（`PUT /api/nodes/{id}`）**：支持在线修改节点别名、Metrics URL 与 `Authorization` 请求头并立即重启目标采集协程，同时保持 `node.ID` 与历史趋势/分片数据不丢失。
  - **鉴权无损合并与隐私保护**：`NodeSummary` 仅暴露 `hasAuth` 布尔标记而不透出明文 Token；编辑时留空自动保留已有 `Authorization` 及 YAML 自定义请求头（如 `X-Cluster-Token`），支持通过 `clearAuth: true` 显式清除鉴权。
  - **URL 切换基线重置防尖刺**：当目标 URL 发生变更时自动重置 Counter 基线及瞬态元数据，避免切换到不同 vLLM 实例后产生虚假吞吐或抢占尖刺。
  - **静态节点修改持久化（`state.json` `nodeOverrides`）**：启用 `--data-dir` 时自动持久化通过页面修改的 `--target`/`config.yaml` 节点覆盖项；容器重启后若基础配置未变则自动恢复编辑结果，若用户直接修改了配置文件则优先以最新配置文件为准。
  - **多入口前端编辑体验**：顶栏单节点胶囊旁新增快捷编辑图标（`✎`）、自定义节点下拉菜单每行新增独立编辑入口与离线错误提示，管理弹窗升级为新增/编辑双模式面板（展示全部已配置节点、离线诊断横幅、`已配置鉴权` 徽标与一键清除鉴权开关）。

## [0.7.0] - 2026-12-25

### 🎨 全站 UI 视觉与交互系统级升级
- **Linear / Raycast 级黑曜石高光玻璃设计系统**：
  - 将画布升级为深邃黑曜石 `#050608` 多层景深背景与 `24px` 暗色点阵微纹理，所有主卡片新增顶部 `1px` 镜面高光折射边（Specular Hairline）与克制的指标主题色顶光。
  - 优化跨平台精密排版栈（Windows 下优先命中 `Inter` / `Segoe UI Variable Display` / `HarmonyOS Sans SC` / `MiSans` 并同步至 ECharts Canvas），彻底改善 Windows 环境下回退微软雅黑导致的数字松散观感。
  - 幽灵化 `InfoTip` 指标说明触发器：改为纤细 `Info` 图标，平时降噪弱化、鼠标移入卡片平滑唤醒，并升级 Portal 浮窗的顶部青光亮线与内凹公式槽。
- **自定义毛玻璃节点选择器与顶栏秩序重构**：
  - 新增基于 `createPortal` 渲染的自定义毛玻璃 `NodeSelector` 下拉菜单替换原生 `<select>`，展开即览集群总览、各节点在线状态灯、模型名、迷你 KV 进度条与实时吞吐，并集成临时节点快速添加入口。
  - 顶栏统一 `32px` 控件高度体系，重构为「品牌与节点上下文」「内凹引擎铭牌」「采样舱 + 7 档时间/历史融合舱 + 统一玻璃动作工具组（全景 / 复制5m / 全屏）」三段式秩序。
- **KPI 脉冲卡、三层刻度 KV 表盘与图表微可视化**：
  - 4 张 KPI 卡片重构为严格对称的四象限层级结构，Sparkline 升级三段式柔和渐变并新增**最新数据点实时发光锚点**。
  - `KV Cache 显存压力` 升级为三层同心精密表盘（外圈细刻度环 + 内圈 70%/85% 阈值光环 + 中层平滑渐变进度弧），并在 `cache_config_info` 容量信息条内嵌 `3px` 容量细进度槽。
  - 主脉搏图（`MainPulseChart`）7 项图例收敛为「核心 4 项 | 扩展叠加 3 项」双槽容器，搭配虚线微网格、主曲线柔光描边与下方抢占泳道独立暗色底衬；延迟图（`LatencyChart`）与深度诊断面板实现顶栏像素级水平对齐，Tooltip 升级为 P50/P95 双列并排对比。
  - 深度诊断面板（`DiagnosticPanel`）新增集群排行名次角标与渐变进度条、投机解码满额圆角底轨柱图，以及「负载画像 / 网关与进程」内嵌微型分段比例条（结束原因 5 色条、Prompt 来源条、HTTP 状态码健康条、CPU/FD 迷你水位槽）。
- **全站弹窗体验统一与无障碍补齐**：
  - 统一 `AddNodeModal`、`HistoryQueryModal`、`ScrapeSettingsModal`、`AllMetricsModal` 的高光黑曜石毛玻璃容器、弹性入场动效、内凹表单聚焦光环，并为全部弹窗补齐 `role="dialog" aria-modal="true"`、`Escape` 键与遮罩点击关闭支持。

## [0.6.1] - 2026-12-04

### 🎨 体验优化
- **优化 KV Cache 显存压力圆环跨阈值过渡动画**：为 ECharts 仪表盘 `series` 与数据项固定稳定 `id`，修复使用率跨越 `70%` / `85%` 阈值切换颜色与状态文案时进度条和百分比数值从 `0%` 重新播放的问题，改为从当前进度位置直接平滑过渡。

## [0.6.0] - 2026-12-02

### ✨ 新特性
- **深度诊断面板全周期历史查看**：
  - 在 `MetricPoint` 新增向后兼容的轻量诊断摘要 `DiagSnapshot`（`omitempty`），随 1 秒高频环、1 分钟降采样及磁盘 JSONL 分片持久化保存请求结束原因增量、Token 长度/Step Batch、Prompt 来源、Tool Calls、MFU、HTTP 网关（2xx/4xx/5xx、P50/P95、带宽）与 OS 进程/Python GC 指标，并在 1 分钟降采样中保留投机解码（`SpecDecode`）历史。
  - 深度诊断面板接入所选时间区间（`1分～7天` 及自定义历史回放），实时动态聚合展示「投机解码」「负载画像」「网关与进程」「抢占流水」区间统计，兼容升级前旧分片自动回退实时快照。
- **Prefix Cache 命中率双位置历史联动**：
  - KPI 卡片 4 升级为当前所选时间区间的均值/峰值 + 覆盖完整时间区间的可悬停趋势微图。
  - 主脉搏图（`MainPulseChart`）新增「Prefix 命中」可开关曲线（复用右侧 `0–100%` 百分比轴），支持与 KV 使用率同屏对照。
- **节能模式手动「立即刷新指标」**：
  - 新增 `POST /api/scrape/now` 接口、`Collector`/`MockRunner` 的 `TriggerNow` 与 `SSEHub.BroadcastNow()`；顶栏在线状态胶囊旁常驻刷新按钮（节能模式高亮），按需立即抓取一次且遵循自适应空闲策略（有活跃请求自动恢复高频，仍空闲则展示最新数据后维持节能）。
- **核心指标可读性增强与全盘历史回放联动**：
  - 主界面卡片、主脉搏图与深度诊断面板请求速率统一切换为每分钟（`req/min`），全景弹窗与 Markdown 导出保留 `req/s`。
  - 生成/提示词吞吐卡片新增当前所选时间区间的 **均值 / 峰值**，并在「生成吞吐」卡补充基于 `1000/TPOT(ITL)` 估算的 **单路生成速度** 与 **均出 Token**。
  - 历史回放（`custom`）模式下，KPI 脉冲卡、KV 显存压力圆环与区间抢占数、延迟顶部胶囊与深度诊断面板全盘同步切换为所选历史区间统计并展示「历史均值 / 历史回放汇总」标识。
  - 主脉搏图新增「并发/排队」历史曲线开关；KV 面板结合 `kv_cache_size_tokens × kvCachePct` 展示 **已用 / 总计 KV Tokens** 估算。
  - 将推理异常结束（`finished_reason="error"`、`abort >= 3`）与 HTTP `5xx` 纳入单节点及集群告警体系。

### 🎨 体验优化
- **实时延迟分位数连续光滑曲线**：新增自适应可空高斯平滑算法（`smoothNullableSeries`），对「首字/字间」「阶段拆解」「端到端」三视角统一启用单调三次样条平滑与短断档连续桥接（长时离线/真空闲保持断开），并在悬停 Tooltip 中保留未平滑原始精确延迟值。
- **全区间交互式 KPI 趋势微图**：4 张 KPI 卡片底图由固定近 60 点升级为覆盖当前所选完整时间区间，并支持悬停查看任意时间点精确数值。

## [0.5.0] - 2026-11-30

### ✨ 新特性
- **自适应采集频率（空闲自动降频 / 活跃立即提频）**：
  - 按节点独立维护活跃/空闲状态机：连续无有效请求（`running == 0 && waiting == 0` 且无新增 Token/完成请求）达 `idle_after`（默认 `30s`）后，自动将 `/metrics` 轮询降至 `idle_interval`（默认 `10s`）；一旦任意一次采集检测到请求或 Token 增量，立即恢复活跃间隔（默认 `1s`）。
  - 修正滑窗统计 `aggregateWindowLocked()` 的变步长时长计算，确保空闲切换至活跃时 5s/30s 吞吐与 QPS 准确无尖刺；`--mock` 同步支持自适应演示。
- **在线热调整 `/metrics` 采集间隔与全量配置**：
  - 顶栏在线状态胶囊实时展示当前生效频率与模式（`1s` 或 `节能 10s`），点击可弹出 `ScrapeSettingsModal` 在线调整活跃间隔（`200ms~60s`）、自适应开关、空闲降频间隔与空闲判定时长。
  - 新增 `GET /api/settings/scrape` 与 `PUT /api/settings/scrape` 接口并在 `state.json` 中持久化运行时配置；同步新增 `--adaptive-scrape`、`--idle-interval`、`--idle-after` CLI 参数、对应 `VLLM_PULSE_SCRAPE_*` 环境变量及 YAML 配置项。
- **主屏突出展示已完成请求数**：
  - 基于 `vllm:request_success_total` 在 `MetricPoint` 新增 `deltaRequests` / `totalRequests`，在「并发与排队」KPI 卡片突出展示 **累计已完成请求数 + 窗内新增增量**，并同步至 Markdown 导出报告。

### 🐛 修复与体验优化
- **修复延迟分位数卡片文字裁切与 Y 轴溢出**：将 `实时延迟分位数` 头部优化为「标题 + 三视角切换」与「可开关指标数值胶囊」双行排版，并将 ECharts 左右 Y 轴标题向内对齐、增大左右边距，彻底消除中屏裁切与轴名溢出。
- **KV 配置数值格式化**：将 `kv_cache_max_concurrency` 格式化为两位小数（如 `2.28x`），避免超长浮点挤占版面。

## [0.4.0] - 2026-11-30

### ✨ 新特性
- **全量 vLLM V1 / HTTP 网关 / 进程运行时指标扩展与全景视图**：
  - **后端采集引擎（`internal/metrics/`、`internal/collector/mock.go`）**：新增请求 QPS 与结束原因（`stop`/`length`/`abort`/`error`/`repetition`）、真实单 Token 耗时 TPOT（`vllm:request_time_per_output_token_seconds`）、全链路阶段延迟（E2E / Queue / Prefill / Decode / Inference）、Token 长度与 Step Batch 分布（`request_prompt_tokens`、`request_generation_tokens`、`request_prefill_kv_computed_tokens`、`iteration_tokens_total`、`request_params_*`）、Prompt 来源拆解、外部/多模态缓存、`cache_config_info`、`engine_sleep_state`、`tool_call_parser_invocations_total`、MFU 估算、HTTP 网关（2xx/4xx/5xx、高精耗时、流量与路由明细）及 OS 进程/Python GC 运行时指标，全量覆盖首次采集基线归零与重启保护并支持集群聚合。
  - **前端大屏与全景视图**：新增顶栏 **休眠状态胶囊** 与 **全景** 指标弹窗（`AllMetricsModal`，6 大分类 1Hz 实时检视全部原始指标）；KPI 卡片补充 QPS、均入 Token、排队 P50/截断计数与累计省算；KV 面板新增 `cache_config_info` 容量配置条；主脉搏新增可开关 **请求 QPS** 曲线；延迟卡片升级为 **首字/字间（含 TPOT 对比）/ 阶段拆解 / 端到端** 三视角；右下角升级为 **集群排行 / 投机解码（补全 Draft 与 Accepted 速率）/ 负载画像 / 网关与进程 / 抢占流水** 多标签诊断面板；同步升级 AI Agent Markdown 导出报告。

### 🎨 体验优化
- **主脉搏视觉优化（KV 曲线平滑与独立抢占频率柱状图）**：
  - 将 KV 使用率曲线升级为自适应平滑连续实线（悬停提示保留原始精确值与 85% 高危区标记），并将抢占事件重构为下方联动时间轴的分桶频率柱状图与峰值标签，避免高负载抢占风暴遮挡主曲线。

## [0.3.0] - 2026-11-30

### ✨ 新特性
- **容器重建持久化存储与自动清理（`internal/storage/`）**：
  - 新增纯 Go 零依赖本地分片持久化（`history/<node>/YYYY-MM-DD.jsonl`、`preemptions/<node>/YYYY-MM-DD.jsonl` 与原子 `state.json`），容器重建挂载 `/data` 卷即可完整保留历史指标、抢占事件与动态节点，保持 Docker 镜像 `< 15 MB`。
  - 默认最长保存 **`1d`（1 天）**，最长支持 **`7d`（7 天）**；后台自动执行过期分片 TTL 清理与 `max_disk_mb` 磁盘配额淘汰。
  - 全量参数支持 **YAML / `VLLM_PULSE_*` 环境变量 / CLI 参数** 三层配置覆盖（监测频率 `scrape.interval`、数据目录、保存周期、清理频率、落盘频率与磁盘配额）。
- **自定义历史时间范围查询与一键导出**：
  - 顶栏时间窗新增 **`7天`** 档位及 **`历史`** 查询弹窗（支持快捷时段与自定义 `开始/结束时间` 回放）。
  - 支持在实时模式（`复制5m`）与历史回放模式（`复制区间` / 弹窗内 `一键复制该时段`）下，一键生成按窗口跨度自适应聚合步长的 AI Agent 友好型 Markdown 诊断报告并复制到剪贴板。

## [0.2.0] - 2026-11-30

### ✨ 新特性
- **一键复制近 5 分钟指标（AI Agent 友好格式）**：在顶栏新增 `复制5m` 按钮，点击后自动拉取当前视图（集群汇总或单节点）近 5 分钟的高频数据，生成结构化 Markdown 诊断报告并写入剪贴板（含统计摘要表、多节点状态/投机解码诊断、抢占事件明细与 15 秒步长采样轨迹，兼容内网非 HTTPS 剪贴板回退）。

### ⚙️ 工程与文档
- 新增 [AGENTS.md](AGENTS.md) 项目规范与发版复用知识库，并将 `AGENTS.md` 加入 `ci.yml` 的 `paths-ignore`。

## [0.1.0] - 2026-11-27

### ✨ 新特性
- **纯远程指标驱动**：并发轮询多台 vLLM 实例的原生 `/metrics` 接口（默认 `1s` 周期、`2s` 超时），支持 YAML 多节点配置、自定义鉴权 Header（含 `${ENV_VAR}` 环境变量展开）及页面动态增删临时节点。
- **V0 / V1 指标兼容与计算引擎**：
  - 自动兼容 `kv_cache_usage_perc` / `gpu_cache_usage_perc`、`prefix_cache_*` / `gpu_prefix_cache_*`、`inter_token_latency_seconds_bucket` / `time_per_output_token_seconds_bucket` 及多 `engine` 聚合。
  - 内置首次采集基线归零与容器重启重置保护（`curr < prev` 或 `*_created` 变更），彻底消除历史累加误报与负值尖刺。
  - 基于双层内存 Ring Buffer（1s 高频环 + 24 小时 1m 降采样环）提供 `1分 / 5分 / 15分 / 1时 / 6时 / 24时` 6 档时间窗口、近 30s Prefix Cache 命中率（`空闲` 除零保护）、TTFT/ITL P50/P95 线性插值以及投机解码自动探测面板。
- **Apple Pro Dark 全中文监控大屏**：
  - `100vw × 100vh` 零滚动条布局、macOS 毛玻璃卡片、Apple Watch 开放式 KV 压力圆环、双 Y 轴 TTFT/ITL 延迟对比及 `tabular-nums` 等宽数字。
  - 内置 `InfoTip` 指标词典悬浮窗、图表图例自由开关、网页 Favicon、文本自由复制与大屏 30s 自动轮播 + 异常节点锁定。
- **内置 `--mock` 仿真模式**：无需 GPU 即可完整模拟正常推理、KV 飙升至 90%+、抢占红线尖刺、Prefix Cache 空闲态与投机解码。
- **单二进制与超轻量容器交付**：前后端通过 `go:embed` 编译为约 9 MB 单二进制，多阶段 `scratch` 镜像 < 15 MB。
