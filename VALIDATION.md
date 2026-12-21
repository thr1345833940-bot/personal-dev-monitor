# 技术验证与验收记录

日期 2026-12-21。用户确认 Phase 0 和第一版本均先以本机环境为目标，外部服务器后续处理。所有故障注入使用独立数据库、独立网关和独立 Ollama 测试实例。

## Phase 0

| 项目 | 结果与证据 |
|---|---|
| 既有环境 | Mac17,3 / Apple Silicon M5 / 16 GiB；本机已有 `macmon`、Node、Swift、独立 Ollama 0.40.22、Qwen3-TTS Web/API、Voice Studio、共享 `dev-context` 与 `dev memory`。没有现成 PostgreSQL CLI 或本机 Homebrew PostgreSQL。复用现有环境，新增项目专属嵌入 PostgreSQL。 |
| Codex CLI | 实装 0.179.0-alpha.5.1，ChatGPT 桌面 26.1215.41732。临时、只读、合成任务退出码 0，JSON 流实取 `thread.started`、`turn.started`、`item.started`/`item.completed`、`turn.completed`。`SessionStart`、`PreToolUse`、`PostToolUse`、`Stop` Hook 实际触发。 |
| Antigravity CLI | 实装 agy 1.6.1，Antigravity 桌面 2.42.0（日常中文版启动器和主应用进程均存在）。独立 CLI 合成任务退出码 0，JSON 流实际获得 `init`、`step_update`、`result`。临时 `.agents/hooks.json` 的 `SessionStart`、`PreToolUse`、`PostToolUse`、`Stop` 实际触发。 |
| Agent 桌面 | 尚未验证原生桌面会话的 Hook 与 CLI 的支持差异。官方文档描述与 CLI 实测为后续设计线索。没有更改全局 Hook、读取转录或保存 Prompt、工具参数、工具结果。 |
| 硬件 | 非 root 实际采样通过；工作会话的外层沙箱阻止部分 `sysctl`、`ps` 和 `macmon` 能力，经正常本机进程权限验证通过。样例 CPU 活跃 27.53%，使用 13,819,641,856 B、压缩器占用 5,608,734,720 B、Swap 使用 3,808,428,032 B、内存压力等级 0。 |
| 已知服务 | 既有 Ollama 二进制、专用回环端口、临时空模型目录。实际离线→启动→离线均识别，启动探测耗时 0.427 秒。未加载 9B 权重，以控制现有高内存与 Swap 压力。 |
| 数据链路 | 真 PostgreSQL 18.7 的独立集群实测：HTTP POST → 事务写入 → NOTIFY → SSE 接收 5 ms；重复提交、网关/数据库重启、连接不可用及重读快照通过。没有测试跨机器物理网络。 |
| 非阻塞缓冲 | 临时 JSONL 100 条事件追加约 2.01 ms，模拟连接不可用后的 100 条记录全部保留。生产采样与上传使用分离的异步循环，开发命令不依赖网关。 |
| 展示方式 | Swift / AppKit NSStatusItem + 原生弹窗可显示与动态刷新，最初异步收起检查失败，关闭弹窗动画后通过最终版本的真实显示和收起。使用菜单栏便捷呼出；没有启用全局快捷键或辅助功能权限。 |

### 实取的 Hook 数据结构（仅字段名）

- Codex：`SessionStart` 有 `session_id`、`source`；工具前后 Hook 有 `session_id`、`turn_id`、`tool_use_id`、`tool_name`；`Stop` 有 `session_id`、`turn_id`。CLI JSON 流的 `turn.started` 仅有类型字段，因此需要 Hook 补充明确轮次 ID。
- Antigravity：`SessionStart` 有 `conversationId`、`rootConversationId`；工具 Hook 有 `stepIdx`、`toolCall`；`Stop` 有 `executionNum`、`fullyIdle`。CLI 与 Codex 的标识和粒度不同。尚未验证 Antigravity 跨多轮 ID 一致性及桌面端。
- 两者 Hook payload 另包含私密正文或工具信息，实验只输出键名；未来上报必须按允许字段映射。

文档依据：[Codex Hooks](https://learn.chatgpt.com/docs/hooks)、[Antigravity Hooks](https://antigravity.google/docs/hooks/?tab=cli)。实际脚本保存在 `phase0/`，与正式实现分开。

### Phase 1 实现决策

保留 PostgreSQL、HTTP、LISTEN/NOTIFY、SSE 和完整快照恢复路线；在本机采用项目专属数据库和单 Node 进程内相互独立的采集、上传和网关循环。用已有 macmon 和非 root `vm_stat`、回环 HTTP、可执行文件名称采样，菜单栏原生弹窗内用轻量 WebView 渲染。暂不接入原有 Agent Hook 或修改模型入口。

## 第一版本实际验收

| 场景 | 实测状态 |
|---|---|
| 真实入口 | `启动监控.command` 启动正式目录的独立数据库、网关及菜单栏程序成功。`/api/v1/overview` 实取本机 16 GiB、CPU 15.62%、内存使用 13,737,345,024 B、压缩 5,683,019,776 B、Swap 3,758,096,384 B；Voice Studio 正在运行，Ollama / TTS API / TTS Web 未运行。 |
| 原生面板 | 用最终编译程序 `--probe` 驱动同一显示及收起方法，结果 `visible=true connection=● 已连接`、`closed=true`。菜单栏鼠标点击和右键退出仍待人工日常使用核验。 |
| 硬件历史 | 真实采集成功；独立 PostgreSQL 集成测试核实样本写入、相同时间样本去重。30 天清理语句已实现，尚未等待真实 30 天。 |
| 真实服务启停 | 隔离 Ollama 启动后，健康检查成功至监控状态更新约 415 ms；服务结束后测试网关不可用，事件留在 JSONL 中，网关恢复后恰好写入一次。没有通过真正模型加载／卸载权重进行验证。 |
| 数据约束 | `npm test` 使用独立真数据库通过：重复 UUID 只保留一次，迟到旧快照不覆盖新快照，迟到事件保存历史，重复指标去重，包含不允许的字段（模拟命令行）请求返回 400。 |
| 链路重启 | 隔离 PostgreSQL 停止后 Overview 返回 503、重启后恢复。独立网关关闭时请求失败，重新启动后 SSE 连接和当前快照恢复。真实事务到 SSE 5–6 ms。 |
| 采集异常 | 独立采集器停止后，硬件最后采样时间超过 12 秒。面板根据采集时间将过期值淡化并显示状态；真实用户设备上的长时间异常展示待观察。 |
| 资源 | 最终启动后的后台瞬时 CPU 合计约 0.3%，进程树 RSS 算术合计约 268 MiB（含 Node、macmon、PostgreSQL 主/子进程和未展开面板；共享物理页可能重复计数，未计入 WebKit 单独服务进程）。尚未长期测试持续运行或高负载内存影响。 |
| 隐私 | 强制 payload 字段验证；进程采样仅可执行文件名称，状态通道只传布尔值和硬件数字，以回环访问。未记录全量进程命令行、环境变量、凭证、Agent 输入输出。 |

### 尚未验证与已知限制

- 暂无外部服务器、跨机器断网、跨机器部署验收。现有本机服务没有被中断，无生产数据库变更或云端发布。
- Agent 桌面 Hooks、模型主动事件接入、实际 Ollama/TTS 权重加载卸载、其他 Python 进程中运行的批量 TTS／ForcedAligner 状态尚未验证或纳入。仅凭端口可用不能辨识所有服务实例，自定义端口需另配置；llama.cpp 的真实运行状态变化仅实现了可执行文件采样，未加载权重实测。
- JSONL 采用单采集器追加与确认后原子替换。对于意外掉电期间最后一次写入、磁盘写满、多个采集器共用目录、严重时钟回拨，尚未做故障注入。不要共用同一个数据目录。硬件旧采样在网关离线期间会被后续值替代；采集器自身停止期间发生又结束的服务变化无法回补。
- macOS 16 GB 开发环境的完整资源验收需要在日常开发和模型运行中持续观察。当前仅完成主动短测及后台瞬时样本。

## 复验入口

```sh
npm test
node test/collector-integration.mjs
./启动监控.command
# 后端已启动时，在单独终端执行短时真正弹窗测试
build/monitor-panel --probe
```

## Phase 2 — Agent 活动监控 v0.2.0

日期 2026-12-21。用户确认项目级试点通过后，接入全部现有开发工作区。仅新增两个 Agent 的用户级监控 Hook，允许路径见 README。试点均为无副作用 `printf` 合成任务，不使用已有对话正文；原 v0.1 数据保留。

| 验收项 | 实测结果 |
|---|---|
| Codex CLI 隔离试点 | 退出 0，12.65 秒；实取 SessionStart、UserPromptSubmit、Pre/PostModelRequest、Pre/PostToolUse、Stop、SessionEnd 共 10 条事件。工具前后 ID 一致，轮次 ID 来自原生 `turn_id` 的哈希。 |
| Antigravity CLI 隔离试点 | 退出 0，13.12 秒；会话开始、模型前后、工具前后及 Stop 共 8 条。原生 `executionNum` 只在 Stop 中观察到；运行时用事件顺序和会话关联。 |
| Antigravity 桌面隔离试点 | 实际从应用中新建仅含临时目录的项目，执行无副作用命令并获得 8 条同类 Hook 事件，任务完成。 |
| Codex 本机 App Server 与全局 Hook | 系统禁止自动操作 Codex 桌面界面，未作原生 GUI 新会话实测。通过真实 CLI `/hooks` 审核并启用本监控的 10 条用户级 Hook，再用本机 App Server 的 `hooks/list` 读取 personal-dev-monitor 和 qwen3-tts-local，均返回 10 条 trusted。App Server 临时只读任务 `turn/completed`，9 组 `hook/started`/`hook/completed`；对应事件经真实监控后台入库。 |
| Antigravity 正式工作区全局 Hook | 在已运行的桌面应用中新建 personal-dev-monitor 项目会话，未使用项目级 Hook。正式网关实际连续读得状态 `running/model_start` → `idle/turn_stop`，事件包含工具开始、工具结束；无需重启该桌面应用。 |
| 真实正式数据库升级 | v0.1 schema 增量扩展实体类别，既有硬件数据保留；生产库实际读出 622 条硬件历史指标，时间跨度 33.9 分钟，另有 19 条 Agent 事件、3 个会话（含验收和 CLI 审核会话）。此次升级沿用正式目录数据及原端口。 |
| 最终正式菜单栏 | 正常启动器重新启动 v0.2 后，真实 WKWebView 回执为 `visible=true connection=● 已连接 | 0 执行中 | 3 | 内存压力 正常 · 48% | overflow=0`，收起 `closed=true`。三个真实会话均可读取，横向无溢出。 |
| 隔离集成回归 | `npm test` 5 项全通过：20 并发 Hook、敏感字段拒绝及目录限制、轮次状态、旧数据库 schema 兼容、重复/迟到事件、数据库与网关重启、离线缓冲重传、SSE、既有硬件事件与历史。实际 hook→本机文件→真 PostgreSQL→SSE 延迟 261–267 ms；19 条正式 Agent 事件来自真实测试。原 `node test/collector-integration.mjs` 继续通过，独立 Ollama 启动识别 413 ms。 |
| Hook 开销和范围 | 20 个并发写入都完成且 ID 唯一；在高内存压力下 12 个逐次真实 Python Hook 调用的中位 74.3 ms、最大 98.3 ms。测试证明作用域之外不产生事件、无网关访问、私密正文／原始 ID／命令／工具参数／转录路径均未写入，写入失败返回正常 `{}`。超过 4 MiB 的原始 payload 跳过，硬杀或磁盘耗尽可能丢失尚未发布的单个事件。试验证明禁用和再次安装可保留无关 Hook。 |
| 持续资源 | 正常启动入口的新实例五分钟共 11 个间隔 30 秒的进程树样本，CPU 瞬时中位 1.1%、最大 3.7%，RSS 算术合计中位 111.0 MiB、最大 119.1 MiB，硬件数据最大年龄 3.08 秒。期间内存压力等级均为 1，RSS 存在共享页重复统计且未计独立 WebKit 服务进程；不能直接与 v0.1 瞬时样本比较。已有硬件历史跨度 33.9 分钟，15:45 后最终只读复核为 1,376 条指标、71.7 分钟，仍需长期日常观测。 |
| 模型实际权重验收 | 首次检查内存压力等级 1，跳过加载；稍后等级 0 时，在独立 PostgreSQL/HTTP/TTS 端口启动真实 1.7B CustomVoice 8bit 验收，压力回升后自动结束测试。15:45 复核压力恢复正常、使用内存较前次下降后，再运行一次守护测试：真实语音请求返回有效 RIFF WAV，监控读取到 `loaded=true`（响应后轮询读取 2 ms），确认真实权重加载状态通过。卸载验收期间压力再度告警，守护器仅停止测试服务，未观测到保持 API 运行且 `loaded=false`，真实卸载仍待复验。两次测试的 17564、17565、17566 监听均已关闭，正式监控继续运行。后续内存充裕时用 `node test/model-load-integration.mjs` 复验卸载。 |
| 内存压力显示准确性 | 发现 v0.1 将 macmon `pressure_percent` 误标为空闲百分比。系统实际样例压力 69%、OS 空闲 32%，核对 macmon 的 [字段说明](https://github.com/vladkens/macmon/blob/main/readme.md) 后修正为压力百分比，历史原始数值无需改动；压力字段不可用时使用 null 并继续采集硬件数据。 |

### Phase 2 范围与限制

- 当前 Agent 状态来自 Hook 所观察的事实，活动超过三分钟无事件时显示「状态未确认」。审批请求转移逻辑由测试数据验证，尚未制造用户真实审批或人为中断来触发这些事件。Antigravity 未获得单独的原生 SessionEnd Hook。Codex 当前已经打开的桌面会话可能需新建会话后才应用用户级配置，未通过被禁止的 GUI 自动操作验证。
- 仅使用本机回环、允许的开发目录和专属项目数据库。Agent 单元和事件均使用哈希标识，不读取会话转录。外部服务器、跨机网络、外部或未映射 Worktree 及后续项目任务关联未纳入。本阶段不更改其他项目源码，也不启动真实用户模型负载来制造压力。
- v0.2 安装后全局 Hook 在监控关闭时仍可写入文件缓冲，`python3 hooks/install.py --disable` 可停用本项目的 Hook，重启 Agent 会话生效。只有本机 Hook 配置与项目源文件的绝对路径相连；配置不推送到仓库。
