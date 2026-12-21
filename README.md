# 本机研发监控 v0.2.0

目前在本机运行。菜单栏仪表图标打开只读面板，显示 Mac 硬件、模型服务、Agent 活动、采集时间、过期状态及近期变化。本机 PostgreSQL 保存当前状态与历史。项目当前不依赖外部服务器。

## 使用

1. Finder 打开本目录，双击 `启动监控.command`。首次运行需要 Homebrew Node、macmon、Xcode Command Line Tools 及 npm 依赖。本次已安装依赖并完成编译。
2. 点击 macOS 菜单栏的仪表图标，再次点击收起。右键菜单可以退出监控，也可在启动终端按 Ctrl+C 停止。
3. 浏览器备用入口为 <http://127.0.0.1:17433/>。

启动器只管理自己启动的 Node 网关／采集、专属 PostgreSQL 实例及面板。默认 PostgreSQL 端口 17432、HTTP 端口 17433。数据库仅允许本机连接，网关仅绑定 IPv4 回环。无需 root，未修改系统服务、自启动、开发工具或共享 Hook。

```sh
cd ~/Documents/ChatGPT/开发/personal-dev-monitor
./启动监控.command
```

## 采集与存储

- 3 秒持续采集一次 `macmon` CPU 活跃率、内存使用、内存压力等级、内存压力百分比及 Swap。`vm_stat` 提供实际被压缩器占用的物理页。内存使用与压缩物理页存在重叠，数值不应相加。
- 约 1 秒查询默认 Ollama（11439）、TTS API（8765）、TTS Web（7860）、Voice Studio（4192）的回环端口；Ollama `/api/ps` 及 TTS `/v1/models` 在返回可解析列表时提供是否加载模型。其他 Web 服务仅判断监听端口，运行不代表当前推理任务已经加载模型。每 5 秒检查 `llama-server`／`llama-cli` 的可执行文件名称；不读取进程参数。
- 服务变化时记录离散事件，稳定时每 5 秒更新快照。每个对象超过 12 秒未更新即过期。硬件采样在网关离线时只保留内存中的最新值，离散事件则写入 `data/events.jsonl`，恢复后按顺序确认。UUID 去重，快照根据实际采集时间更新，较旧的数据仍可保留为历史。正常时事件和当前快照在同一 PostgreSQL 事务中写入。
- `entities`、`current_snapshots`、`events`、`metric_samples` 为四张表。历史指标保留 30 天，每小时清理一次；事件保留用于复盘。`LISTEN/NOTIFY` 触发 SSE 刷新，重连和周期性备用刷新通过完整 Overview 恢复。
- HTTP 主要 API 为 `POST /api/v1/snapshots`、`POST /api/v1/events`、`POST /api/v1/agent-events`、`GET /api/v1/overview`、`GET /api/v1/stream`。请求结构由 `src/gateway.mjs` 中 allowlist 验证。没有完整进程命令行、模型名称列表、文件路径或工作内容上报。

## 运维

- 关闭启动器后，数据库、网关、采集均退出。重启使用同一 `data/`。数据库凭证由启动器生成并存在此目录内，禁止版本管理或共享。常规备份在停止监控后复制整个 `data/` 到受保护的备份位置。
- 可用 `MONITOR_DATA`、`MONITOR_PG_PORT`、`MONITOR_PORT` 指定独立数据目录和端口，`MONITOR_OLLAMA_PORT`、`MONITOR_TTS_PORT` 指定 Ollama/TTS API 监听端口；在测试或多实例中三个端口和目录应互不冲突。
- 本机使用 `embedded-postgres` 封装包及 PostgreSQL 18.7 二进制，npm lock 固定依赖。将来迁移内网 PostgreSQL 时复用 `schema.sql`、网关和采集逻辑；部署访问控制、认证与传输加密需要根据真实服务器确定。目前的回环访问限制不适用于远程部署。
- 验收入口为 `npm test`（独立 PostgreSQL 事务、通知、恢复、数据约束），以及 `node test/collector-integration.mjs`（独立 Ollama 实例、离线缓冲与过期，需现有本机 Ollama 运行时）。测试不访问生产数据库。请看 [VALIDATION.md](VALIDATION.md) 的已验及未验范围。

## Agent 活动监控

已在本机安装并信任 Codex 用户级 Hook，并安装 Antigravity 用户级 Hook。只采集位于下列开发目录的本地会话活动（采用实际项目目录的短标签）：

- `~/Documents/ChatGPT/开发`、`~/Documents/ChatGPT/3d建模`
- `~/Developer/repos`、`~/Developer/dev-context`、`~/Developer/workspace`

Agent 会话/轮次/工具调用采用哈希标识，事件只含时间、类型、项目短标签及限定工具类别。观察到审批请求时显示审批请求，下一次生命周期事件更新状态；执行中或审批状态连续 3 分钟没有事件时标记「状态未确认」。Antigravity 的 `executionNum` 只在实际 Stop 中观测到，执行中暂时没有原生轮次标识。当前活动基于 Hook 数据，无法恢复启用前的历史。Hook 安装前已打开的会话需要在后续新会话或相应配置加载后观察。位于授权目录之外的项目、播客工作目录及未映射的外部 Worktree 不采集。

Hook 只在本地原子写入 `data/agent-inbox/`。多个 Agent 可同时写入；网关关闭时仍可缓冲，恢复后入库并确认。最新状态和事件复用原四张表，Agent 通过独立类别区分。收起或退出菜单栏程序不会卸载 Hook；若只停监控，文件缓冲会继续积累。格式不合规的缓冲记录移入 `data/agent-rejected/`，不上传。超过 4 MiB 的原始 hook payload 会被跳过，私密正文不落盘。

关闭或恢复 Hook 的维护入口（只调整该监控的声明）：

```sh
python3 hooks/install.py --disable
# 如需重新启用已授权范围
python3 hooks/install.py --root "$HOME/Documents/ChatGPT/开发" \
  --root "$HOME/Documents/ChatGPT/3d建模" --root "$HOME/Developer/repos" \
  --root "$HOME/Developer/dev-context" --root "$HOME/Developer/workspace"
```

用户级 Hook 文件为 `~/.codex/hooks.json` 和 `~/.gemini/config/hooks.json`。CLI `/hooks` 可查看并重新审核 Codex Hook。只在确实需要单项目试点时使用 `hooks/install.py --workspace`；全局和项目 Hook 同时接入同一项目会重复记录事件。

自动复验补充 `npm test`（包含多 Agent 隔离、隐私、状态、队列、数据库迁移）、`python3 test/resource-probe.py`（生产监控进程树的五分钟观察）、`node test/model-load-integration.mjs`（隔离真 TTS 模型加载及卸载，在内存压力正常时执行）。`python3 test/app-server-probe.py` 查看 Codex App Server 在两项目的 Hook 信任状态，加 `--turn` 可跑一次实际合成任务。Phase 0 的临时实验仍保存在 `phase0/`。
