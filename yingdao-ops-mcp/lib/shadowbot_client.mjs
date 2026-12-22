import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __shadowbotClientDir = path.dirname(fileURLToPath(import.meta.url));
const _repoUiScript = path.resolve(
  __shadowbotClientDir,
  '..',
  '..',
  'skills',
  'yingdao-connector-debug',
  'scripts',
  'shadowbot_ui.ps1'
);
const _homeUiScript = path.join(
  os.homedir(),
  '.gemini',
  'config',
  'skills',
  'yingdao-connector-debug',
  'scripts',
  'shadowbot_ui.ps1'
);
export const SHADOWBOT_UI_SCRIPT =
  process.env.SHADOWBOT_UI_SCRIPT ||
  (fs.existsSync(_repoUiScript) ? _repoUiScript : _homeUiScript);

export function getShadowBotUsersDir() {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(localAppData, 'ShadowBot', 'users');
}

export function runShadowBotUi({
  action = 'inspect',
  section = '',
  query = '',
  tabIndex = -1,
  waitMs = 1500,
  autoCloseStudio = false,
} = {}) {
  const allowed = new Set(['inspect', 'search-open', 'click-tab', 'switch-section', 'close-studio']);
  if (!allowed.has(action)) {
    throw new Error(`Unsupported action: ${action}. Allowed: inspect, search-open, click-tab, switch-section, close-studio`);
  }
  const allowedSections = new Set(['', 'app', 'acquired', 'activity']);
  if (!allowedSections.has(section)) {
    throw new Error(`Unsupported section: ${section}. Allowed: app, acquired, activity`);
  }
  if (!fs.existsSync(SHADOWBOT_UI_SCRIPT)) {
    throw new Error(`UIAutomation script not found: ${SHADOWBOT_UI_SCRIPT}`);
  }

  const args = [
    '-NoProfile',
    '-STA',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    SHADOWBOT_UI_SCRIPT,
    '-Action',
    action,
  ];
  if (autoCloseStudio && action !== 'close-studio' && action !== 'inspect') {
    args.push('-AutoCloseStudio');
  }
  if (section) {
    args.push('-Section', section);
  }
  if (action === 'switch-section' && !section) {
    throw new Error('section is required when action is "switch-section".');
  }
  if (action === 'search-open') {
    if (!query || !String(query).trim()) {
      throw new Error('query is required when action is "search-open".');
    }
    args.push('-Query', String(query).trim());
    args.push('-WaitMs', String(Number.isFinite(Number(waitMs)) ? Number(waitMs) : 1500));
  }
  if ((action === 'click-tab' || action === 'search-open') && Number(tabIndex) >= 0) {
    args.push('-TabIndex', String(Number(tabIndex)));
  }

  try {
    const stdout = execFileSync('powershell.exe', args, {
      encoding: 'utf8',
      timeout: 30000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return JSON.parse(stdout.trim());
  } catch (err) {
    const out = String(err.stdout || '').trim();
    if (out) {
      try {
        return JSON.parse(out);
      } catch {
        // fall through
      }
    }
    const detail = String(err.stderr || err.message || err).trim();
    throw new Error(`shadowbot_ui.ps1 failed: ${detail.slice(0, 500)}`);
  }
}

function safeReadJson(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function collectActivityEntries(pkg) {
  const found = [];
  const pushItem = (id, title, version) => {
    if (!id) return;
    found.push({
      activityId: String(id),
      name: title ? String(title) : '',
      version: version ? String(version) : '',
    });
  };

  if (pkg?.id && String(pkg.id).startsWith('activity_')) {
    pushItem(pkg.id, pkg.name || pkg.title || '', pkg.version || '');
  }
  const deps = pkg?.dependencies || pkg?.packages || pkg?.extensions;
  if (Array.isArray(deps)) {
    for (const d of deps) {
      if (d && typeof d === 'object') {
        const id = d.package || d.id || d.name || d.packageId;
        if (id && String(id).includes('activity_')) {
          pushItem(id, d.title || d.displayName || d.packageName || d.name || '', d.version || '');
        }
      }
    }
  } else if (deps && typeof deps === 'object') {
    for (const [k, v] of Object.entries(deps)) {
      if (k.includes('activity_')) {
        if (v && typeof v === 'object') {
          pushItem(k, v.title || v.displayName || v.name || '', v.version || '');
        } else {
          pushItem(k, '', typeof v === 'string' ? v : '');
        }
      }
    }
  }
  return found;
}

/**
 * Read-only scan of local ShadowBot package.json files to resolve `activity_<hash>`
 * or inspect dependencies of a connector app. Never writes to disk.
 */
export function resolveActivityNames({ activityIds = [], appNameQuery = '' } = {}) {
  const usersDir = getShadowBotUsersDir();
  if (!fs.existsSync(usersDir)) {
    return { ok: true, usersDir, scannedPackages: 0, activityMap: {}, matchedApps: [] };
  }

  const normalizedTargets = new Set(
    (activityIds || [])
      .map((x) => String(x || '').trim())
      .filter(Boolean)
      .map((x) => (x.startsWith('activity_') ? x : x))
  );
  const queryLower = String(appNameQuery || '').trim().toLowerCase();

  let userEntries = [];
  try {
    userEntries = fs
      .readdirSync(usersDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^\d+$/.test(d.name));
  } catch {
    userEntries = [];
  }

  let scannedPackages = 0;
  const activityMap = {};
  const matchedApps = [];

  for (const userEntry of userEntries) {
    const appsDir = path.join(usersDir, userEntry.name, 'apps');
    if (!fs.existsSync(appsDir)) continue;
    let appDirs = [];
    try {
      appDirs = fs.readdirSync(appsDir, { withFileTypes: true }).filter((d) => d.isDirectory());
    } catch {
      continue;
    }

    for (const appDir of appDirs) {
      const appRoot = path.join(appsDir, appDir.name);
      const robotPkgPath = path.join(appRoot, 'xbot_robot', 'package.json');
      const fallbackPkgPath = path.join(appRoot, 'package.json');
      const mainPkgPath = fs.existsSync(robotPkgPath) ? robotPkgPath : fallbackPkgPath;

      let appName = '';
      let robotType = '';
      let appVersion = '';
      let entries = [];

      if (fs.existsSync(mainPkgPath)) {
        const pkg = safeReadJson(mainPkgPath);
        if (pkg) {
          scannedPackages++;
          appName = String(pkg.name || pkg.title || '');
          robotType = String(pkg.robot_type || pkg.type || '');
          appVersion = String(pkg.version || '');
          entries = collectActivityEntries(pkg);
          for (const e of entries) {
            if (!activityMap[e.activityId] || (!activityMap[e.activityId].name && e.name)) {
              activityMap[e.activityId] = {
                name: e.name,
                version: e.version,
                sourceAppName: appName,
                sourceAppUuid: appDir.name,
              };
            }
          }
        }
      }

      // Also scan xbot_extensions/*/package.json (exact display names for activity_*)
      const extDir = path.join(appRoot, 'xbot_extensions');
      const extDeps = [];
      if (fs.existsSync(extDir)) {
        let extEntries = [];
        try {
          extEntries = fs.readdirSync(extDir, { withFileTypes: true }).filter((d) => d.isDirectory());
        } catch {
          extEntries = [];
        }
        for (const ext of extEntries) {
          const extPkgPath = path.join(extDir, ext.name, 'package.json');
          if (!fs.existsSync(extPkgPath)) continue;
          const extPkg = safeReadJson(extPkgPath);
          if (!extPkg) continue;
          scannedPackages++;
          const extId = String(extPkg.uuid || ext.name);
          const extName = String(extPkg.name || extPkg.title || '');
          const extVer = String(extPkg.version || '');
          extDeps.push({ activityId: ext.name, name: extName, version: extVer });
          if (!activityMap[ext.name] || (!activityMap[ext.name].name && extName)) {
            activityMap[ext.name] = {
              name: extName,
              version: extVer,
              sourceAppName: appName || extId,
              sourceAppUuid: appDir.name,
            };
          }
        }
      }

      if (queryLower && appName.toLowerCase().includes(queryLower)) {
        matchedApps.push({
          userUuid: userEntry.name,
          appUuid: appDir.name,
          appName,
          robotType,
          version: appVersion,
          activityDeps: extDeps.length > 0 ? extDeps : entries,
        });
      }
    }
  }

  const filteredMap =
    normalizedTargets.size > 0
      ? Object.fromEntries([...normalizedTargets].map((id) => [id, activityMap[id] || null]))
      : activityMap;

  return {
    ok: true,
    usersDir,
    scannedPackages,
    activityMap: filteredMap,
    matchedApps: queryLower ? matchedApps : [],
  };
}
