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
