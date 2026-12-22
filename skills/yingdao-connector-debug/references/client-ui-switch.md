# 影刀本地客户端切换与指令集映射指南

## 1. MCP (`xbot-bash`) 与 UIAutomation 模拟点击分工

| 场景 | 推荐手段 | 说明 |
| --- | --- | --- |
| Studio 已打开且当前就是目标应用/指令集 | `yingdao` MCP `xbot-bash` | 直接 `app info`、`flow list`、`flow read`、`selector get`、`diagnostics snapshot` |
| `xbot-bash app info` 返回 `studio is not open` | [scripts/shadowbot_ui.ps1](../scripts/shadowbot_ui.ps1) | 通过 UIAutomation 定位 `ShadowBot.Shell` 搜索框与列表项，模拟点击进入 Studio |
| 需要从主流程连接器切到另一个应用或底层指令集 | `xbot-bash app info` 检查未保存改动 → `shadowbot_ui.ps1` | 切完后再切回 `xbot-bash` 读取目标源码 |

## 2. 切换前检查清单

1. **防丢改动**：若当前 Studio 正打开某个应用，先执行 `xbot-bash app info` 查看 `has_unsaved_changes`。若为 `true`，先提醒用户保存/确认再切换。
2. **新加协作的刷新延迟**：刚在 Console 调用 `addDeveloperRelation` 给当前账号添加协作者后，本地影刀客户端列表可能需要等待几秒、切一次 Tab 或重新输入关键词才会出现；若 `search-open` 未匹配到，可先 `-Action inspect` 查看当前视图，或重新搜索。
3. **必须区分主流程应用与底层指令集**：
   - 本地影刀客户端「应用」顶栏下，左侧边栏有 3 个独立搜索域，右上角搜索框**只搜当前选中的那一个分组**：
     - **`-Section app`** → **`我开发的应用`**（`AddButton[0]`）：连接器主流程应用（`app_type="app"`）
     - **`-Section acquired`** → **`我获取的应用`**（`AddButton[1]`）
     - **`-Section activity`** → **`我开发的指令`**（`AddButton[2]`）：自定义指令集 / 登录扩展包（`app_type="activity"`，如 `登录扩展操作【ljq】`）
   - 若直接搜指令集名却停留在「我开发的应用」，列表必然为空！搜索前务必显式指定 `-Section app` 或 `-Section activity`。

## 3. 已验证的 `ShadowBot.Shell` WPF 控件结构（6.4.14）

- **进程名**：`ShadowBot.Shell`（`MainWindowTitle = '影刀'`，WPF `Window`）。
- **顶部导航 Tab（`MainTabList`）**：`ListBoxItem`（`Name = 'ShadowBot.Shell.Console.ViewModels.ModuleInfo'`），从左到右依次为：`应用`（0）、`触发器`（1）、`市场`（2）、`教程`（3）、`卓越中心`（4）。
- **左侧分组导航（`ScrollViewer`, 宽 < 360px, 高 > 400px）**：内部 3 个 `AutomationId='AddButton'` 按 `Y` 从上到下对应 `我开发的应用`（`app`）、`我获取的应用`（`acquired`）、`我开发的指令`（`activity`）；点击左侧文字区域（`sidebar.X + 90`, `addBtn.centerY`）即可切换分组。
- **右上角搜索框**：`ControlType.Edit`（`ClassName = 'TextBox'`）。
- **应用 / 指令行**：`ListBoxItem`（应用为 `AppItemViewModel`，指令行通过主列表区域坐标及子 `TextBlock` 通用兼容识别）。

## 4. 使用 `scripts/shadowbot_ui.ps1`

脚本必须以 `-STA` 模式运行（确保剪贴板写入中文不乱码），并已内置 `SetProcessDPIAware()` 确保高 DPI 屏幕坐标 1:1 对齐：

```powershell
# 1. 只读勘察窗口位置、顶部 Tab、左侧分组坐标、搜索框和当前可见应用/指令列表
powershell -NoProfile -STA -ExecutionPolicy Bypass -File "%USERPROFILE%\.gemini\config\skills\yingdao-connector-debug\scripts\shadowbot_ui.ps1" -Action inspect

# 2. 切换左侧分组（app=我开发的应用 | acquired=我获取的应用 | activity=我开发的指令）
powershell -NoProfile -STA -ExecutionPolicy Bypass -File "%USERPROFILE%\.gemini\config\skills\yingdao-connector-debug\scripts\shadowbot_ui.ps1" -Action switch-section -Section activity

# 3. 搜索并双击打开【主流程连接器应用】进入 Studio
powershell -NoProfile -STA -ExecutionPolicy Bypass -File "%USERPROFILE%\.gemini\config\skills\yingdao-connector-debug\scripts\shadowbot_ui.ps1" -Action search-open -Section app -Query "XHS0042-小红书聚光数据标准投基础报表(自选维度)数据连接器"

# 4. 搜索并双击打开【底层指令集】进入 Studio
powershell -NoProfile -STA -ExecutionPolicy Bypass -File "%USERPROFILE%\.gemini\config\skills\yingdao-connector-debug\scripts\shadowbot_ui.ps1" -Action search-open -Section activity -Query "登录扩展操作【ljq】"

# 5. 若当前停留在无未保存改动的 Studio 设计器，可自动关闭返回主列表再搜索打开
powershell -NoProfile -STA -ExecutionPolicy Bypass -File "%USERPROFILE%\.gemini\config\skills\yingdao-connector-debug\scripts\shadowbot_ui.ps1" -Action search-open -Section activity -AutoCloseStudio -Query "阿里妈妈多平台数据获取【ljq】"

# 6. 单独关闭空闲 Studio 设计器返回主列表（务必先通过 xbot-bash app info 确认 has_unsaved_changes=false）
powershell -NoProfile -STA -ExecutionPolicy Bypass -File "%USERPROFILE%\.gemini\config\skills\yingdao-connector-debug\scripts\shadowbot_ui.ps1" -Action close-studio
```

- `search-open` 匹配策略：优先精确匹配显示名；其次子串匹配，并默认排除 `--副本`（除非 `-Query` 本身含 `副本`）。
- 打开后等待几秒，用 `xbot-bash app info` 确认 Studio 已成功加载目标 `app_id` / `name`。

## 5. 从 `activity_<id>` 映射到底层指令集显示名（只读）

当完整 `rpa-logs` 只暴露扩展包名（如 `xbot_extensions.activity_e294905a`）而未给出中文显示名时：

1. 在本地只读查看当前用户目录（`<user_uuid>` 对应 `localStorage.getItem('uuid')` 或 `ShadowBot\users\` 下的数字目录）：
   - 主应用：`C:\Users\Administrator\AppData\Local\ShadowBot\users\<user_uuid>\apps\<app_uuid>\xbot_robot\package.json`
   - 依赖指令集：`C:\Users\Administrator\AppData\Local\ShadowBot\users\<user_uuid>\apps\<app_uuid>\xbot_extensions\activity_<id>\package.json`
2. 直接读取该 `package.json` 中的 `name` / `title` 字段，即可拿到精确的指令集显示名（推荐直接调用 `yingdao_ops` MCP 的 `resolve_activity_name` 工具自动扫描）。
3. 若主流程连接器已在 Studio 打开，也可直接用 `xbot-bash flow read` 看 `process11`（`main_`）调用的指令与注释。
4. **严禁**直接编辑磁盘上的任何影刀应用文件（会破坏 `package.sigstore` 与 `.enc` 签名一致性）。

## 6. 标准发版与更新依赖闭环（已实测验证 6.4.14）

当修改了底层指令集（`activity`）并需要让连接器应用（`app`）生效时，按以下 4 步执行：

1. **保存并关闭设计器**：
   - 先 `xbot-bash app save` 并确认 `has_unsaved_changes: false`；
   - 运行 `shadowbot_ui.ps1 -Action close-studio` 返回主列表。
2. **指令集发版（主列表右键最稳）**：
   - 切 `-Section activity` 搜索指令集 → **右键该行（`AppItemViewModel`）** → 点击菜单项 **`发版`**（指令菜单顺序：编辑指令 / 查看指令详情 / **发版** / 分享 / 设置协作开发者 / ...）；
   - 在 **`发布版本`** 子窗口填写 `更新日志`（`Edit`），点击 **`确定`**，等待窗口关闭且列表状态显示 **`已发版`**（记下新版本号，如 `26.12.17`）。
   - *避坑*：Studio 顶部标题栏按钮在指令集下打开的是 `编辑指令信息` 弹窗（不是发版）；主列表**右键 → 发版**对 `app` 与 `activity` 均统一可用。
3. **打开主流程连接器应用更新单个指令集**：
   - 切 `-Section app` 搜索并打开连接器应用进入 Studio；
   - 左侧选中 **`TabItem Name='自定义指令'`**（支持 `SelectionItemPattern.Select()`）；
   - 点击齿轮按钮 **`HelpText='自定义指令管理'`** 打开 **`自定义指令管理`** 子窗口；
   - 定位目标指令集名称所在的 `TextBlock`（匹配同行 `Y ± 25px` 内的按钮）：
     - 若看到 **`Button Name='更新' Aid='UpgradeButton'`** → 点击更新并等待变为 **`已是最新`** 且 **`PART_UpdateTag`** 显示新版本号；
     - **严禁**直接点击左上角 **`全部更新`**，避免顺带升级其他无关依赖引发回归；
   - 点击 **`PART_Close`** 关闭弹窗，并执行 `xbot-bash app save` 保存应用。
4. **主流程应用发版**：
   - `shadowbot_ui.ps1 -Action close-studio` 返回主列表 → 切 `-Section app` 搜索主流程应用；
   - **右键该行** → 点击 **`发版`**（应用菜单顺序：运行应用 / 虚拟桌面中运行 / 编辑应用 / 修改应用信息 / **发版** / ...）；
   - 在 **`发布版本`** 子窗口填写 `更新日志`，点击 **`确定`**，等待窗口关闭。
