# 影刀数据连接器开发流程篇（复制变体 → 指令集发版 → 副本改造 → 总市场架）

本文沉淀了基于既有影刀数据连接器开发新变体（例如：同一页面新增不同时间筛选口径、导出维度变体）的完整标准流程与实测避坑要点，与主文件 [SKILL.md](../SKILL.md) 的「排错篇」互补。

> **安全红线**：严禁在聊天、文档、日志或总连接器预览图中暴露明文 Cookie、`ACCESS_TOKEN`、账号密码、未打码的客户后台账号/流水单号/金额；严禁绕过 Studio 直接修改磁盘上的加密应用文件。

---

## 全流程总览（8 步闭环）

```text
1. 双端查重与定名（总连接器 + 控制台，确定顺延编号与统一命名）
2. 摸底副本与依赖（读取全部流程 + package.json + 自动给底层指令集加协作）
3. 页面 DOM / 接口 / 样本 Excel 三重验真（不盲改，提前抓出导出选项与日期列坑）
4. 选择改造方案（优先方案 B：指令集新建独立流程，老流程一行不动）
5. 指令集新建流程 → 加断言 → 启用指令开关（小眼睛）→ 校验发版
6. 切回副本 → 单项更新依赖 → 串行执行 5 处最小改造 → 校验发版
7. 连接器后台对齐原版配置并填表上架（严控预览图脱敏与确认提交）
8. 接口回读核验上架状态
```

---

## 第 1 步：需求拆解与双端查重编号

1. **同时核查「总连接器」和「影刀控制台」**，切勿仅凭口头经验选编号：
   - **总连接器**（查重上架应用）：`POST /connector/platform/app/list`，body `{ page: 1, size: 50, appName: "<关键词或编号>" }`
   - **影刀控制台**（查重未上架草稿与副本）：`POST /api/console/app/list`，body `{ page: 1, size: 50, appName: "<关键词或编号>" }`（`includeCopies: true`）
2. **编号规则**：
   - 先确认指定编号是否已被占用（包括 `--副本` 与已上架应用）；
   - 再查目标需求关键词（如 `结算时间`）是否已存在，避免重复开发；
   - 拉取同前缀全部常规编号（排除 `9999` 等测试占位号，通常不建议回填中间历史空号），**顺延取 `最大常规编号 + 1`**，并与用户确认最终应用名（例如是否去掉 `【v2】`）。
3. **四层命名对齐标准**（以同一报表新变体 `<变体>` 为例）：

| 层级 | 命名规则 | 示例结构 |
| --- | --- | --- |
| 连接器应用名 | `<前缀><新编号>-<平台><板块><页面><变体>连接器` | `JD0320-京准通...分日明细结算时间连接器` |
| 应用说明 / `process1` `命名模板` / 基础表名 / `bizInfos.dataTableName` | 下划线分隔，末尾加 `_<变体>` | `京准通_..._分日明细_结算时间` |
| `SheetSplit` 拆表输出数据集 | 保留子表段，末尾加 `_<变体>` | `..._正常扣费_分日明细_结算时间` / `..._退货返款_分日明细_结算时间` |
| `process2` 归档 `多级目录` | 原目录末尾加 `_<变体>`（防混存覆盖） | `glv['子平台'] + "\\...\\分日明细_结算时间"` |

---

## 第 2 步：摸底副本结构、底层依赖与协作者

1. 请用户（或自行）基于相似原版应用**添加协作 → 复制为 `--副本`**，在 Studio 打开副本。
2. 用 `xbot-bash` 只读摸底：
   - `xbot-bash app info`（确认 `app_id` 与 `has_unsaved_changes: false`）；
   - `xbot-bash flow list` → 依次 `flow read` 全部核心流程：`main`、`A 获取必要参数`（`process1`）、`main_`（`process3`）、`B_Down`、`C 处理单个文件`（`process2`）；
   - 只读检查副本 `xbot_robot/package.json`：弄清取数逻辑是在副本内还是在共享底层指令集（`xbot_extensions.activity_<id>`）里，以及副本自身是否装有底层子包（如 `chrome`、`cdp_chrome`、`minitools`、`global`）。
3. 对需要查阅/新增流程的底层指令集，先调用 `console_ensure_collaborator(app_name, app_type="activity")` 自动授权。

---

## 第 3 步：页面 DOM、接口与真实样本 Excel 三重验真

> **原则：没看到真实 DOM 和真实导出的目标 Excel 之前，不盲写代码。**

1. **获取页面登录态**：让用户在本地 Chrome 打开目标页面（跨机场景用官方 **Cookie-Editor** 导出并直接导入本地 Chrome，**严禁把 Cookie JSON 粘贴到聊天中**）。
2. **验证唯一 XPath 与交互方式**（通过 `chrome-devtools`）：
   - 核实下拉框触发器与目标选项的 XPath 均**唯一命中 1 个**（如优先结合相邻稳定容器锚定：`//div[contains(@class,"jd-date-editor")]/preceding-sibling::div[contains(@class,"jd-select")][1]//input` 与 `//li[contains(@class,"jd-select-dropdown__item") and normalize-space()="结算时间"]`）；
   - 实测与指令集一致的点击方式（如 `CDPClick` 的 `js` 模式）能否展开下拉框、选中选项并触发页面重查；
   - 若用户浏览器开启了网页翻译（DOM 中出现 `<font dir="auto">` 包裹），优先用 `normalize-space(.)` 文本匹配与稳定 class，避免依赖 `/text()`。
3. **核对后端请求变化**（`list_network_requests` / `get_network_request`，**严禁输出 `Cookie` 等请求头**）：
   - 确认切换筛选条件后查询接口参数确实改变（如 `dateType: 1 → 2`）；
   - 确认导出接口参数对应正确选项（如 `withDailyData: 0 → 1` 代表汇总 vs 明细）。
4. **避免干扰线上共享账号**：
   - 若在「下载报表 / 导出中心」看到同时段有非自己触发的新任务（说明可能有机器人正在运行并会删除第 1 行记录），**立刻停止在该账号继续生成测试导出**，改用只读抽屉查看字段，或请用户手动导 1 份单日样本发来。
5. **拿到真实样本 Excel 后必核 3 项**：
   - **导出选项与拆表是否匹配**：不要默认原代码一定正确！实测对比「汇总」与「明细」导出的 Sheet 名，确认新变体点击的导出单选能产出 `SheetSplit` 期待的 Sheet（例如 `正常扣费` / `退货返款`）。
   - **业务日期列与筛选日期是否错位**：若新表里**没有**对应新筛选口径的日期列，且现有业务日期列（如 `完成日期` / `返款日期`）与页面筛选日期相差 1 天（或多天），则 `DataCheck` **不能继续检查旧业务日期列**，否则天天误报失败——应改用取数指令自动插入的 **`RPA页面日期`**（确认 `AppendColumns` 发生在 `DataCheck` 之前）。
   - **去重主键与分组列**：逐列核对 `process2` 排名 `groupby` 列、去重主键与 `bizInfos` 指标清单是否全部存在于样本 Excel 表头。

---

## 第 4 步：改造方案选择（改指令集要极其谨慎）

当副本的 `B_Down` 只是调用共享指令集流程的薄壳时，向用户清晰说明并优先推荐 **方案 B**：

| 方案 | 做法 | 适用性与风险 |
| --- | --- | --- |
| 方案 A（改老流程加可选参数） | 给原流程加 `In` 参数（默认保持旧值） | 仍会修改线上老流程源码，存在回归风险 |
| **方案 B（推荐）** | 在底层指令集内**新建独立流程**（老流程一行不动） | 线上原版 **100% 零影响**；直接复用指令集已有子包与登录判断，符合团队规范 |
| 方案 C（完全不碰指令集，搬进副本） | 将取数代码完整迁入副本 | 副本通常缺少 `chrome`/`cdp_chrome`/`minitools`/`global` 子包，需补包或重写，且后续难统一维护 |

- **命名仿照既有分组惯例**：复制前先读取指令集 `package.json` 的 `flows` 与 `flow_groups`，对齐同分组命名（如 `京东联盟-数据报表-结算信息-普通推广-分日明细-结算时间`）。

---

## 第 5 步：指令集新建流程 → 启用指令开关 → 校验发版

1. **确认副本无未保存改动后切入指令集**：`shadowbot_client_action(action="search-open", section="activity", auto_close_studio=true, query="<指令集名>")`。
2. **复制源流程**：`xbot-bash flow copy --flow <源flow_id> --name "<新流程名>"`（自动保留入出参和所属分组）。
3. **仅在新流程内做最小修改，并加切换断言**：
   - 在选日期前插入切下拉框步骤，并紧接 `GetElementAttrByXpath` 回读 `value`——**若 `!= "<目标值>"` 直接抛异常**，防止页面未切成功时静默把旧口径数据写进新表；
   - 按实测样本修正导出弹窗单选（如 `分日明细`）；
   - 将基础数据集名及拆表后数据集名均加上 `_<变体>` 后缀；
   - 源流程保持 **0 改动**。
4. **静态校验与历史报错边界**：
   - 跑 `xbot-bash diagnostics snapshot`：确认**源流程与新流程均为 0 报错**；
   - 若指令集其他无关旧流程本身存在历史报错（如元素缺失），**先通知用户，严禁顺手修复**。
5. **★ 必做：开启新指令的「启用开关」（小眼睛图标）**：
   - `flow copy` 新建的指令在指令集右侧流程树里**默认是隐藏/禁用态**，行内会出现 `AutomationId='PART_IsOpened'`、`HelpText='点击启用该指令'`（关闭小眼睛图标，UIA **`ToggleState=On`**）。
   - **必须先启用再发版**：通过 UIA 定位 `AutomationId='<新流程名>.flow'` 下的 `PART_IsOpened`，调用 **`TogglePattern.Toggle()`**（**不是** `InvokePattern`！），开启后该按钮消失，与正常已启用指令一致。
6. **保存并发版**：
   - `xbot-bash app save` → 确认 `has_unsaved_changes: false` → `shadowbot_client_action(action="close-studio")`；
   - 在 `我开发的指令` 主列表**右键该行 → `发版`**（UIA 避坑：`MenuItem.Current.Name` 为 ViewModel 类名，需读取子 `TextBlock` 匹配 `'发版'`）→ 填写简明更新日志 → 点击 **`确定`** → 回读确认状态为 `已发版` 并记下新版本号。

---

## 第 6 步：切回副本 → 单项更新依赖 → 串行执行 5 处改造

1. **打开副本应用**：`shadowbot_client_action(action="search-open", section="app", query="<副本应用名>")`。
2. **仅单项更新目标指令集**：
   - 左侧切 `TabItem Name='自定义指令'` → 点击齿轮按钮 `HelpText='自定义指令管理'` → 找到目标指令集同行（`Y ± 30px`）的 **`UpgradeButton`（`更新`）** 点击；**严禁点击 `全部更新`**。
   - **★ 校验升级完成避坑**：升级前 `PART_UpdateTag` 就已经显示目标新版本号，**切勿只匹配版本号文本即关闭弹窗！** 必须确认按钮不再是 `更新中`，并在本地只读核查副本 `xbot_robot/package.json` 的版本以及 `xbot_extensions/<id>/<新flow_id>.py` 已存在。
3. **★ 严禁并发编辑同一 Studio 应用**：
   - 对同一应用内的 `app update` 与各 `flow edit` **必须串行逐条执行**；并发调用可能触发 Studio `Object reference not set to an instance of an object`，甚至将正在编辑的 VisualFlow **短暂置空为 `pass`**。
   - 若出现该情况，**先别覆盖保存**，立刻用先前 `flow read` 备份的完整源码通过 `xbot-bash flow write --flow <id> --stdin` 恢复，并重新 `flow read` 复核 + `diagnostics snapshot`。
4. **5 处最小改造清单**：
   1. **应用元数据**：`xbot-bash app update --name "<新连接器名>" --description "<新命名模板>"`；
   2. **`process1`（`A 获取必要参数`）**：修改 `命名模板` 为新模板名（若旧模板第 36 行 `获取资产` 含 `package.variables[...] = ...` 多目标解包导致 `xbot-bash flow edit` 报 **`visualflow_parse_21020`**，**不要强改整页**，直接请用户在 Studio UI 点开第 4 块手改并 `Ctrl+S`）；
   3. **`B_Down`（CodeFlow）**：将 `import` 指向新发布的 `<新flow_id>`（如 `process209`）；
   4. **`process2`（`C 处理单个文件`）**：将 `多级目录` 末尾加上 `_<变体>`；
   5. **`process3`（`main_`）**：若样本表无新口径日期列，将 `DataCheck` 的 `检查日期字段名` 改为 `"RPA页面日期"`（否则按真实日期列名配置）。
5. **验收保存**：逐项复核上述 5 处 + `xbot-bash diagnostics snapshot`（确认 `static_errors: []`）+ `app save`；提醒用户可顺手替换旧说明图，然后由用户确认（或自行）在 `我开发的应用` 发版。

---

## 第 7 步：总连接器后台（`connector.yingdao.com/app`）上架

1. **先拉原版配置作为模板**（只读）：
   - `GET /connector/platform/app/detail?id=<原版平台记录id>`，提取 `platformType`、`secondPlatformType`、`appPriority`、`outputDataTime`、`runtimeLength`、`extraParams`、`bizInfos`、`previewPic` 等字段；
   - 可同时参照当前运维账号自己历史已上架应用的 `operations` 写法。
2. **填写 `应用管理` → `+ 添加应用` 表单**：
   - **应用**：在 `rc-select` 中搜索 `<前缀><新编号>` 选中（确认已发版才会出现在下拉列表）；
   - **一级平台 / 二级平台 / 应用优先级 / 是否上架（`是`）/ 平均运行时间 / 出数时间 / 是否需要额外参数**：与原版对齐；
   - **运维人员**：与当前负责人账号保持一致（或按用户指定）；
   - **数据表格**：填写新的 `<命名模板>`；
   - **采集周期**：对齐原版（如 `日报/周报/月报`）；
   - **指标**：填入导出 Excel 全部列名（给市场用户展示「能取到哪些字段」；多张拆分表按原版格式汇总核对样本表头）。
3. **★ 预览图（`应用平台预览图`，必填 `*`）脱敏与确认红线**：
   - **严禁**将未打码的实时客户页面截图直接上传总连接器市场（含账号名、流水单号、金额）；
   - 若原版打码图含旧口径文字（如左上角 `费用时间`），**不要静默上传并点确定**——填完其余字段后停在弹窗，提示用户自行上传新打码截图再点 `确定`（或经用户明确允许先复用原打码图）。
4. **回读验证**：用户点 `确定` 上架后，调用 `POST /connector/platform/app/list`（`appName: "<前缀><新编号>"`）确认 `shelved: "on"`、`shelvedName: "上架"`、`appUuid`、`platformType` 与 `operations` 全部正确。

---

## 实测避坑速查表

| 现象 / 坑点 | 原因 | 正确做法 |
| --- | --- | --- |
| 客户口头给的编号已被占 | 仅凭印象顺延，未查双端 | 先同时查 `platform/app/list` 与 `console/app/list` |
| `flow copy` 后新指令在外部不可见/灰色 | 新复制指令默认关闭 `PART_IsOpened`（`ToggleState=On`） | 发版前 UIA 调 **`TogglePattern.Toggle()`**（非 `InvokePattern`）开启 |
| 右键菜单找不到 `MenuItem Name="发版"` | WPF `MenuItem.Name` 是 ViewModel 类名 | 扫描子 `TextBlock.Name == "发版"` |
| `PART_UpdateTag` 已有新版本号但升级未完 | 该按钮显示的是「可更新目标版本」 | 盯按钮不再是 `更新中`，并复核本地 `package.json` 版本与 `<flow_id>.py` |
| `flow edit` 报空引用并清空 VisualFlow | 对同一 Studio 实例并发调用 `flow edit` | **严格串行**；异常立即用备份源码 `flow write --stdin` 恢复并复核 |
| `process1` 报 `visualflow_parse_21020` | 旧模板 `获取资产` 多变量解包不支持整页重编译 | 请用户在 Studio UI 单块修改 `命名模板` 后保存 |
| 切换筛选后 `DataCheck` 天天报错 | 明细表无新口径日期列，业务日期列早于筛选日期 | 改用自动插入的 `RPA页面日期` 校验 |
