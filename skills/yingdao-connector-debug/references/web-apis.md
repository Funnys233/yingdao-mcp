# 影刀网页接口速查手册

> **安全红线**：所有脚本均通过 `chrome-devtools` `evaluate_script` 在对应已登录浏览器标签页同源执行。**严禁**在返回值、日志或回复中输出明文 `ACCESS_TOKEN`、Cookie 或密码。

---

## 1. Tab 2：`connector.yingdao.com`（官方通用接口，不受台账限制）

只要当前连接器网页具备平台管理员权限，即可查询全平台任意企业、空间、异常任务、运行记录与完整 RPA 日志，**不依赖监控中心飞书台账**。

- **Base URL**：`((window.YD && window.YD.API_URL) || 'https://api.yingdao.com').replace(/\/+$/, '')`
- **通用请求头**：
  ```js
  const tok = localStorage.getItem('ACCESS_TOKEN') || '';
  const H = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'X-auth-code': tok,
    'X-Connector-Token': tok,
  };
  // 租户/空间级接口必须额外携带：
  const H2 = { ...H, 'X-Tenant-Id': String(tenantId), 'X-Space-Id': String(spaceId) };
  ```

### 1.1 按公司名搜索租户与空间
- `GET /connector/v1/general/admin/tenants?tenantName=<keyword>&page=1&size=20`
- **避坑**：筛选参数名是 **`tenantName`**，不是 `name`（传 `name` 会被忽略并返回全量 58,000+ 家）。
- **返回要点**：`data[].{ tenantId, tenantName, spaces: [{ spaceId, spaceName, subscriptionType, expiryTime, quotas }] }`。
- 注意同名公司可能存在多个租户（如历史测试/停用租户），优先选择带 `subscriptionType: "paid"` 或与用户空间名匹配的租户。

### 1.2 查询指定租户的空间列表
- `GET /connector/v1/general/admin/spaces?tenantId=<tenantId>`
- 需要同时在请求头传 `X-Tenant-Id` 和 query 参数传 `tenantId`（缺失 query 会返回 `code: 400`）。

### 1.3 查询运行记录 / 异常任务
- `POST /connector/admin/task-jobs`（请求头需带 `X-Tenant-Id` + `X-Space-Id`）
- **必填字段**：body **必须**包含 `runDate: "YYYY-MM-DD"`，否则返回 `code: 400 [runDate不能为null]`。
- **避坑**：按特定公司筛选时，除请求头 `X-Tenant-Id` / `X-Space-Id` 外，body 中也应显式传 `companyId: "<spaceId>"`，否则部分状态查询可能返回跨租户数据；排查人工重跑/测试任务时，除了 `abnormal` 还要同时查 `cancel`、`running`、`complete`。
- **示例请求体**：
  ```json
  {
    "page": 1,
    "size": 20,
    "runDate": "2026-12-21",
    "status": "abnormal"
  }
  ```
- 常用 `status` 枚举：`abnormal`（异常）、`shop_disappear`（异常-店铺不存在）、`no_data`（未出数）、`running`、`pending`、`complete`、`cancel`。
- **返回要点**：`data[].{ id, createTime, taskName, taskId, inputParams, collectStartDate, collectEndDate, runTimes, platformName, platformAppName, companyName, shopName, robotName, robotId, desktopUuid, robotLoginAccount, errorScreenshotUrl, status, errorCodeDesc, priority, errorMsg, nextRetryTime }`。

### 1.4 查询某任务的历史运行实例
- `GET /connector/admin/task-jobs/{taskJobId}/run-records`（请求头需带 `X-Tenant-Id` + `X-Space-Id`）
- **返回要点**：`data[].{ relaJobUuid, status, startTime, endTime, errorMsg }`。通常 `data[0]` 为最新一次执行。

### 1.5 查询完整 RPA 日志
- `POST /connector/admin/task-jobs/rpa-logs`（请求头需带 `X-Tenant-Id` + `X-Space-Id`）
- **请求体**：
  ```json
  {
    "page": 1,
    "size": 200,
    "taskJobId": "<jobId>",
    "relaJobUuid": "<relaJobUuid>"
  }
  ```
- **返回要点**：`page.total` + `data[].{ time, level, text, logId }`。若 `page.total > 200`，继续翻页或只取尾部报错段；定位底层指令集时优先搜索 `xbot_extensions.activity_`、`_block`、`Traceback`、`<FinallyRaise>`。

### 1.6 查询任务已保存的自定义入参（核对网页传参）
- `GET /connector/company/task/displayTaskParam?taskId=<taskId>`（请求头需带 `X-Tenant-Id` + `X-Space-Id`）
- `GET /connector/company/task/displayTaskExtraParam?taskId=<taskId>`
- **返回要点**：`data[].{ name, value, type, description }`。
- **脱敏红线**：若参数为密码/导出密码/密钥类（如 `导出密码`），只校验 `len(value)` 及是否与旧值相同（布尔值），**严禁**在输出或日志中回显明文。

---

## 2. Tab 3：`console.yingdao.com`（应用 / 指令集查询与自动加协作）

- **Base URL**：`https://api.yingdao.com`
- **通用请求头**：
  ```js
  const tok = localStorage.getItem('ACCESS_TOKEN') || '';
  const H = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    Authorization: 'Bearer ' + tok,
  };
  ```
- **当前登录用户 ID（严重避坑）**：
  - **必须**读取字符串型 UUID：
    ```js
    const uid = localStorage.getItem('uuid') || (JSON.parse(localStorage.getItem('user') || '{}').uuid);
    ```
  - **严禁**使用数字型 `user.userId`：影刀用户 ID 是 18 位雪花 ID，JS float64 会丢失末位精度（例如 `900719925474099316` 会变成 `900719925474099300`），导致加协作对象错误或失败。

### 2.1 搜索应用 / 指令集
- `POST /api/console/app/list`
- **请求体**：`{ page: 1, size: 20, appName: "<keyword>" }`
- **返回要点**：`data[].{ appId, appName, appType, appTypeName, ownerName, ownerAccountName, ownerId, version, createTime, updateTime }`。
  - `appType`: `"app"`（应用 / 主流程连接器）或 `"activity"`（指令 / 底层指令集）。
  - **匹配规则**：优先精确匹配 `appName`；过滤掉包含 `--副本` 的条目（除非目标名称本身带副本）。

### 2.2 查询当前协作开发者列表
- `GET /api/console/user/relation/listDeveloperByOwner?appId=<appId>`
- **返回要点**：`data[].{ userId, userName, enterpriseUserName, authority }`。
- 若 `data` 中已存在 `String(x.userId) === String(uid)`，或应用本身 `String(ownerId) === String(uid)`，则已具备权限，无需重复添加。

### 2.3 添加单个协作开发者（自动执行）
- `POST /api/console/user/relation/addDeveloperRelation`
- **请求体**：`{ appId: "<appId>", userId: "<stringUuid>" }`
- **返回校验**：检查 `code === 200 && success === true`，必要时重新调 `listDeveloperByOwner` 复核。

### 2.4 其他可选辅助接口
- `POST /api/console/app/queryAppRelationList`：查询应用关联关系（如需要查某应用被哪些任务/用户使用）。
- `POST /api/console/user/relation/batchAddDeveloperRelation`：批量添加协作开发者。

---

## 3. Tab 1：`http://<monitor-host>/monitor/`（运维监控中心，仅限飞书台账内公司）

> **边界说明**：监控中心后端按飞书台账 `ops_ledger.json` 过滤「运维账号 → 负责公司」，不支持 `ops_account=ALL`（会返回 `400 未找到运维账号: ALL`）。目标公司在台账内时可直接复用它聚合好的视图与日志解析；不在台账内时改用第 1 节 Tab 2 官方通用接口。

| 方法 | 路径（相对 `/monitor/`） | 用途 |
| --- | --- | --- |
| `GET` | `./api/ops-accounts` | 获取台账中全部运维账号及对应公司数 |
| `GET` | `./api/overview?ops_account=<acc>&run_date=YYYY-MM-DD[&summary=1]` | 获取摘要或完整异常任务快照 |
| `GET` | `./api/jobs/{job_id}/detail?ops_account=<acc>` | 获取单任务 `run_records`、机器人信息及规范化 `rpa_logs` |
| `GET` | `./api/jobs/{job_id}/runs/{rela_job_uuid}/logs?ops_account=<acc>` | 查看历史运行实例 RPA 日志 |
| `GET` | `./api/clients/{tenant_id}/accounts?space_id=<sid>&ops_account=<acc>` | 查询指定公司/空间账密清单 |
| `POST` | `./api/clients/{tenant_id}/accounts/{account_id}/check?space_id=<sid>&ops_account=<acc>` | 触发账密登录校验（写操作，需确认） |
| `POST` | `./api/jobs/{job_id}/retry?ops_account=<acc>` | 下发任务重试（写操作，需确认） |
| `POST` | `./api/collaborators/status` / `add` / `batch-add` | 检测/添加监控台当前 `ops_account` 协作者（若目标本地开发账号与 `ops_account` 不同，请改用第 2 节 Console 接口） |
