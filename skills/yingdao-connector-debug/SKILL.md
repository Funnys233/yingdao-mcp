---
name: yingdao-connector-debug
description: >-
  End-to-end 影刀 (ShadowBot) data connector troubleshooting via dual MCP servers — `yingdao_ops` MCP (`ops_health_check`, `connector_find_errors`, `connector_job_diagnosis`, `console_ensure_collaborator`, `resolve_activity_name`, `shadowbot_client_action`) and `yingdao` Studio MCP (`xbot-bash`) — with browser web API fallback only when MCP is unconfigured or blocked by CAPTCHA/2FA. Covers Step 0 MCP readiness check, pulling abnormal jobs and full RPA logs, auto-adding collaborators, switching ShadowBot client (`app` vs `activity`), minimal Studio fixes, publish/update-dependency loop, post-fix verification, ledger info summary, Cloud PC handoff reports, and new connector variant development/shelving ([references/development-workflow.md](./references/development-workflow.md)). Use whenever the user asks to investigate ShadowBot connector exceptions, add collaborators, trace errors into instruction packs, fix connector/activity bugs, copy/develop/publish/shelve a new connector variant, or prepare a Cloud PC handoff.
---

# 影刀数据连接器排错与协作者定位 (`yingdao-connector-debug`)

本技能覆盖影刀数据连接器从「MCP 环境自检 → 查报错 → 自动加协作 → 切客户端精查根因 → 最小修复与发版闭环 → 重跑验证与台账信息 / 输出云电脑交接单」的完整闭环；涉及修改 Studio 代码时衔接 [yingdao-rpa-dev](../yingdao-rpa-dev/SKILL.md) 规范（若本地未安装该 companion skill，直接遵循本文件第 5 步的 `xbot-bash` 安全边界）。

## 0. 前置自检与全流程 MCP 工具路由（必须先执行）

> **重要**：安装本 Skill 不会自动注册 MCP Server。开工前**先检查当前会话是否同时挂载了两套 MCP**，未挂载时先明确告知用户如何配置，**严禁静默跳过 MCP 改走猜测或纯网页操作**：

| 阶段 | 必选 / 首选工具 | 缺失或失败时的处理 |
| --- | --- | --- |
| **0. 自检** | `yingdao_ops`：`ops_health_check(test_login=true)`<br>`yingdao`：`xbot-bash app info`（需进 Studio 时） | 若工具不存在，先提醒用户注册对应 MCP（`yingdao-ops-mcp/server.mjs` + `.env`，及 `server.py`）并重启客户端；仅在用户同意或 `.env` 未配 / 403 验证码时回退到 [web-apis.md](./references/web-apis.md) |
| **1. 查异常与日志** | `connector_find_errors` → `connector_job_diagnosis`（同步查看 `errorScreenshotUrl`）；需核对任务参数/重试/存储/机器人配置时用 `connector_list_robot_configs`、`connector_get_task_config` | 失败/被 403 拦截时回退浏览器同源接口 |
| **2. 分诊** | 根据 `category`（`ops` / `element` / `code`）与截图分流 | `ops` 类直接输出结论收口 |
| **3. 应用加协作** | `console_ensure_collaborator(app_name, app_type="app")` | 严禁传数字 `userId`；回退 Tab 3 接口 |
| **4. 指令集定位与加协作** | `resolve_activity_name` → `console_ensure_collaborator(app_name, app_type="activity")` | 本地未缓存时先用 `shadowbot_client_action` 打开应用读 `process11` |
| **5. 切客户端与改代码** | `shadowbot_client_action(action="search-open", section="app"\|"activity")` → `xbot-bash`（`app info` / `flow list` / `flow read` / `flow edit` / `diagnostics snapshot` / `app save`） | 切前必检 `has_unsaved_changes: false`；`xbot-bash` 不可用先确认 Studio 已打开并登录 |
| **6. 发版与更新依赖** | `shadowbot_client_action` / 客户端右键发版 → 回主流程应用 `自定义指令管理` **单项更新** → 应用发版 | 经用户确认后执行，严禁点 `全部更新` |
| **7. 验证与台账收口** | 经用户确认后可用 `connector_retry_jobs` 触发重跑（单次 ≤50）→ `connector_job_diagnosis` 复查最新重跑记录与日志 → 汇总台账字段与修前截图 | 若仍报错或冒出新问题，先通知用户再继续 |

## 核心原则（效率与边界）

1. **优先直调 `yingdao_ops` MCP，网页操控作兜底**：优先使用本地直登 MCP **`yingdao_ops`** 的聚合工具（`ops_health_check`、`connector_find_errors`、`connector_job_diagnosis`、`console_ensure_collaborator`、`resolve_activity_name`、`shadowbot_client_action`），一次调用完成多步接口往返与日志提炼；仅当 `.env` 尚未配置直登账号或登录触发图形验证码/二次验证（403）时，回退到已打开的 Chrome 标签页接口（详见 [web-apis.md](./references/web-apis.md)）。
2. **用户驱动、不写死公司清单**：按用户当次给出的公司名、应用名、任务名或 Job ID 直接切入；官方连接器接口不受监控中心飞书台账限制。
3. **添加协作默认自动执行**：查到报错的连接器主流程应用或底层指令集未对当前登录账号（如 `DemoUser8@example`）授权时，直接调用 `console_ensure_collaborator`（或回退到 Tab 3 `console.yingdao.com` 接口）自动添加协作开发者，无需中途停下来询问确认。
4. **必须严格区分「应用 (`app`)」和「指令 (`activity`)」**：
   - 在影刀控制台 API 中必须传对应 `app_type="app"` 或 `app_type="activity"`；
   - 在本地影刀客户端中，「我开发的应用」与「我开发的指令」是左侧边栏**彼此独立的搜索域**！搜连接器主流程应用必须切 **`section="app"`**（`我开发的应用`），搜底层指令集（如 `登录扩展操作【ljq】`）必须切 **`section="activity"`**（`我开发的指令`），否则会搜出空列表。
5. **快刀分诊、禁止长时间空转**：对客户运维侧问题（账密失效、短信接收异常、店铺不存在、账号锁定）或必须上云电脑现场看页面/重抓元素/过风控的问题，快速核清现场后立即停止并输出简明结论或云电脑交接单；缺关键信息时尽早简短提问，不要反复纠结后再问。
6. **修改 Studio 代码守边界（最小改动 + 新问题先通知）**：
   - 查出纯代码/逻辑/参数 bug 后，先简明汇报根因与改动方案，经用户确认（或用户已明确指令直接改）后再按 [yingdao-rpa-dev](../yingdao-rpa-dev/SKILL.md) 规范用 `xbot-bash` 做**最小修改**（只改根因直接相关的代码块/参数，不顺手重构或清理无关逻辑）并通过 `diagnostics snapshot` 静态校验；**严禁绕过 Studio 直接修改磁盘加密文件**。
   - **出现非本次排查出的问题（如修改/校验/重试时冒出的新问题、无关流程的原有报错、需求范围外的潜在风险）时，严禁擅自顺手处理或直接执行修复**——必须先停下来通知用户现象与影响，等用户确认后再执行。
7. **脱敏红线**：任何返回值、日志和回复中**严禁**输出明文 `ACCESS_TOKEN`、Cookie 或账号密码。

## 标准 6 步排错闭环 (SOP)

### 1. 查异常与完整 RPA 日志（优先 `yingdao_ops` MCP）
- **快速通道（推荐）**：
  1. 调 `yingdao_ops` 的 `connector_find_errors(company_name, run_date?, status?, keyword?)`：一次完成搜公司、取空间、拉异常并自动分类（`ops` / `element` / `code`）；
  2. 对目标报错调 `connector_job_diagnosis(tenant_id, space_id, job_id)`：一次拉齐运行记录与分页 RPA 日志，直接提取链式 Traceback、`_block`、行号、XPath、`activity_<id>` 及本地解析的指令集名。
  3. **有报错截图时尽早看图**：若 `hasScreenshot: true`，同步查看 `errorScreenshotUrl` 截图与报错 `_block` 代码——可立刻分辨是真正的元素/页面改版失效，还是「其实已登录成功但 URL 判等逻辑误判」这类纯代码 bug。
- **网页兜底通道**（`yingdao_ops` 未配置 `.env` 或直登被拦截时，接口细节见 [web-apis.md](./references/web-apis.md)）：
  - 用 `chrome-devtools` `list_pages` 定位 Tab 2 `connector.yingdao.com`，通过 `evaluate_script` 依次调 `admin/tenants` → `admin/task-jobs`（必填 `runDate`）→ `run-records` → `rpa-logs`。

### 2. 快速分诊
- **客户运维类**（`category: "ops"`，直接输出结论与建议，不进 Studio 改代码）：
  - `<客户运维-...>`、短信验证码超时/为空、账密失效、账号锁定、`shop_disappear`（店铺不存在）。
  - 必要时可顺查监控台或连接器的账密校验状态/日志后直接收口。
- **代码/元素/指令类**（`category: "element"` / `"code"`，继续执行步骤 3~6）：
  - `<修复等级-元素失效>`、XPath 找到了 0 个元素、接口异常、脚本 Traceback、数据校验失败等。

### 3. 自动给主流程连接器应用加协作
- **快速通道**：直接调用 `yingdao_ops` 的 `console_ensure_collaborator(app_name=<platformAppName>, app_type="app")`（自动排 `--副本`、用字符串 UUID 查权并按需添加）。
- **网页兜底通道**：在 `console.yingdao.com` 页面上下文读取字符串 ID `localStorage.getItem('uuid') || JSON.parse(localStorage.getItem('user')).uuid`（**禁止**用数字型 `user.userId`，JS float64 会截断 18 位雪花 ID）→ `POST /api/console/app/list` → `GET listDeveloperByOwner` → 若不在列直接调 `POST /api/console/user/relation/addDeveloperRelation`。

### 4. 定位出错模块与底层指令集，并自动给指令集加协作
- **快速路径**：`connector_job_diagnosis` 会自动提取 `activityIds`、`blockLocations` 并调用只读 `package.json` 扫描返回 `resolvedActivities`（也可单独调 `resolve_activity_name` 查某个 `activity_<id>` 或主流程连接器依赖）。
- **回溯路径**（本地尚未缓存或日志未暴露指令集显示名时）：
  1. 若 `xbot-bash app info` 返回 `studio is not open` 或当前打开的不是目标应用，用 `shadowbot_client_action(action="search-open", section="app", query=<appName>)`（或直接运行 [scripts/shadowbot_ui.ps1](./scripts/shadowbot_ui.ps1) 加 `-Section app`）打开该连接器应用（详见 [client-ui-switch.md](./references/client-ui-switch.md)）。
  2. 用 `xbot-bash flow read` 查看 `process11`（`main_`）调用的扩展包 `activity_<id>`，再调 `resolve_activity_name` 映射出精确的指令集显示名（**仅只读，严禁修改磁盘文件**）。
- 调用 `console_ensure_collaborator(app_name=<指令集名>, app_type="activity")` **直接自动添加**当前账号为协作开发者。

### 5. 切换打开指令集并在 Studio 内精查源码
- 切换前先执行 `xbot-bash app info` 检查 `has_unsaved_changes`：
  - 若 `has_unsaved_changes: false`（当前 Studio 空闲无未保存改动），可**自动关闭**当前设计器返回主列表并切换（`shadowbot_client_action(action="search-open", section="activity", auto_close_studio=true, query=<指令集名>)` 或给 `shadowbot_ui.ps1` 加 `-AutoCloseStudio`）；
  - 若 `has_unsaved_changes: true`，先提醒用户保存或确认后再切换，避免丢改动。
- 若新添加的协作指令集暂未出现在列表，切换分组或刷新后重搜。
- 若使用 `xbot-bash flow edit` 修改 VisualFlow 遇到编译报错：
  - `visualflow_parse_21044`（历史遗留失效原型块）：整页重编译被旧块拦截，**不要**擅自删除旧块或改磁盘文件，直接告知用户在 Studio UI 中单块修改；
  - `visualflow_parse_21043`（`authored_args_access`，老模板 `main` 正文使用了 `args` 变量）：在单次 `flow edit` 跨块替换中将正文内 `args` 统一重命名为 `run_args`（详见 [troubleshooting-playbook.md](./references/troubleshooting-playbook.md)）。
- 涉及自定义入参透传（`导出密码`/剪贴板旧值/重试清空 `params`/明文日志脱敏）、Ant Design 多弹窗重名按钮 XPath 收窄与 DevTools `$x` 验真、跨机 Cookie 调试（云电脑 → 本地 Chrome），以及外围工具（云电脑/飞书多维表格）安全边界时，先参阅 [troubleshooting-playbook.md](./references/troubleshooting-playbook.md)。
- 进入 Studio 后无缝切回 `yingdao` MCP `xbot-bash`：
  - `xbot-bash app info` → `flow list` → `flow read --flow <id> --block-nos <start:end>` → `selector get --name <元素名>` → `variable list`。
  - 对照 Traceback 行号、`_block` 名称、异常截图要点和入参，精确定位根因（是 XPath/选择器失效、逻辑边界、接口字段变更还是参数配置问题）。

### 6. 收口交付（二选一；若完成修改则走「发版 → 更新依赖 → 应用发版」闭环）
- **A. 纯代码 / 逻辑 / 参数已本地修复**（标准 4 步发布闭环，实测 UI 控件与细节见 [client-ui-switch.md](./references/client-ui-switch.md)）：
  1. **保存并校验**：`xbot-bash app save` + `diagnostics snapshot`（确认目标流程零报错且 `has_unsaved_changes: false`）。
  2. **指令集发版**（若改的是底层指令集 `activity`）：关闭空闲 Studio 回到主列表 → `section="activity"` 搜索目标指令集 → **右键该行 → `发版`** → 在 **`发布版本`** 窗口填写简明更新日志 → 点击 **`确定`**，确认变为 **`已发版`** 并记下新版本号（如 `26.12.17`）。
  3. **回主流程应用更新该指令集**：`section="app"` 搜索并打开主流程连接器应用进入 Studio → 左侧切 **`自定义指令`** Tab → 点击齿轮按钮 **`自定义指令管理`**（`HelpText="自定义指令管理"`）→ 仅找到刚发版的那一行点击 **`更新`**（`UpgradeButton`；**严禁**盲目点 `全部更新`，以免波及其他无关依赖）→ 等待变为 **`已是最新`** 且 `PART_UpdateTag` 显示新版本号 → 点击 `PART_Close` 关闭弹窗 → `xbot-bash app save`。
  4. **主流程应用发版**：关闭空闲 Studio 回到主列表 → `section="app"` 搜索主流程应用 → **右键该行 → `发版`** → 填写简明更新日志 → 点击 **`确定`**，确认状态变为 **`已发版`**（发版前确认用户同意发版，或按用户明确指令执行）。
- **B. 需上云电脑操作（元素失效 / 页面改版 / 风控 / 现场复现）**：立即停止空转，按下面模板输出交接单。
  - **主动提示 Cookie 跨机调试**：若属页面迁移/大改版、多控件失效或需实下样本 Excel 核对表头与日期格式，主动提示用户用官方 **Cookie-Editor（MV3）** 将云电脑登录态导出 JSON 并**直接导入本地 Chrome**（**严禁把 Cookie 发到对话里**，详细步骤与回退方案见 [troubleshooting-playbook.md](./references/troubleshooting-playbook.md) §5），打开页面后由 AI 通过 `chrome-devtools` 精读真实 DOM。

### 7. 重跑验证与台账收口（修复发版后执行）
- 发版并触发重跑后，调用 `connector_job_diagnosis(tenant_id, space_id, job_id)` 核验最新运行记录是否变为 `complete`、并确认日志实际命中了修复分支与数据落地成功（`code: 200`）。
- 若重跑期间冒出**非本次排查出的新问题**，先停下通知用户现象与影响，获确认后再处理。
- 按需输出可直接粘贴到运维台账的精简字段（日期、公司/空间/店铺、平台、连接器名与发版号、数据集/表名、Task/Job ID、云电脑信息、修前报错、涉及指令集与版本、根因、最小修复方案、验证结果、修前报错截图）。

## 云电脑排查交接单模板

```markdown
### 云电脑排查交接单
- **公司 / 空间 / 店铺**：<companyName> / <spaceName> / <shopName>
- **任务 / Job ID**：<taskName>（`<jobId>`）
- **执行云电脑**：<robotName>｜登录账号 `<robotLoginAccount>`｜`desktopUuid`: `<desktopUuid>`
- **报错摘要**：<errorCodeDesc> — <精简 errorMsg>
- **异常截图要点**：<截图URL或关键页面现象（若已查看）>
- **主流程连接器应用**：<platformAppName>（协作状态：已具备/已自动添加）
- **底层指令集与位置**：<指令集名> → `<flow名 / _block标题>` 第 `<行号>` 行（协作状态：已具备/已自动添加）
- **涉及旧元素 / XPath / 接口**：`<选择器名或 XPath/URL>`
- **建议上云电脑后操作**：
  1. <具体要打开的页面或登录状态检查>
  2. <需要重新捕获/验证的元素或交互点>
  3. <改动保存发版后需要重试/确认的任务>
```

## 参考资料与脚本
- 连接器变体开发流程篇（复制 → 新建指令 → 启用发版 → 副本改造 → 上架）：[references/development-workflow.md](./references/development-workflow.md)
- 网页接口手册：[references/web-apis.md](./references/web-apis.md)
- 实战排错与修复避坑手册：[references/troubleshooting-playbook.md](./references/troubleshooting-playbook.md)
- 本地影刀客户端切换与映射指南：[references/client-ui-switch.md](./references/client-ui-switch.md)
- ShadowBot 客户端 UIAutomation 切换脚本：[scripts/shadowbot_ui.ps1](./scripts/shadowbot_ui.ps1)
- Studio 代码修改规范：[yingdao-rpa-dev](../yingdao-rpa-dev/SKILL.md)
