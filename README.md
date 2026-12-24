# yingdao-mcp

让 Codex、Claude Desktop、Cursor 等 MCP 客户端连接影刀 RPA。仓库包含三个独立组件：

| 使用场景 | 入口 | 依赖 / 环境 |
| --- | --- | --- |
| 在 Windows 上连接运行中的影刀 Studio（`yingdao` / `xbot-bash`） | [Studio 代理](server.py) | Python 3.7+ 标准库；影刀 6.3.x、6.4.x |
| 直连影刀数据连接器与控制台官方 API 排错、加协作、切客户端（`yingdao_ops`） | [Ops API MCP](yingdao-ops-mcp/README.md) | Node.js（零依赖）；Windows（UI 切换脚本） |
| 在 Mac 上查看、预览和编辑本地流程 | [本地流程编辑器](macos/README.md) | Python 3；影刀 1.22.20，明文 `package_version = 2` 工程 |

配套 Agent Skill：[skills/yingdao-connector-debug/SKILL.md](skills/yingdao-connector-debug/SKILL.md)（排错 SOP 与 MCP 路由；注意装 Skill **不会**自动注册 MCP Server，请按下面步骤同时配置 `yingdao` 与 `yingdao_ops`）。

## 数据连接器排错套装（`yingdao_ops` + `yingdao` + Skill）

若要让任意 Agent 按完整排错闭环自动调用影刀 MCP，请完成三步：

1. **配置账号**：复制 `yingdao-ops-mcp/.env.example` 为 `yingdao-ops-mcp/.env`，填入本地账号密码（`.env` 已忽略，切勿提交到仓库）。
2. **同时注册双 MCP**：参考 [examples/claude-desktop.json](examples/claude-desktop.json) 或 [examples/codex-config.toml](examples/codex-config.toml)，把 `yingdao`（`server.py`）与 `yingdao_ops`（`yingdao-ops-mcp/server.mjs`）都写入客户端配置并重启客户端。
3. **安装 Skill**：将 `skills/yingdao-connector-debug/` 复制到你的 Agent Skills 目录，开工后可先让 AI 跑 `ops_health_check` 与 `xbot-bash app info` 自检。

> 注：`SKILL.md` 中引用的可选伴随技能 `yingdao-rpa-dev` 尚未收录进本仓库，不影响排错 MCP 主流程。

## macOS 本地流程编辑器 0.2.0

从本地工程读取指令，可增删日志、注释、无参数子流程及其调用。不需要 Studio 开放 MCP 端口。默认只读，写入功能需单独启用。请先用独立测试应用验证，写入前关闭设计器并等待同步完成。

克隆仓库后，在仓库根目录用合成样例试跑。以下命令不会读取你的影刀应用。

```sh
cd macos
python3 -B flow_local.py index
python3 -B flow_local.py preview example.json
python3 -B -m unittest -q
```

[Mac 安装与 MCP 配置](macos/README.md) · [空白应用示例](macos/blank-demo.json) · [设计器实测记录](macos/STUDIO-TEST.md) · [MIT 许可](LICENSE)

## Windows Studio 代理

把 **影刀 Studio（ShadowBot）** 内置的 MCP 端点接到任意 MCP 客户端（Codex、Claude Desktop、Cursor、Cline 等）的 stdio 代理。

影刀 Studio 在本地回环地址上开了一个内部 MCP 端点，**端口每次启动都会变**，6.4.x 起还要求每个请求带上会话头。这个代理负责：自动找端口、自动握手、自动维持和重建会话，客户端只需要连一个本地 stdio 进程。

只用 Python 标准库，Python 3.7+，无需安装任何依赖。

## 版本适配

| 项目 | 6.3.x | 6.4.x（当前） |
|---|---|---|
| 路径 | `/api/v1/mcp` | `/api/v1/copilot-mcp/mcp` |
| `serverInfo.name` | `shadowbot-mcp-http` | `xbot-copilot-mcp` |
| 会话头 | 无 | 必须 `Mcp-Session-Id` |
| 工具 | 40 个 `app.*` / `flow.*` | 2 个：`xbot-bash`、`execute_cell` |

代理会**两种都探测**，先试 6.4.x 再试 6.3.x，所以同一份代码在两个版本上都能用。

## 原理

1. **端口发现**（按顺序，命中即止）
   - `STUDIO_MCP_URL` 环境变量
   - 上次成功的端点缓存 `%LOCALAPPDATA%\yingdao-mcp\endpoint.cache`
   - `%TEMP%\shadowbot*.port`（Studio 自己写的端口提示文件）
   - `netstat` 中 ShadowBot 进程（`ShadowBot.Shell` 等）的监听端口
   - 其余回环监听端口（兜底，受 `STUDIO_MCP_MAX_PORTS` 限制）

   每个候选都用一次 `initialize` 握手验证，必须返回影刀的 `serverInfo.name` 才算命中，探测产生的临时会话会 `DELETE` 掉。
2. **会话管理**：转发客户端的 `initialize`，捕获响应头里的 `Mcp-Session-Id`，之后每个请求都带上它。
3. **自动恢复**：上游返回 `-32001 Unknown or expired MCP session`、`404`（端口变了）或连接失败时，清空会话、重新发现、重新握手，再重放原请求（最多 3 次）。所以**影刀重启后客户端不用重连**。
4. **本地应答**：`ping` 直接返回 `{}`，不消耗上游会话。
5. **帧格式**：同时支持 JSONL 和 LSP 风格的 `Content-Length` 两种 stdio 帧。

## 安装

```powershell
git clone https://github.com/Funnys233/yingdao-mcp.git
cd yingdao-mcp
```

不需要 `pip install`。

先确认影刀 Studio 已启动并登录，然后自检：

```powershell
python server.py --check
```

正常输出类似：

```
endpoint : http://127.0.0.1:42500/api/v1/copilot-mcp/mcp
server   : xbot-copilot-mcp
protocol : 2025-03-26
tools    : xbot-bash, execute_cell
```

## 配置客户端

把 `<仓库路径>` 换成你 clone 下来的绝对路径，`<python>` 换成能跑 3.7+ 的 Python 绝对路径。

### Codex（`~/.codex/config.toml`）

```toml
[mcp_servers.yingdao]
command = '<python>'
args = ['<仓库路径>\server.py']
startup_timeout_sec = 60
tool_timeout_sec = 120

[mcp_servers.yingdao.env]
PYTHONUTF8 = '1'
PYTHONIOENCODING = 'utf-8'
STUDIO_MCP_DEBUG = '0'
```

MCP 配置不热加载，改完要重启 Codex。

### Claude Desktop（`claude_desktop_config.json`）

```json
{
  "mcpServers": {
    "yingdao": {
      "command": "<python>",
      "args": ["<仓库路径>\\server.py"],
      "env": { "PYTHONUTF8": "1", "PYTHONIOENCODING": "utf-8" }
    }
  }
}
```

### Cursor / Cline / 其他

凡是支持 `command` + `args` 的 stdio MCP 客户端，填上面同样的两项即可。

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `STUDIO_MCP_URL` | 空 | 直接指定端点，如 `http://127.0.0.1:42500`；跳过自动探测。也可带完整路径 |
| `STUDIO_MCP_TIMEOUT` | `115` | 单次上游请求超时（秒），应小于客户端的工具超时 |
| `STUDIO_MCP_PROBE_TIMEOUT` | `2.0` | 单个候选端口的探测超时（秒） |
| `STUDIO_MCP_MAX_PORTS` | `64` | 兜底扫描的回环端口上限，调小可加快发现 |
| `STUDIO_MCP_DEBUG` | `0` | 设为 `1` 把探测/会话过程打到 stderr |

## 自测

```powershell
python selftest.py
```

覆盖：握手、工具列表、真实工具调用、会话复用、`ping`、并发调用。退出码 0 表示通过。

## 排错

| 现象 | 原因 / 处理 |
|---|---|
| `no ShadowBot MCP endpoint found` | 影刀没启动 / 没登录。启动 Studio 后重试，或用 `STUDIO_MCP_URL` 指定端口 |
| 启动很慢 | 兜底端口扫描在遍历。把 `STUDIO_MCP_MAX_PORTS` 调到 `16` |
| 工具调用超时 | 影刀侧操作慢于客户端超时。调大客户端的 `tool_timeout_sec`，或调小 `STUDIO_MCP_TIMEOUT` |
| 影刀升级后失效 | 端点可能又变了。用 `STUDIO_MCP_DEBUG=1` 看探测日志，必要时改 `ENDPOINTS` |
| `execute_cell` 报 `session_unavailable` | 影刀侧限制：需要 Studio 打开工作区根目录。改用 `xbot-bash` |

## 说明

- 该端点是影刀**未公开的内部接口**，本机零鉴权，只监听回环地址，不要暴露到公网。
- 影刀升级可能再次改动路径或会话语义，届时只需更新 `server.py` 顶部的 `ENDPOINTS`。
- `xbot-bash` 是影刀自己的命令解释器，不是 PowerShell，用法是 `xbot-bash <group> <action> --flag value`；`xbot-bash --help` 可看全部命令。
