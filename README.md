# 本机研发监控 v0.1.0

第一版在本机运行。菜单栏仪表图标打开只读面板，显示 Mac 硬件、模型服务、采集时间、过期状态及近期服务变化。本机 PostgreSQL 保存当前状态与历史。项目当前不依赖外部服务器。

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

- 3 秒持续采集一次 `macmon` CPU 活跃率、内存使用、内存压力等级、系统内存空闲百分比及 Swap。`vm_stat` 提供实际被压缩器占用的物理页。内存使用与压缩物理页存在重叠，数值不应相加。
- 约 1 秒查询默认 Ollama（11439）、TTS API（8765）、TTS Web（7860）、Voice Studio（4192）的回环端口；Ollama `/api/ps` 及 TTS `/v1/models` 在返回可解析列表时提供是否加载模型。其他 Web 服务仅判断监听端口，运行不代表当前推理任务已经加载模型。每 5 秒检查 `llama-server`／`llama-cli` 的可执行文件名称；不读取进程参数。
- 服务变化时记录离散事件，稳定时每 5 秒更新快照。每个对象超过 12 秒未更新即过期。硬件采样在网关离线时只保留内存中的最新值，离散事件则写入 `data/events.jsonl`，恢复后按顺序确认。UUID 去重，快照根据实际采集时间更新，较旧的数据仍可保留为历史。正常时事件和当前快照在同一 PostgreSQL 事务中写入。
- `entities`、`current_snapshots`、`events`、`metric_samples` 为四张表。历史指标保留 30 天，每小时清理一次；事件保留用于复盘。`LISTEN/NOTIFY` 触发 SSE 刷新，重连和周期性备用刷新通过完整 Overview 恢复。
- HTTP 的四个 API 为 `POST /api/v1/snapshots`、`POST /api/v1/events`、`GET /api/v1/overview`、`GET /api/v1/stream`。请求结构由 `src/gateway.mjs` 中 allowlist 验证。没有完整进程命令行、模型名称列表、文件路径或工作内容上报。

## 运维

- 关闭启动器后，数据库、网关、采集均退出。重启使用同一 `data/`。数据库凭证由启动器生成并存在此目录内，禁止版本管理或共享。常规备份在停止监控后复制整个 `data/` 到受保护的备份位置。
- 可用 `MONITOR_DATA`、`MONITOR_PG_PORT`、`MONITOR_PORT` 指定独立数据目录和端口，`MONITOR_OLLAMA_PORT` 指定自己的 Ollama 监听端口；在测试或多实例中三个端口和目录应互不冲突。
- 本机使用 `embedded-postgres` 封装包及 PostgreSQL 18.7 二进制，npm lock 固定依赖。将来迁移内网 PostgreSQL 时复用 `schema.sql`、网关和采集逻辑；部署访问控制、认证与传输加密需要根据真实服务器确定。目前的回环访问限制不适用于远程部署。
- 验收入口为 `npm test`（独立 PostgreSQL 事务、通知、恢复、数据约束），以及 `node test/collector-integration.mjs`（独立 Ollama 实例、离线缓冲与过期，需现有本机 Ollama 运行时）。测试不访问生产数据库。请看 [VALIDATION.md](VALIDATION.md) 的已验及未验范围。

第一版的 Agent Hook 实验只保存在 `phase0/`，未接入日常 Agent 或现有 `dev` 命令。现有项目和共享上下文继续按原入口维护。
