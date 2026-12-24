import { consoleFetch, loginConsole } from './auth.mjs';

export async function searchApps({ appName, appType = '', includeCopies = false, page = 1, size = 20 } = {}) {
  const kw = String(appName || '').trim();
  const body = { page, size, appName: kw };
  if (appType) body.appType = appType;
  const resp = await consoleFetch('/api/console/app/list', {
    method: 'POST',
    body,
  });
  const json = resp.json || {};
  if (!resp.ok || (json.code !== undefined && Number(json.code) !== 200)) {
    throw new Error(`console app/list failed (${json.code ?? resp.status}): ${json.msg || json.message || 'unknown'}`);
  }
  const raw = Array.isArray(json.data) ? json.data : [];
  const wantCopy = includeCopies || kw.includes('副本');

  let items = raw.map((x) => ({
    appId: String(x.appId || ''),
    appName: String(x.appName || ''),
    appType: String(x.appType || ''),
    appTypeName: String(x.appTypeName || ''),
    ownerId: x.ownerId != null ? String(x.ownerId) : '',
    ownerName: String(x.ownerName || ''),
    version: String(x.version || ''),
    updateTime: String(x.updateTime || ''),
  }));

  if (appType) {
    items = items.filter((x) => x.appType === appType);
  }
  if (!wantCopy) {
    items = items.filter((x) => !x.appName.includes('--副本'));
  }

  return { total: json.page?.total ?? raw.length, items };
}

export async function listDevelopers(appId) {
  const resp = await consoleFetch('/api/console/user/relation/listDeveloperByOwner', {
    method: 'GET',
    query: { appId: String(appId) },
  });
  const json = resp.json || {};
  if (!resp.ok || (json.code !== undefined && Number(json.code) !== 200)) {
    throw new Error(`listDeveloperByOwner failed (${json.code ?? resp.status}): ${json.msg || json.message || 'unknown'}`);
  }
  const raw = Array.isArray(json.data) ? json.data : [];
  return raw.map((d) => ({
    userId: d.userId != null ? String(d.userId) : '',
    userName: String(d.userName || ''),
    enterpriseUserName: String(d.enterpriseUserName || ''),
    authority: String(d.authority || ''),
  }));
}

export async function ensureCollaborator({ appName = '', appType = '', appId = '', includeCopies = false } = {}) {
  const { user } = await loginConsole(false);
  if (!user?.uuid) {
    throw new Error('Could not resolve current console user string uuid.');
  }
  const targetUid = String(user.uuid);

  let targetAppId = String(appId || '').trim();
  let targetAppName = String(appName || '').trim();
  let matchedApp = null;

  if (!targetAppId) {
    if (!targetAppName) {
      throw new Error('Provide either app_name or app_id.');
    }
    const found = await searchApps({ appName: targetAppName, appType, includeCopies, page: 1, size: 30 });
    const exact = found.items.filter((x) => x.appName === targetAppName);
    if (exact.length === 1) {
      matchedApp = exact[0];
    } else if (exact.length > 1) {
      return {
        ok: false,
        reason: 'multiple_exact_matches',
        candidates: exact,
      };
    } else if (found.items.length === 1) {
      matchedApp = found.items[0];
    } else {
      return {
        ok: false,
        reason: found.items.length === 0 ? 'app_not_found' : 'ambiguous_app',
        query: targetAppName,
        appType: appType || 'any',
        candidates: found.items.slice(0, 10),
      };
    }
    targetAppId = matchedApp.appId;
    targetAppName = matchedApp.appName;
  }

  const devsBefore = await listDevelopers(targetAppId);
  const alreadyOwner = matchedApp && matchedApp.ownerId && matchedApp.ownerId === targetUid;
  const alreadyDev = devsBefore.some((d) => d.userId === targetUid);

  if (alreadyOwner || alreadyDev) {
    return {
      ok: true,
      action: 'already_authorized',
      reason: alreadyOwner ? 'is_owner' : 'is_collaborator',
      appId: targetAppId,
      appName: targetAppName,
      appType: matchedApp?.appType || appType || '',
      userUuid: targetUid,
    };
  }

  const addResp = await consoleFetch('/api/console/user/relation/addDeveloperRelation', {
    method: 'POST',
    body: { appId: targetAppId, userId: targetUid },
  });
  const addJson = addResp.json || {};
  if (!addResp.ok || (addJson.code !== undefined && Number(addJson.code) !== 200) || addJson.success === false) {
    throw new Error(`addDeveloperRelation failed (${addJson.code ?? addResp.status}): ${addJson.msg || addJson.message || 'unknown'}`);
  }

  const devsAfter = await listDevelopers(targetAppId).catch(() => []);
  const verified = devsAfter.some((d) => d.userId === targetUid);

  return {
    ok: true,
    action: 'added',
    verified,
    appId: targetAppId,
    appName: targetAppName,
    appType: matchedApp?.appType || appType || '',
    userUuid: targetUid,
  };
}
