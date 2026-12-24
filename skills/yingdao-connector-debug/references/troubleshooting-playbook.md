# 连接器实战排错与修复避坑手册

汇总自真实连接器故障排查（如 `CTMP0006`、`XHS0042`）与外围运维台账操作中的高频陷阱与标准做法。

---

## 1. 连接器自定义入参透传与“改了新密码仍用旧密码”排查链路

遇到“网页已改新入参（如 `导出密码`），但重跑仍用旧值或报错”时，按以下 5 处逐项核验：

1. **`main` 旧模板 `variable(value=lambda: ... locals())` 必返 `{}`**
   - 在 Python 中，`lambda` 拥有独立局部作用域，`lambda: {k: str(v) for k, v in locals().items() ...}` 拿不到外层 `main()` 的入参，永远返回空字典 `{}`，导致透传给 `main_`（`process11`）的自定义入参变成 `""`（`len=0`）。
   - **正解**：用普通 Python 代码段收集，或在调用 `main_` 前显式写入参数字典。

2. **`process13`（`A 获取必要参数`）在重试任务下会清空 `params`**
   - 当 `是否为重试任务 == True` 时，`process13` 会调用 `xbot_extensions.activity_186e3222.get_run_args` 覆盖 `params`。
   - 该指令源码实际仅打印 `"回溯参数反向解析跳过。"`，**未回写 `args["params"]`**，因此重试时 `reset_params` 变空、网页自定义入参再次丢失。
   - **标准修复**：在 `main` 调用 `run(run_args)` 前显式补回关键业务入参（日常与重试任务均生效）：
     ```python
     run_args = dict(run_args) if isinstance(run_args, dict) else {}
     run_args["导出密码"] = "" if 导出密码 is None else 导出密码

     run(run_args)
     ```
   - 并在 `main_`（`process11`）调用业务模块处做账号配置兜底，例如：
     ```python
     "导出密码": lambda: 导出密码 or 报表导出密码,
     ```
     （优先使用网页传入的 `导出密码`，为空时自动回退到 `全局字典["task_configs"]["report_export_code"]`。）

3. **`get_table_name` 明文泄露日志陷阱**
   - `xbot_extensions.activity_186e3222/get_table_name.py` 会直接执行 `print(f"开始解析表名： 参数: {flow_args}")`。
   - **安全要求**：在 `main` 构造 `params` 时必须过滤敏感与无关键，防止明文密码或 `extraJson` 落入 RPA 运行日志：
     ```python
     params = {
         key: str(value)
         for key, value in locals().items()
         if "__" not in key and key not in ("args", "params", "extraJson", "导出密码")
     }
     ```
   - 其他密码、密钥、Token 类自定义入参同理排除。

4. **剪贴板输入空串会粘贴残留旧值**
   - `InputByXpath(输入方式="剪切板")` 传入 `""`（`len=0`）时不会覆盖云电脑剪贴板，后续粘贴出来的仍是上次残留的旧密码，极易误判为“新密码没生效”。
   - **排查技巧**：在输密前加**脱敏长度日志**（如 `len(导出密码 or "")`，**严禁打印明文**），一眼分辨是“传入旧值（`len=N`）”还是“入参丢失（`len=0`）”。

5. **核对三端一致性**
   - **网页端入参**：调 `GET /connector/company/task/displayTaskParam?taskId=<taskId>` 确认新参数已落库（只核对长度与是否等于旧值，严禁输出明文）。
   - **账号级 vs 任务级**：分清连接器账号管理的 `reportExportCode`（对应 `全局字典["task_configs"]["report_export_code"]`）与单任务 `displayTaskParam` 入参。
   - **运行版本**：调 Console `/api/console/app/list` 核对 `version` 与 `updateTime`，确认目标运行记录发生在发版时间之后（注意排查手动测试记录时要查 `cancel` / `running` / `complete` 状态，不只看 `abnormal`）。

---

## 2. Ant Design 多弹窗 / 重名按钮 XPath 定位与验证规范

Ant Design SPA 页面常出现多个 `.ant-modal-content` 叠加，且关闭后的历史模态框可能仍驻留 DOM。

1. **禁止全局泛匹配 XPath**
   - 严禁直接使用 `//button//*[text()="确 定"]`、`//button[@class="ant-modal-close"]`、`//*[@type="password"]` 等无容器限定的表达式。
2. **危险确认按钮（删除等）按语义类名收窄**
   - 区分普通确定按钮（`ant-btn-primary`）与危险确认按钮（`ant-btn-dangerous`）：
     ```xpath
     //button[contains(@class,"ant-btn-dangerous")]//*[text()="确 定"]
     ```
3. **弹窗内控件按标题限定祖先容器**
   - 例如关闭 `导出中心` 模态框：
     ```xpath
     //div[contains(@class,"ant-modal-title") and contains(text(),"导出中心")]/ancestor::div[contains(@class,"ant-modal-content")]//button[@class="ant-modal-close"]
     ```
4. **同名弹窗多次触发且 DOM 不销毁时加 `[last()]`**
   - 例如“导出”与“下载”各触发一次 `导出校验` 密码框且旧弹窗未从 DOM 移除时，整条 XPath 外层包裹 `(...)[last()]` 命中最新顶层弹窗。
   - 输密后明确点击对应的 `ant-btn-primary` 确认按钮，**去掉** `InputByXpath` 中额外的 `追加按键: "{ENTER}"`，并在点击确认后预留 `2s` 等待弹窗关闭/过渡。
5. **云电脑 Chrome DevTools Console 快速验真**
   - 给用户一条只读命令直接确认命中数量与真实节点（首次粘贴若提示警告，先输入 `allow pasting` 回车）：
     ```js
     $x('//button//*[text()="确 定"]').map(e => e.outerHTML)
     ```
   - 看清所有命中节点后再改代码，避免盲改重试。

---

## 3. `xbot-bash` 修改 VisualFlow 高频编译报错与处理

| 错误码 / 现象 | 原因 | 标准处理 |
| --- | --- | --- |
| `visualflow_parse_21043`（`authored_args_access`） | 老模板 `main` 正文中把局部变量命名为 `args`（如第 10 块 `args = 必要参数.reset_params` 和第 18 块 `run(args)`），`xbot-bash flow edit` 禁止在 VisualFlow 正文里读写 `args` | 在**单次** `flow edit` 跨块替换中将正文内所有 `args` 统一重命名为 `run_args`（无 `Out` 参数时零副作用）。重编译时 Python snippet 中的 `#` 注释可能被 Studio 自动抽成独立注释块，属无害行为，用 `flow read` 复核逻辑即可 |
| `visualflow_parse_21044` | 流程中存在历史遗留失效原型块（如旧验证码扩展包块），整页重编译被拦截 | **不要**擅自删除无关旧块或修改磁盘文件；直接指引用户在 Studio UI 中单块修改 |
| URL 判等过严导致的假“元素失效” | 站点改版后跳转路径变化（如 `/aurora/home` → `/aurora/ad/ai-nex`） | 先对照报错截图判断是否已登录成功；登录态判断改为前缀包含（如 `包含 "https://.../aurora/"`），子账户切换 `URL检查` 改用 `多版本URL` 列表 |

---

## 4. 排错与外围工具安全边界

- **无影云电脑窗口（`stream_viewer`）**：本质为远程视频流，内部无 DOM/UIAutomation 树。仅可做只读截屏辅助观察，**严禁**在未确认的情况下盲点云电脑内的删除、提交、输密等业务按钮。
- **飞书多维表格画布（Canvas）虚拟渲染单元格**：通过 `chrome-devtools` 操作时，**严禁**在未确认单元格文本编辑器已聚焦的情况下发送 `Control+A` + `Backspace`（焦点一旦退回画布，会全选并清空整张表）；若不慎误清，立即通过右上角 **`... → 历史记录`** 预览并还原到上一分钟版本即可无损恢复。

---

## 5. 跨机 Cookie 调试流程（云电脑 → 本地 Chrome 读取真实 DOM）

### 何时使用（主动提示用户）
当遇到以下任一情况，仅靠报错截图和单条 `$x(...)` 不足以安全修改代码时，**主动提示用户用 Cookie 把云电脑登录态导到本地 Chrome**，由 AI 直接连接本地页面读取真实 DOM 并验证：
- 目标平台整页迁移/大改版（如旧版页面重定向到新版，日期选择器、标题、店铺名、下载按钮全变了）；
- 需要连续排查多个弹窗/子 Tab/下拉框的真实交互与唯一 XPath；
- 需要实地点击下载一份样本 Excel，核对**表头列名、时间跨度（单日 vs 近 30 天）及日期格式**（如已变为 `YYYY-MM-DD` 时避免继续走 `%Y%m%d` 解析逻辑）。

### 提示用户的标准步骤（安全脱敏）
1. **插件准备**：确认云电脑与本地 Chrome 均已安装开源 **Cookie-Editor**（Manifest V3，认准作者 `Moustachauve` / [cookie-editor.com](https://cookie-editor.com/) / GitHub Release `cookie-editor-chrome-*.zip`；避开商店同名山寨 `EditThisCookie`）。若无法访问应用商店，可从 GitHub Release 下载 `.zip` 解压后在 `chrome://extensions/` 开启「开发者模式」→「加载已解压的扩展程序」。
2. **在云电脑导出**：打开已登录的目标业务页面 → 点右上角 Cookie-Editor 图标 → 首次弹出权限请求时点 **`This site`**（并允许）→ 点底部最右侧第 4 个图标（**箭头向右出框 = Export**）→ 选择 **JSON**（复制到剪贴板）。
3. **安全红线**：**提醒用户严禁把 Cookie JSON 粘贴到对话中**，仅在本地浏览器里直接导入。
4. **在本地 Chrome 导入**：打开目标站点首页（如 `https://jdsz.jd.com/`）→ 点 Cookie-Editor 图标（同样点一次 `This site` 授权）→ 点底部第 3 个图标（**箭头向右进框 = Import**）→ 粘贴 JSON 并点 **Import** → **刷新页面**，进入目标报错页面后告知 AI。

### AI 接手后的核验动作
- 调用 `chrome-devtools` `list_pages` 定位目标标签页，优先用 `evaluate_script` 读取真实 DOM 并验证每条候选 XPath **唯一命中（`snapshotLength === 1`）**（重型页面 `take_screenshot` 若超时可直接依赖 DOM 结果）。
- 若涉及数据导出，先点击下载一份样本并校验 Excel 表头、行数跨度和日期列格式；**若表结构或字段口径发生变化，必须先停下来请用户/客户确认后再改代码**。
- **回退方案**：若站点因 IP/设备指纹变更踢下线，可提示用户额外导一次根域 Cookie（如 `.jd.com`）重试；仍失败则退回给用户一段只读 `F12` Console 勘察脚本在云电脑执行并贴回 JSON 结果。
