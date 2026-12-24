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
