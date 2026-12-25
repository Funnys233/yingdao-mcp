# yingdao-mcp

让 Codex、Claude Desktop、Cursor、Antigravity 等任意 MCP 客户端接入**影刀 RPA**与**影刀数据连接器**，覆盖「查异常 → 诊断日志/截图 → 查配置 → 自动加协作 → 切客户端 → Studio 改代码校验 → 重跑验证」的完整闭环。

## 仓库组成

| 组件 | 入口 | 依赖 / 环境 | 作用 |
| --- | --- | --- | --- |
| **连接器排错 MCP（`yingdao_ops`）** | [yingdao-ops-mcp/server.mjs](yingdao-ops-mcp/README.md) | Node.js（零依赖）；Windows（含 UI 切换） | 直连官方连接器与控制台 API（**10 个工具**），查异常/配置、加协作、触发重跑、切客户端 |
| **Studio 代理 MCP（`yingdao`）** | [server.py](server.py) | Python 3.7+ 标准库；影刀 6.3.x / 6.4.x | 连接运行中的影刀 Studio（自动发现动态端口、维持 `Mcp-Session-Id`），暴露 `xbot-bash` 等工具 |
| **排错 & 开发工作流 Skill** | [skills/yingdao-connector-debug/](skills/yingdao-connector-debug/SKILL.md) | 适用于支持 Skills 的 Agent | 内置 Step 0~7 排错 SOP、变体开发流程篇（复制→发版→上架）、最小修改与新问题先通知规则、Cookie-Editor 跨机调试 |
| **macOS 本地流程编辑器** | [macos/README.md](macos/README.md) | Python 3；影刀 1.22.20（`package_version = 2`） | 在 Mac 上只读/受控编辑本地明文流程工程 |

> **目录结构**
> ```text
> yingdao-mcp/
> ├── server.py                           # Windows Studio 代理 MCP（yingdao）
> ├── selftest.py                         # Studio 代理自测
> ├── yingdao-ops-mcp/                    # 连接器 & 控制台 API MCP（yingdao_ops，10 工具）
> │   ├── server.mjs
> │   ├── .env.example                    # 账号配置模板（复制为 .env 后本地填写）
> │   ├── lib/                            # auth / connector / console / shadowbot_client
> │   └── test/self_test.mjs              # 零依赖自测（含脱敏与参数校验单测）
> ├── skills/yingdao-connector-debug/     # 数据连接器排错 Skill（SOP + 手册 + UIAutomation 脚本）
> ├── examples/                           # 双 MCP 配置示例（claude-desktop.json / codex-config.toml）
> └── macos/                              # macOS 本地流程编辑器 0.2.0
> ```

---

## 快速开始（数据连接器排错完整配置）

> **重要**：仅安装 `skills/yingdao-connector-debug/` **不会**自动注册 MCP Server。要让任意 Agent 自动调用影刀 MCP，请同时完成下面 4 步：

### 1. 克隆仓库并准备账号配置

```powershell
git clone https://github.com/Funnys233/yingdao-mcp.git
cd yingdao-mcp
copy yingdao-ops-mcp\.env.example yingdao-ops-mcp\.env
```

编辑 `yingdao-ops-mcp/.env` 填入本地账号密码（`.env` 已在 `.gitignore` 中忽略，**切勿提交或粘贴到对话中**）：

- `CONNECTOR_ACCOUNT` / `CONNECTOR_PASSWORD`：有管理员权限的影刀连接器账号（`CONNECTOR_LOGIN_TYPE=auto` 会按是否含 `@` 自动区分 RPA 与普通账号接口）。
- `CONSOLE_ACCOUNT` / `CONSOLE_PASSWORD`：影刀控制台开发账号（用于搜索应用/指令集并自动加协作）。

### 2. 在客户端同时注册双 MCP（`yingdao` + `yingdao_ops`）

把示例中的 `<仓库路径>` 和 `<python>` 换成你本机的绝对路径（完整模板见 [examples/claude-desktop.json](examples/claude-desktop.json) 与 [examples/codex-config.toml](examples/codex-config.toml)）：

**Claude Desktop / Cursor / 通用 JSON**

```json
{
  "mcpServers": {
    "yingdao": {
      "command": "C:\\Python39\\python.exe",
      "args": ["C:\\tools\\yingdao-mcp\\server.py"],
      "env": {
        "PYTHONUTF8": "1",
        "PYTHONIOENCODING": "utf-8",
        "STUDIO_MCP_DEBUG": "0"
      }
    },
    "yingdao_ops": {
      "command": "node",
      "args": ["C:\\tools\\yingdao-mcp\\yingdao-ops-mcp\\server.mjs"]
    }
  }
}
```

**Codex（`~/.codex/config.toml`）**

```toml
[mcp_servers.yingdao]
command = 'C:\Python39\python.exe'
args = ['C:\tools\yingdao-mcp\server.py']
startup_timeout_sec = 60
tool_timeout_sec = 120

[mcp_servers.yingdao.env]
PYTHONUTF8 = '1'
PYTHONIOENCODING = 'utf-8'
STUDIO_MCP_DEBUG = '0'

[mcp_servers.yingdao_ops]
command = 'node'
args = ['C:\tools\yingdao-mcp\yingdao-ops-mcp\server.mjs']
startup_timeout_sec = 30
tool_timeout_sec = 120
```

MCP 配置不热加载，保存后**重启客户端**。

### 3. 安装 Skill

将 `skills/yingdao-connector-debug/` 复制到你的 Agent Skills 目录。

> 注：`SKILL.md` 中提及的可选伴随技能 `yingdao-rpa-dev` 尚未收录进本仓库，不影响排错 MCP 主流程。

### 4. 自检

```powershell
# 1) 检查 Studio 代理（需先启动并登录影刀 Studio）
python server.py --check
python selftest.py

# 2) 检查连接器/控制台直登 MCP 与脱敏/校验单测
node yingdao-ops-mcp\test\self_test.mjs
```

也可直接在对话中让 Agent 先执行 **`ops_health_check`** 与 **`xbot-bash app info`** 验证双 MCP 连通。

---

## `yingdao_ops` 工具清单（10 个）

| 工具 | 类型 | 作用 |
| --- | --- | --- |
| `ops_health_check` | 只读 | 校验 `.env` 并测试连接器 / 控制台 API 直登（返回值脱敏） |
| `connector_search_tenants` | 只读 | 按公司名搜索租户与空间（直调官方接口，不受运维台飞书台账限制） |
| `connector_find_errors` | 只读 | 按公司、日期、状态与关键词查任务，自动分类（`ops` / `element` / `code`）并按应用聚合 |
| `connector_job_diagnosis` | 只读 | 一键拉齐运行记录与分页 RPA 日志，提取链式 Traceback、`_block`、XPath、`activity_<id>` 并映射指令集名 |
| `connector_list_robot_configs` | 只读 | 查看企业机器人列表、调度时间槽、绑定任务顺序与可选店铺/存储/告警配置（自动脱敏） |
| `connector_get_task_config` | 只读 | 查看单任务「应用详情」全配置（自定义/额外/默认入参、存储配置、异常重试、触发与机器人绑定；自动脱敏） |
| `connector_retry_jobs` | **写操作** | 对指定 `job_ids` 触发重跑（`PATCH /connector/admin/task-jobs/retry`，去重、纯数字校验、单次上限 50；**需用户确认后调用**） |
| `console_ensure_collaborator` | **写操作** | 搜索应用或指令集（`app` / `activity`，排除 `--副本`），自动补加当前账号为协作开发者 |
| `resolve_activity_name` | 只读 | 只读扫描本地 ShadowBot `package.json`，映射 `activity_<id>` 为指令集显示名 |
| `shadowbot_client_action` | UI 控制 | 封装 `shadowbot_ui.ps1`，区分 `app`（我开发的应用）与 `activity`（我开发的指令）切换/打开客户端 |

### 配套 Skill 排错闭环（`skills/yingdao-connector-debug`）

- **Step 0**：双 MCP 前置自检（`ops_health_check` + `xbot-bash app info`）
- **Step 1~2**：拉异常、日志与截图，快速分诊（客户运维 / 元素失效 / 代码逻辑）
- **Step 3~4**：应用与底层指令集自动加协作（严格区分 `app` 与 `activity`）
- **Step 5**：切客户端进 Studio 精查并做**最小修改**；遇到非本次排查出的问题**先通知用户再执行**
- **Step 6**：发版更新依赖闭环（严禁点 `全部更新`）或输出云电脑交接单（支持 Cookie-Editor 跨机读真实 DOM）
- **Step 7**：重跑验证、日志核验与台账信息汇总

详细手册：[development-workflow.md](skills/yingdao-connector-debug/references/development-workflow.md)（开发流程篇） · [web-apis.md](skills/yingdao-connector-debug/references/web-apis.md) · [troubleshooting-playbook.md](skills/yingdao-connector-debug/references/troubleshooting-playbook.md) · [client-ui-switch.md](skills/yingdao-connector-debug/references/client-ui-switch.md)

---

## 安全与脱敏设计

- **不存凭据在仓库**：个人账号密码只读本地 `yingdao-ops-mcp/.env`，Token 仅驻留进程内存，不落盘、不回显。
- **递归脱敏**：`connector_list_robot_configs` / `connector_get_task_config` 对数据库 `password`、`secret`、`token`、`webhook`、`导出密码` 等敏感字段统一替换为 `<REDACTED len=N>`。
- **写操作护栏**：`connector_retry_jobs` 仅接受纯数字 ID、去重且单次上限 50 条，并要求在用户确认后执行。
- **Studio 安全边界**：严禁绕过 Studio 直接修改磁盘加密文件；切换前必须核对 `has_unsaved_changes: false`。
- **验证码/风控**：遇到图形验证码或二次验证时提示回退浏览器处理，不尝试绕过。

---

## Windows Studio 代理（`server.py`）技术细节

影刀 Studio 在本地回环地址暴露内部 MCP 端点，**端口每次启动都会变化**，6.4.x 起还要求 `Mcp-Session-Id` 会话头。`server.py` 零第三方依赖（仅 Python 3.7+ 标准库），负责自动探测端口、握手、会话复用与断线重连。

| 项目 | 6.3.x | 6.4.x（当前） |
| --- | --- | --- |
| 路径 | `/api/v1/mcp` | `/api/v1/copilot-mcp/mcp` |
| `serverInfo.name` | `shadowbot-mcp-http` | `xbot-copilot-mcp` |
| 会话头 | 无 | 必须 `Mcp-Session-Id` |
| 工具 | 40 个 `app.*` / `flow.*` | 2 个：`xbot-bash`、`execute_cell` |

- **端口发现顺序**：`STUDIO_MCP_URL` → `%LOCALAPPDATA%\yingdao-mcp\endpoint.cache` → `%TEMP%\shadowbot*.port` → `netstat` 中 ShadowBot 进程端口 → 其余回环监听端口（受 `STUDIO_MCP_MAX_PORTS` 限制）。
- **自动恢复**：遇到 `-32001` 会话过期、`404` 或连接失败时自动重新发现并重放请求（最多 3 次）。
- **环境变量**：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `STUDIO_MCP_URL` | 空 | 手动指定端点（如 `http://127.0.0.1:42500`），跳过自动探测 |
| `STUDIO_MCP_TIMEOUT` | `115` | 单次上游请求超时（秒） |
| `STUDIO_MCP_PROBE_TIMEOUT` | `2.0` | 单个候选端口探测超时（秒） |
| `STUDIO_MCP_MAX_PORTS` | `64` | 兜底扫描回环端口上限 |
| `STUDIO_MCP_DEBUG` | `0` | 设为 `1` 在 stderr 打印探测/会话日志 |

- **常见排错**：
  - `no ShadowBot MCP endpoint found`：确认影刀 Studio 已启动并登录，或设置 `STUDIO_MCP_URL`。
  - `execute_cell` 报 `session_unavailable`：改用 `xbot-bash`（注意 `xbot-bash` 不是 PowerShell，语法为 `xbot-bash <group> <action> --flag value`）。
  - 注意：该内部端点本机零鉴权，仅监听回环地址，请勿暴露到公网。

---

## macOS 本地流程编辑器 0.2.0

从本地工程读取指令，可增删日志、注释、无参数子流程及其调用；不需要 Studio 开放 MCP 端口。默认只读，写入前请先在独立测试应用验证并关闭设计器。

```sh
cd macos
python3 -B flow_local.py index
python3 -B flow_local.py preview example.json
python3 -B -m unittest -q
```

[Mac 安装与 MCP 配置](macos/README.md) · [空白应用示例](macos/blank-demo.json) · [设计器实测记录](macos/STUDIO-TEST.md)

## License

[MIT](LICENSE)
