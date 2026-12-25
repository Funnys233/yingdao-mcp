# yingdao-ops-mcp

零依赖 Node.js stdio MCP Server，用于**直连影刀数据连接器与影刀控制台官方 HTTP API**，让 AI 高速完成「查公司异常 → 提炼 Traceback/`_block`/`activity_*` → 自动加协作 → 定位底层指令集 → 切换本地影刀客户端」闭环，无需再反复操控网页标签页。

## 快速配置

1. 复制同目录下的 `.env.example` 为 `.env`，填入账号密码（**不要**在对话里明文发送密码，也不要提交 `.env`）：
   - `CONNECTOR_ACCOUNT` / `CONNECTOR_PASSWORD`（具有管理员权限的影刀连接器账号；`CONNECTOR_LOGIN_TYPE=auto` 会自动按是否包含 `@` 区分普通账号与 RPA 账号登录接口）。
   - `CONSOLE_ACCOUNT` / `CONSOLE_PASSWORD`（本地影刀开发账号，如 `DemoUser8@example`，用于给应用与指令集自动加协作）。
2. 在你的 MCP 客户端配置中注册本 Server（建议与根目录 `server.py` 提供的 `yingdao` Studio MCP 同时配置）：
   - **Claude Desktop / Cursor / 通用 JSON**：
     ```json
     {
       "mcpServers": {
         "yingdao_ops": {
           "command": "node",
           "args": ["C:\\tools\\yingdao-mcp\\yingdao-ops-mcp\\server.mjs"]
         }
       }
     }
     ```
   - **Codex（`~/.codex/config.toml`）**：
     ```toml
     [mcp_servers.yingdao_ops]
     command = 'node'
     args = ['C:\tools\yingdao-mcp\yingdao-ops-mcp\server.mjs']
     startup_timeout_sec = 30
     tool_timeout_sec = 120
     ```
   - 完整双 MCP 示例见 [../examples/claude-desktop.json](../examples/claude-desktop.json) 与 [../examples/codex-config.toml](../examples/codex-config.toml)。
3. 改完 MCP 客户端配置后**重启客户端**使工具生效（`.env` 凭证在为空时会自动重读）。
4. 配合 [../skills/yingdao-connector-debug/SKILL.md](../skills/yingdao-connector-debug/SKILL.md) 使用，先让 AI 调用 `ops_health_check` 验证两套接口直登是否成功（返回值已脱敏，绝不回传明文密码或 Token）。

> **说明**：如果某次登录触发图形验证码或二次验证（403 / redirectUrl），MCP 会直接提示回退到浏览器已登录标签页处理，不会尝试绕过验证。

## 暴露的工具

| 工具 | 作用 |
| --- | --- |
| `ops_health_check` | 检查 `.env` 配置并测试连接器/控制台直登（脱敏返回） |
| `connector_search_tenants` | 按公司名搜索租户与空间（不受监控台飞书台账限制） |
| `connector_find_errors` | 一键查公司异常并自动分类（`ops` / `element` / `code`） |
| `connector_job_diagnosis` | 一键拉取运行记录与分页 RPA 日志，提取 Traceback、`_block`、XPath 与本地解析的指令集名 |
| `connector_list_robot_configs` | 只读查看企业机器人、时间槽、绑定任务调度及可选店铺/存储/告警配置（自动脱敏密码/密钥/Webhook） |
| `connector_get_task_config` | 只读查看单任务「应用详情」全部配置（入参、额外参数、默认参数、存储配置、异常重试、机器人触发绑定；自动脱敏） |
| `connector_retry_jobs` | 写操作：按指定 `job_ids` 触发重跑（`PATCH /connector/admin/task-jobs/retry`，去重校验、单次上限 50；需用户确认后调用） |
| `console_ensure_collaborator` | 一键搜索应用/指令集（排 `--副本`）、核对权限并自动添加协作开发者 |
| `resolve_activity_name` | 只读扫描本地 ShadowBot `package.json`，映射 `activity_<id>` 到指令集显示名 |
| `shadowbot_client_action` | 封装 `shadowbot_ui.ps1`，在 `xbot-bash` 不可用时通过 UIAutomation 切换/打开应用 |

## 自检测试

```powershell
node .\test\self_test.mjs
```
