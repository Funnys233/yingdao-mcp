# 影刀本地流程编辑器 0.2.0

适用于 Mac 版影刀明文 v2 测试工程。可独立使用，也可以和 [yingdao-mcp](https://github.com/Funnys233/yingdao-mcp) 的 Studio 代理并存。仅依赖 Python 标准库，不连接影刀端口。默认只读，按需导出草稿或开启单个应用的写入。

已在影刀 1.22.20 上从空白主流程写入日志、注释、子流程与调用。设计器保存、退出并重开后，按顺序打印主流程开始、子流程执行、主流程结束。详细见[真实设计器验证](STUDIO-TEST.md)。

## 先用合成样例试用

进入仓库的 `macos` 目录后运行下面的命令。未指定 `--project` 时使用合成样例，不接触影刀应用。

```sh
python3 -B flow_local.py index
python3 -B flow_local.py blocks main
python3 -B flow_local.py preview example.json > preview.json
python3 -B flow_local.py --out ./drafts export example.json preview.json
python3 -B verify_project.py
python3 -B -m unittest -q
```

[example.json](example.json) 中的指令 ID 属于合成样例。示例在已有日志前增加注释与子流程调用。导出目录内的 `manifest.json` 记录计划，`changes/xbot_robot/` 仅包含变化文件。请勿直接用差异目录覆盖完整工程。

## 在 Mac 版空白测试应用上复现

1. 在影刀新建 PC 自动化应用，取唯一名称，单击“保存”。退出设计器，等它同步完成。测试时无需发版或更改源码查看权限。
2. 指定这个应用的本地目录，核对 `index` 输出的主流程为空。实测路径形如 `~/Library/Application Support/Shadowbot/users/<用户目录>/apps/<应用目录>/xbot_robot`。只在独立测试应用上操作。不要在运行、编辑或同步期间写入。
3. 使用 [blank-demo.json](blank-demo.json) 预览。下面的路径和名称是占位示例，请替换为实际值。备份目录和草稿目录均须放在影刀数据目录外。

```sh
PROJECT="/绝对路径/测试工程/xbot_robot"
APP="本次测试应用的完整名称"
BACKUPS="$PWD/backups"
python3 -B flow_local.py --project "$PROJECT" index
python3 -B verify_project.py --project "$PROJECT"
python3 -B flow_local.py --project "$PROJECT" preview blank-demo.json > preview.json
python3 -B flow_local.py --project "$PROJECT" --out ./drafts export blank-demo.json preview.json
```

4. 检查预览只涉及主流程、`process90` 子流程、对应的 Python 和行号映射，以及应用清单。若工程有 `.dev/workspace.state.json`，还可能涉及该文件的断点列表。明确要写入时再执行下条命令。它会从源工程重新计算计划，不直接复制导出的文件。

```sh
python3 -B flow_local.py --project "$PROJECT" --write-app "$APP" --backups "$BACKUPS" apply blank-demo.json preview.json
```

5. 输出 `verified: true` 表示写入后回读一致。保留输出中的备份目录。重新进入影刀设计器检查画布，保存并退出，再重开运行。预期得到 `YD-D1 → YD-D2 → YD-D3`。上方示例仅用于空白工程，在已经存在 `process90` 的应用中会被拒绝。

### 回退

关闭设计器。仅使用本工具创建、未经改动的可信本机备份。把末尾参数替换成写入结果中备份目录的短名称。当前工程与写入时的摘要不一致时会停止，避免覆盖后续编辑。恢复动作也会先备份当前状态。

```sh
python3 -B flow_local.py --project "$PROJECT" --write-app "$APP" --backups "$BACKUPS" restore before-实际备份标识
```

备份覆盖工具读取的流程源码、清单及适用的工作区文件，不是完整的影刀应用备份。它不包含凭据、虚拟环境、资源库或签名文件的专门备份。工程源码和变量本身可能含敏感信息，草稿和备份应仅保存在受保护的本地目录。不要把它们提交到公开仓库。

## 作为 MCP 服务使用

在客户端中使用一个独立服务名。以下示例提供检查、预览与导出，默认不能改工程。路径请用绝对路径。未指定 `--out` 时也不会提供导出工具。

```toml
[mcp_servers.yingdao_flow_local]
command = "/opt/homebrew/bin/python3"
args = ["-B", "/绝对路径/yingdao-mcp/macos/flow_local.py", "--project", "/绝对路径/测试工程/xbot_robot", "--out", "/绝对路径/本地草稿", "serve"]
```

若需要让客户端直接写入该测试应用，可把上面的 `args` 替换为以下内容。写入时要确保设计器已关闭，备份目录位于影刀数据目录外。工具参数不能另选目标路径。

```toml
args = ["-B", "/绝对路径/yingdao-mcp/macos/flow_local.py", "--project", "/绝对路径/测试工程/xbot_robot", "--out", "/绝对路径/本地草稿", "--write-app", "本次测试应用的完整名称", "--backups", "/绝对路径/本地备份", "serve"]
```

| 工具 | 用途 |
|---|---|
| `flow_index` | 返回流程文件标识、显示名、指令数、静态调用关系及工程摘要 |
| `flow_blocks` | 传入 `{"flow":"main"}` 查看位置、指令 ID、类型、启用状态、Python 行号 |
| `flow_preview` | 传入 `{"ops":[...]}`，得到 `revision` 和 `draft_revision`，不写文件 |
| `flow_export` | 传入与预览相同的 `ops` 和两个摘要，在 `--out` 下生成独立差异草稿 |
| `flow_apply` | 仅显式启用后提供。使用相同的操作和摘要，先备份，再写入并回读验证 |

## 支持的修改

| 操作 | 必填字段（除 op 外） | 行为 |
|---|---|---|
| `log` | flow、text | 增加一条纯文本信息日志 |
| `comment` | flow、text | 增加单行注释 |
| `call` | flow、target | 调用无参数、无返回值的可视化子流程 |
| `remove` | flow、id | 移除日志、注释或无参无返回值调用 |
| `add_flow` | flow、name、text | 用新的 process 加正整数标识创建带一条初始日志的子流程 |
| `remove_flow` | flow | 移除未被引用的可视化子流程 |

前三项可传 `before`，值为现有指令 ID，省略时在支持的流程末尾追加。每批最多 50 步。使用 `flow_blocks` 获取真实 ID。要删除子流程，先移除引用它的调用，再移除子流程。应用启动流程、最后一条指令和部分带断点的指令受到保护。若子流程仍记录为打开的标签，请先在设计器中关掉该标签并保存退出。

## 文件结构和限制

- `package.json` 的 `flows` 登记子流程。`.dev/<标识>.flow.json` 的 `blocks` 记录可视化顺序。只修改 JSON 时，实测画布会更新，已有 Python 仍可能执行旧逻辑。
- `<标识>.py` 载有实际步骤。`.dev/<标识>.pdb` 记录每个步骤在 Python 中的起止行号。新增或删除步骤时同时校正 `_block` 和适用的 `#NOTE` 编号。
- 新建 Mac 应用可能只有空的 `blocks`、带 `pass` 的入口和缺失的行号文件。仅在匹配已验证的空白模板时初始化第一条指令。
- 仅支持明文 `package_version = 2` 工程。写入限主流程和形如 `process90` 的可视化流程。不改代码子流程、不插入任意代码、不编辑控制结构，不处理受保护的格式。动态构造的引用无法完全静态识别。
- 写入按文件替换并校验。普通写入失败会尝试回滚，断电、强制终止或其他进程同时修改仍可能需要人工恢复。工具锁只能协调该工具自身，无法阻止影刀或其他程序改文件。未验证跨设备同步、发版及其他版本。

## 许可

本模块遵循仓库的 [MIT 许可](../LICENSE)。
