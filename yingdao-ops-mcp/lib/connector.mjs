import { connectorFetch } from './auth.mjs';
import { resolveActivityNames } from './shadowbot_client.mjs';

export function todayInShanghai() {
  const now = new Date();
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return fmt.format(now);
}

export function classifyError(status, errorCodeDesc = '', errorMsg = '') {
  const combined = `${status || ''} ${errorCodeDesc || ''} ${errorMsg || ''}`;
  if (
    String(status).toLowerCase() === 'shop_disappear' ||
    /<客户运维-|短信接收异常|验证码超时|验证码为空|账密|密码错误|账号锁定|店铺不存在|登录状态失效/i.test(combined)
  ) {
    return {
      category: 'ops',
      reason: String(status).toLowerCase() === 'shop_disappear' ? '店铺不存在' : '客户运维/账密/短信类异常',
    };
  }
  if (
    /<修复等级-元素失效>|xpath不正确|找到了0个元素|元素失效|未找到元素|获取元素/i.test(combined)
  ) {
    return {
      category: 'element',
      reason: '元素失效/选择器未匹配',
    };
  }
  return {
    category: 'code',
    reason: '逻辑/接口/脚本或其他异常',
  };
}

export function parseLogDiagnostics(rpaLogs = [], fallbackErrorMsg = '') {
  const activityIds = new Set();
  const blocks = [];
  const xpaths = new Set();
  const errorSegments = [];

  const textLines = [];
  for (const entry of rpaLogs) {
    const t = String(entry?.text ?? entry?.content ?? entry?.message ?? entry?.msg ?? '');
    const level = String(entry?.level || '').trim();
    const time = String(entry?.time || '');
    textLines.push({ logId: entry?.logId ?? null, time, level, text: t });
  }

  const fullText = `${fallbackErrorMsg || ''}\n${textLines.map((l) => l.text).join('\n')}`;

  for (const m of fullText.matchAll(/xbot_extensions[.\\/](activity_[a-zA-Z0-9_]+)/g)) {
    activityIds.add(m[1]);
  }
  for (const m of fullText.matchAll(/代码块:\s*"([^"]+)"\s*,\s*(\d+)\s*,\s*"([^"]*)"/g)) {
    const item = { block: m[1], line: Number(m[2]), step: m[3] };
    if (!blocks.some((b) => b.block === item.block && b.line === item.line && b.step === item.step)) {
      blocks.push(item);
    }
  }
  for (const m of fullText.matchAll(/(?:xpath[^【\n]*【|找到了0个元素！-\s*【)(\/\/[^】\n]+)】/gi)) {
    xpaths.add(m[1].trim());
  }

  // Extract Traceback / <FinallyRaise> segments separately from standalone 1-line `异常定位:` footers
  const tracebackSegments = [];
  const locationFooters = [];
  let i = 0;
  while (i < textLines.length) {
    const line = textLines[i].text;
    if (/Traceback \(most recent call last\):|Exception Group Traceback|<FinallyRaise>/i.test(line)) {
      const seg = [line];
      let j = i + 1;
      while (j < textLines.length && seg.length < 45) {
        const nextText = textLines[j].text;
        const nextLevel = textLines[j].level;
        if (
          /^(?:\s+|File "|During handling|The above exception|Exception:|ValueError:|KeyError:|TypeError:|RuntimeError:|<|===|>>>|\[SQL:|\[parameters:)/.test(
            nextText
          ) ||
          /错误|异常|error/i.test(nextLevel)
        ) {
          seg.push(nextText);
          j++;
        } else {
          break;
        }
      }
      const joined = seg.join('\n').slice(0, 4000);
      tracebackSegments.push(joined);
      errorSegments.push(joined);
      i = j;
    } else if (/异常定位:/i.test(line)) {
      locationFooters.push(line.trim());
      errorSegments.push(line.trim());
      i++;
    } else {
      i++;
    }
  }

  // Keep compact list of error/warn/tail lines (max 25; allow longer cap for multiline Traceback entries)
  const interesting = textLines.filter(
    (l) => /错误|警告|error|warn|exception|fail|traceback|异常定位/i.test(`${l.level} ${l.text}`)
  );
  const tailSource = interesting.length > 0 ? interesting.slice(-25) : textLines.slice(-20);
  const compactTail = tailSource.map((l) => {
    const cap = /Traceback \(most recent call last\):|Exception Group Traceback|<FinallyRaise>/i.test(l.text) ? 1500 : 400;
    return `[${l.time || ''}] [${l.level || ''}] ${l.text.slice(0, cap)}`.trim();
  });

  // Determine final exception summary line (prefer trailing `异常定位:` footer if present, else last traceback line)
  const lastTraceback = tracebackSegments.length > 0 ? tracebackSegments[tracebackSegments.length - 1] : null;
  let finalException = '';
  if (locationFooters.length > 0) {
    finalException = locationFooters[locationFooters.length - 1].slice(0, 500);
  } else {
    const lastSegment = lastTraceback || fallbackErrorMsg || '';
    const summaryLines = String(lastSegment)
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    finalException = summaryLines.length > 0 ? summaryLines[summaryLines.length - 1].slice(0, 500) : '';
  }

  return {
    activityIds: [...activityIds],
    blockLocations: blocks,
    xpaths: [...xpaths],
    tracebackCount: tracebackSegments.length,
    lastTraceback,
    finalException,
    compactTail,
  };
}

export async function searchTenants(tenantName, page = 1, size = 20) {
  const resp = await connectorFetch('/connector/v1/general/admin/tenants', {
    method: 'GET',
    query: { tenantName: String(tenantName || '').trim(), page, size },
  });
  const json = resp.json || {};
  if (!resp.ok || (json.code !== undefined && Number(json.code) !== 200)) {
    throw new Error(`searchTenants failed (${json.code ?? resp.status}): ${json.msg || json.message || 'unknown'}`);
  }
  const list = Array.isArray(json.data) ? json.data : [];
  return {
    total: json.page?.total ?? list.length,
    tenants: list.map((t) => ({
      tenantId: String(t.tenantId),
      tenantName: t.tenantName || '',
      isAdmin: Boolean(t.isAdmin),
      hasSpace: Boolean(t.hasSpace),
      spaces: (t.spaces || []).map((s) => ({
        spaceId: String(s.spaceId),
        spaceName: s.spaceName || '',
        subscriptionType: s.subscriptionType || '',
        expiryTime: s.expiryTime || '',
      })),
    })),
  };
}

export async function getSpaces(tenantId) {
  const tid = String(tenantId);
  const resp = await connectorFetch('/connector/v1/general/admin/spaces', {
    method: 'GET',
    query: { tenantId: tid },
    tenantId: tid,
  });
  const json = resp.json || {};
  if (!resp.ok || (json.code !== undefined && Number(json.code) !== 200)) {
    throw new Error(`getSpaces failed (${json.code ?? resp.status}): ${json.msg || json.message || 'unknown'}`);
  }
  const list = Array.isArray(json.data) ? json.data : [];
  return list.map((s) => ({
    spaceId: String(s.spaceId),
    spaceName: s.spaceName || '',
    subscriptionType: s.subscriptionType || '',
    expiryTime: s.expiryTime || '',
  }));
}

async function fetchTaskJobsPage({ tenantId, spaceId, runDate, status, page = 1, size = 50 }) {
  const body = { page, size, runDate, companyId: String(spaceId) };
  if (status) body.status = status;
  const resp = await connectorFetch('/connector/admin/task-jobs', {
    method: 'POST',
    tenantId,
    spaceId,
    body,
  });
  const json = resp.json || {};
  if (!resp.ok || (json.code !== undefined && Number(json.code) !== 200)) {
    throw new Error(`task-jobs failed (${json.code ?? resp.status}): ${json.msg || json.message || 'unknown'}`);
  }
  return {
    total: json.page?.total ?? (Array.isArray(json.data) ? json.data.length : 0),
    rows: Array.isArray(json.data) ? json.data : [],
  };
}

const SENSITIVE_KEY_RE = /(?:pass(?:word)?|pwd|secret|token|webhook|authcode|apikey|accesskey|privatekey|授权码)/i;
const SENSITIVE_PARAM_NAME_RE = /(?:密码|口令|密钥|授权码|password|passwd|pwd|secret|token|webhook|apikey|accesskey|privatekey)/i;

export function redactConfigValue(value) {
  if (Array.isArray(value)) {
    return value.map((item) => redactConfigValue(item));
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEY_RE.test(k) && v !== null && v !== undefined && v !== '') {
        out[k] = `<REDACTED len=${String(v).length}>`;
      } else {
        out[k] = redactConfigValue(v);
      }
    }
    return out;
  }
  return value;
}

export function redactTaskParams(list) {
  if (!Array.isArray(list)) return [];
  return list.map((item) => {
    if (!item || typeof item !== 'object') return item;
    const name = String(item.name || item.paramName || '');
    if (SENSITIVE_PARAM_NAME_RE.test(name) && item.value !== null && item.value !== undefined && item.value !== '') {
      return { ...item, value: `<REDACTED len=${String(item.value).length}>` };
    }
    return { ...item };
  });
}

async function resolveTenantSpace({ companyName = '', tenantId = '', spaceId = '', spaceName = '' } = {}) {
  let targetTenantId = String(tenantId || '').trim();
  let targetTenantName = String(companyName || '').trim();
  let targetSpaceId = String(spaceId || '').trim();
  let targetSpaceName = String(spaceName || '').trim();

  if (!targetTenantId) {
    if (!targetTenantName) {
      throw new Error('Provide either company_name or tenant_id.');
    }
    const found = await searchTenants(targetTenantName, 1, 20);
    if (found.tenants.length === 0) {
      return { ok: false, reason: 'tenant_not_found', companyName: targetTenantName, candidates: [] };
    }
    const withSpaces = found.tenants.filter((t) => t.spaces.length > 0);
    const pool = withSpaces.length > 0 ? withSpaces : found.tenants;
    const paid = pool.filter((t) => t.spaces.some((s) => s.subscriptionType === 'paid'));

    let picked = null;
    if (targetSpaceName) {
      picked = pool.find((t) => t.spaces.some((s) => s.spaceName.includes(targetSpaceName)));
    }
    if (!picked && paid.length === 1) picked = paid[0];
    if (!picked && pool.length === 1) picked = pool[0];
    if (!picked) {
      return {
        ok: false,
        reason: 'ambiguous_tenant',
        message: 'Multiple matching tenants found. Specify tenant_id and space_id.',
        candidates: pool,
      };
    }
    targetTenantId = picked.tenantId;
    targetTenantName = picked.tenantName;

    if (!targetSpaceId && picked.spaces.length > 0) {
      const matchedSpace = targetSpaceName
        ? picked.spaces.find((s) => s.spaceName.includes(targetSpaceName))
        : picked.spaces.find((s) => s.subscriptionType === 'paid') || picked.spaces[0];
      if (matchedSpace) {
        targetSpaceId = matchedSpace.spaceId;
        targetSpaceName = matchedSpace.spaceName;
      }
    }
  }

  if (!targetSpaceId) {
    const spaces = await getSpaces(targetTenantId);
    if (spaces.length === 0) {
      return { ok: false, reason: 'no_spaces', tenantId: targetTenantId, tenantName: targetTenantName };
    }
    const matched = targetSpaceName
      ? spaces.find((s) => s.spaceName.includes(targetSpaceName))
      : spaces.find((s) => s.subscriptionType === 'paid') || spaces[0];
    if (!matched) {
      return { ok: false, reason: 'ambiguous_space', tenantId: targetTenantId, spaces };
    }
    targetSpaceId = matched.spaceId;
    targetSpaceName = matched.spaceName;
  }

  return {
    ok: true,
    tenantId: targetTenantId,
    tenantName: targetTenantName,
    spaceId: targetSpaceId,
    spaceName: targetSpaceName,
  };
}

export async function findCompanyErrors({
  companyName = '',
  tenantId = '',
  spaceId = '',
  spaceName = '',
  runDate = '',
  status = 'all_errors',
  keyword = '',
  size = 50,
} = {}) {
  const date = runDate || todayInShanghai();
  const resolved = await resolveTenantSpace({ companyName, tenantId, spaceId, spaceName });
  if (!resolved.ok) return resolved;
  const {
    tenantId: targetTenantId,
    tenantName: targetTenantName,
    spaceId: targetSpaceId,
    spaceName: targetSpaceName,
  } = resolved;

  const pageSize = Math.min(Math.max(Number(size) || 50, 1), 100);
  let rows = [];
  let totals = {};

  if (status === 'all_errors') {
    const [abn, shop] = await Promise.all([
      fetchTaskJobsPage({ tenantId: targetTenantId, spaceId: targetSpaceId, runDate: date, status: 'abnormal', size: pageSize }),
      fetchTaskJobsPage({ tenantId: targetTenantId, spaceId: targetSpaceId, runDate: date, status: 'shop_disappear', size: pageSize }),
    ]);
    totals = { abnormal: abn.total, shop_disappear: shop.total };
    rows = [...abn.rows, ...shop.rows];
  } else {
    const res = await fetchTaskJobsPage({ tenantId: targetTenantId, spaceId: targetSpaceId, runDate: date, status, size: pageSize });
    totals = { [status || 'all']: res.total };
    rows = res.rows;
  }

  const kw = String(keyword || '').trim().toLowerCase();
  if (kw) {
    rows = rows.filter((r) => {
      const hay = `${r.id || ''} ${r.platformAppName || ''} ${r.taskName || ''} ${r.shopName || ''} ${r.platformName || ''} ${r.errorMsg || ''} ${r.errorCodeDesc || ''}`.toLowerCase();
      return hay.includes(kw);
    });
  }

  const categoryCounts = { ops: 0, element: 0, code: 0 };
  const failingAppsMap = new Map();

  const jobs = rows.map((r) => {
    const cls = classifyError(r.status, r.errorCodeDesc, r.errorMsg);
    categoryCounts[cls.category] = (categoryCounts[cls.category] || 0) + 1;

    const appName = r.platformAppName || '';
    if (appName) {
      const prev = failingAppsMap.get(appName) || { appName, platformName: r.platformName || '', count: 0, categories: {} };
      prev.count++;
      prev.categories[cls.category] = (prev.categories[cls.category] || 0) + 1;
      failingAppsMap.set(appName, prev);
    }

    return {
      jobId: String(r.id || ''),
      appName,
      taskName: r.taskName || '',
      shopName: r.shopName || '',
      platformName: r.platformName || '',
      status: r.status || '',
      category: cls.category,
      categoryReason: cls.reason,
      errorCodeDesc: r.errorCodeDesc || '',
      errorSummary: String(r.errorMsg || '').slice(0, 320),
      hasScreenshot: Boolean(r.errorScreenshotUrl),
      runTimes: r.runTimes ?? null,
      robotName: r.robotName || '',
      robotLoginAccount: r.robotLoginAccount || '',
      desktopUuid: r.desktopUuid || '',
    };
  });

  return {
    ok: true,
    runDate: date,
    tenantId: targetTenantId,
    tenantName: targetTenantName,
    spaceId: targetSpaceId,
    spaceName: targetSpaceName,
    totals,
    returnedCount: jobs.length,
    categoryCounts,
    failingApps: [...failingAppsMap.values()].sort((a, b) => b.count - a.count),
    jobs,
  };
}

export async function getJobDiagnosis({ tenantId, spaceId, jobId, maxLogPages = 5 } = {}) {
  const tid = String(tenantId || '').trim();
  const sid = String(spaceId || '').trim();
  const jid = String(jobId || '').trim();
  if (!tid || !sid || !jid) {
    throw new Error('tenant_id, space_id, and job_id are all required.');
  }

  const rrResp = await connectorFetch(`/connector/admin/task-jobs/${encodeURIComponent(jid)}/run-records`, {
    method: 'GET',
    tenantId: tid,
    spaceId: sid,
  });
  const rrJson = rrResp.json || {};
  if (!rrResp.ok || (rrJson.code !== undefined && Number(rrJson.code) !== 200)) {
    throw new Error(`run-records failed (${rrJson.code ?? rrResp.status}): ${rrJson.msg || rrJson.message || 'unknown'}`);
  }
  const runRecords = Array.isArray(rrJson.data) ? rrJson.data : [];
  const latest = runRecords[0] || null;

  let logs = [];
  let totalLogCount = 0;
  let logsTruncated = false;

  if (latest?.relaJobUuid) {
    const pages = Math.min(Math.max(Number(maxLogPages) || 5, 1), 10);
    for (let page = 1; page <= pages; page++) {
      const logResp = await connectorFetch('/connector/admin/task-jobs/rpa-logs', {
        method: 'POST',
        tenantId: tid,
        spaceId: sid,
        body: { page, size: 200, taskJobId: jid, relaJobUuid: latest.relaJobUuid },
      });
      const logJson = logResp.json || {};
      if (!logResp.ok || (logJson.code !== undefined && Number(logJson.code) !== 200)) {
        break;
      }
      const chunk = Array.isArray(logJson.data) ? logJson.data : [];
      totalLogCount = logJson.page?.total ?? totalLogCount;
      logs.push(...chunk);
      if (chunk.length < 200 || (totalLogCount > 0 && logs.length >= totalLogCount)) {
        break;
      }
      if (page === pages && totalLogCount > logs.length) {
        logsTruncated = true;
      }
    }
  }

  const diag = parseLogDiagnostics(logs, latest?.errorMsg || '');
  const resolvedActivities =
    diag.activityIds.length > 0
      ? resolveActivityNames({ activityIds: diag.activityIds }).activityMap
      : {};
  const triage = classifyError(latest?.status, '', latest?.errorMsg || diag.finalException);

  return {
    ok: true,
    tenantId: tid,
    spaceId: sid,
    jobId: jid,
    triage,
    latestRun: latest
      ? {
          relaJobUuid: latest.relaJobUuid || '',
          status: latest.status || '',
          startTime: latest.startTime || '',
          endTime: latest.endTime || '',
          errorMsg: String(latest.errorMsg || '').slice(0, 800),
        }
      : null,
    runRecordsCount: runRecords.length,
    totalLogCount: totalLogCount || logs.length,
    fetchedLogCount: logs.length,
    logsTruncated,
    diagnostics: {
      ...diag,
      resolvedActivities,
    },
  };
}

async function safeConnectorData(label, path, { method = 'GET', tenantId, spaceId, query, body }, warnings) {
  try {
    const resp = await connectorFetch(path, { method, tenantId, spaceId, query, body });
    const json = resp.json || {};
    if (!resp.ok || (json.code !== undefined && Number(json.code) !== 200)) {
      warnings.push(`${label} failed (${json.code ?? resp.status}): ${json.msg || json.message || 'unknown'}`);
      return null;
    }
    return json.data ?? null;
  } catch (err) {
    warnings.push(`${label} error: ${String(err?.message || err)}`);
    return null;
  }
}

export async function listRobotConfigs({
  companyName = '',
  tenantId = '',
  spaceId = '',
  spaceName = '',
  keyword = '',
  includeTasks = true,
  includeShops = false,
  includeStorages = false,
  includeAlarm = false,
} = {}) {
  const resolved = await resolveTenantSpace({ companyName, tenantId, spaceId, spaceName });
  if (!resolved.ok) return resolved;
  const { tenantId: tid, tenantName, spaceId: sid, spaceName: sName } = resolved;

  const warnings = [];
  const [robotsRaw, timeSlotsRaw] = await Promise.all([
    safeConnectorData('queryRobot', '/connector/company/robot/queryRobot', {
      method: 'GET', tenantId: tid, spaceId: sid, query: { page: 1, size: 999 },
    }, warnings),
    safeConnectorData('time-slots', '/connector/company/time-slots', {
      method: 'GET', tenantId: tid, spaceId: sid,
    }, warnings),
  ]);

  const result = {
    ok: true,
    tenantId: tid,
    tenantName,
    spaceId: sid,
    spaceName: sName,
    robots: Array.isArray(robotsRaw) ? robotsRaw : [],
    timeSlots: Array.isArray(timeSlotsRaw) ? timeSlotsRaw : [],
  };

  if (includeTasks) {
    const robotTasksRaw = await safeConnectorData('queryRobotTask', '/connector/company/robot/queryRobotTask', {
      method: 'POST', tenantId: tid, spaceId: sid, body: { page: 1, size: 200 },
    }, warnings);
    const kw = String(keyword || '').trim().toLowerCase();
    result.robotTasks = (Array.isArray(robotTasksRaw) ? robotTasksRaw : []).map((r) => {
      const tasks = (Array.isArray(r.robotTasks) ? r.robotTasks : []).filter((t) => {
        if (!kw) return true;
        return [t.id, t.name, t.platformAppName, t.shopName, t.account, t.platformName]
          .some((v) => String(v || '').toLowerCase().includes(kw));
      });
      return {
        robotId: r.robotId != null ? String(r.robotId) : '',
        robotName: r.robotName || '',
        desktopUuid: r.desktopUuid || '',
        robotLoginAccount: r.robotLoginAccount || '',
        robotStatus: r.robotStatus || '',
        taskCount: r.taskCount ?? tasks.length,
        matchedTaskCount: tasks.length,
        overload: Boolean(r.overload),
        actualDuration: r.actualDuration ?? null,
        tasks: tasks.map((t) => ({
          taskId: t.id != null ? String(t.id) : '',
          name: t.name || '',
          platformAppId: t.platformAppId != null ? String(t.platformAppId) : '',
          platformAppName: t.platformAppName || '',
          platformName: t.platformName || '',
          shopName: t.shopName || '',
          account: t.account || '',
          sequence: t.sequence ?? null,
          scheduleType: t.scheduleType || '',
          timeSlotId: t.timeSlotId != null ? String(t.timeSlotId) : '',
          timeSlotName: t.timeSlotName || '',
          timeSlotStartTime: t.timeSlotStartTime || '',
          timeSlotEndTime: t.timeSlotEndTime || '',
          outputDataTime: t.outputDataTime || '',
          runtimeLength: t.runtimeLength ?? null,
          estimatedRunTime: t.estimatedRunTime || '',
          lockedRobot: Boolean(t.lockedRobot),
          taskJobId: t.taskJobId != null ? String(t.taskJobId) : '',
          taskStatus: t.taskStatus || '',
          taskStatusName: t.taskStatusName || '',
        })),
      };
    });
  }

  if (includeShops) {
    const shopsRaw = await safeConnectorData('account/shops', '/connector/company/account/shops', {
      method: 'GET', tenantId: tid, spaceId: sid, query: { shopName: '', platformType: '' },
    }, warnings);
    result.shops = Array.isArray(shopsRaw) ? shopsRaw : [];
  }

  if (includeStorages) {
    const storagesRaw = await safeConnectorData('config/storages', '/connector/company/config/storages', {
      method: 'GET', tenantId: tid, spaceId: sid,
    }, warnings);
    result.storages = redactConfigValue(Array.isArray(storagesRaw) ? storagesRaw : []);
  }

  if (includeAlarm) {
    const alarmRaw = await safeConnectorData('alarmGroup/detail', '/connector/company/config/alarmGroup/detail', {
      method: 'GET', tenantId: tid, spaceId: sid,
    }, warnings);
    result.alarmConfig = alarmRaw ? redactConfigValue(alarmRaw) : null;
  }

  if (warnings.length > 0) result.warnings = warnings;
  return result;
}

export async function getTaskConfig({ tenantId, spaceId, taskId, appId = '' } = {}) {
  const tid = String(tenantId || '').trim();
  const sid = String(spaceId || '').trim();
  const taskIdStr = String(taskId || '').trim();
  if (!tid || !sid || !taskIdStr) {
    throw new Error('tenant_id, space_id, and task_id are all required.');
  }

  const warnings = [];
  const [paramsRaw, extraParamsRaw, storageRaw, retryRaw, robotTasksRaw] = await Promise.all([
    safeConnectorData('displayTaskParam', '/connector/company/task/displayTaskParam', {
      method: 'GET', tenantId: tid, spaceId: sid, query: { taskId: taskIdStr },
    }, warnings),
    safeConnectorData('displayTaskExtraParam', '/connector/company/task/displayTaskExtraParam', {
      method: 'GET', tenantId: tid, spaceId: sid, query: { taskId: taskIdStr },
    }, warnings),
    safeConnectorData('displayTaskStorageConfig', '/connector/company/task/displayTaskStorageConfig', {
      method: 'GET', tenantId: tid, spaceId: sid, query: { taskId: taskIdStr },
    }, warnings),
    safeConnectorData('retry-config', `/connector/company/task/${encodeURIComponent(taskIdStr)}/retry-config`, {
      method: 'GET', tenantId: tid, spaceId: sid,
    }, warnings),
    safeConnectorData('queryRobotTask', '/connector/company/robot/queryRobotTask', {
      method: 'POST', tenantId: tid, spaceId: sid, body: { page: 1, size: 200 },
    }, warnings),
  ]);

  let triggerAndRobot = null;
  for (const r of Array.isArray(robotTasksRaw) ? robotTasksRaw : []) {
    const matched = (Array.isArray(r.robotTasks) ? r.robotTasks : []).find(
      (t) => String(t.id ?? t.taskId ?? '') === taskIdStr
    );
    if (matched) {
      triggerAndRobot = {
        robotId: r.robotId != null ? String(r.robotId) : '',
        robotName: r.robotName || '',
        desktopUuid: r.desktopUuid || '',
        robotLoginAccount: r.robotLoginAccount || '',
        robotStatus: r.robotStatus || '',
        taskCount: r.taskCount ?? null,
        task: {
          taskId: taskIdStr,
          name: matched.name || '',
          platformAppId: matched.platformAppId != null ? String(matched.platformAppId) : '',
          platformAppName: matched.platformAppName || '',
          platformName: matched.platformName || '',
          shopName: matched.shopName || '',
          account: matched.account || '',
          sequence: matched.sequence ?? null,
          scheduleType: matched.scheduleType || '',
          timeSlotId: matched.timeSlotId != null ? String(matched.timeSlotId) : '',
          timeSlotName: matched.timeSlotName || '',
          timeSlotStartTime: matched.timeSlotStartTime || '',
          timeSlotEndTime: matched.timeSlotEndTime || '',
          runTime: matched.runTime || '',
          outputDataTime: matched.outputDataTime || '',
          runtimeLength: matched.runtimeLength ?? null,
          estimatedRunTime: matched.estimatedRunTime || '',
          lockedRobot: Boolean(matched.lockedRobot),
          taskJobId: matched.taskJobId != null ? String(matched.taskJobId) : '',
          taskStatus: matched.taskStatus || '',
          taskStatusName: matched.taskStatusName || '',
        },
      };
      break;
    }
  }

  const effectiveAppId = String(appId || triggerAndRobot?.task?.platformAppId || '').trim();
  let defaultInputParams = [];
  if (effectiveAppId) {
    const inputRaw = await safeConnectorData('queryInputParams', '/connector/platform/app/queryInputParams', {
      method: 'GET', tenantId: tid, spaceId: sid, query: { id: effectiveAppId },
    }, warnings);
    defaultInputParams = redactTaskParams(inputRaw);
  }

  const out = {
    ok: true,
    tenantId: tid,
    spaceId: sid,
    taskId: taskIdStr,
    params: redactTaskParams(paramsRaw),
    extraParams: redactTaskParams(extraParamsRaw),
    defaultInputParams,
    storageConfig: storageRaw ? redactConfigValue(storageRaw) : null,
    retryConfig: retryRaw ? redactConfigValue(retryRaw) : null,
    triggerAndRobot,
  };
  if (warnings.length > 0) out.warnings = warnings;
  return out;
}

const MAX_RETRY_BATCH = 50;

export function normalizeRetryJobIds(jobIds = [], maxBatch = MAX_RETRY_BATCH) {
  if (!Array.isArray(jobIds)) {
    throw new Error('job_ids must be an array of numeric taskJobId strings.');
  }
  const seen = new Set();
  const clean = [];
  for (const raw of jobIds) {
    const id = String(raw ?? '').trim();
    if (!id) continue;
    if (!/^\d+$/.test(id)) {
      throw new Error(`Invalid taskJobId: "${id}". Expected numeric string.`);
    }
    if (!seen.has(id)) {
      seen.add(id);
      clean.push(id);
    }
  }
  if (clean.length === 0) {
    throw new Error('Provide at least one valid taskJobId in job_ids.');
  }
  if (clean.length > maxBatch) {
    throw new Error(`Too many job_ids (${clean.length}); maximum allowed per call is ${maxBatch}.`);
  }
  return clean;
}

export async function retryTaskJobs({ tenantId, spaceId, jobIds = [], maxBatch = MAX_RETRY_BATCH } = {}) {
  const tid = String(tenantId || '').trim();
  const sid = String(spaceId || '').trim();
  if (!tid || !sid) {
    throw new Error('tenant_id and space_id are required.');
  }
  const cleanIds = normalizeRetryJobIds(jobIds, maxBatch);
  const resp = await connectorFetch('/connector/admin/task-jobs/retry', {
    method: 'PATCH',
    tenantId: tid,
    spaceId: sid,
    body: cleanIds,
  });
  const json = resp.json || {};
  if (!resp.ok || (json.code !== undefined && Number(json.code) !== 200) || json.success === false) {
    throw new Error(`task-jobs/retry failed (${json.code ?? resp.status}): ${json.msg || json.message || 'unknown'}`);
  }
  return {
    ok: true,
    tenantId: tid,
    spaceId: sid,
    retriedCount: cleanIds.length,
    jobIds: cleanIds,
    apiCode: json.code ?? resp.status,
  };
}
