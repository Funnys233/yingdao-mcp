import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(__dirname, '..');
export const ENV_PATH = path.join(PROJECT_ROOT, '.env');

const CONNECTOR_AES_KEY = 'SiubPKdSafnEfGJL';
const CONSOLE_BASIC_AUTH = 'Basic Y29uc29sZTpzVVdpeTZzTmlYZDBlNUxo';
const CONSOLE_RSA_PUBLIC_KEY_B64 =
  'MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDGx1Bd+8CbNJe9UGlXbq1pCzFJUoaO5CLQw0VWp8Obuic+M+sM3W2TV+6dguMHUMe+wyn7lTWIyiQnSgMD1sEA231m9CtFJOBTFqPjAJxGICO07bCJoKPlDwW5Dl79t4YiwyKI//oqP5eoeYGiuoN2ihjonW4smRLkM3+7VlrEyQIDAQAB';
const CONSOLE_RSA_PUBLIC_KEY_PEM = [
  '-----BEGIN PUBLIC KEY-----',
  ...CONSOLE_RSA_PUBLIC_KEY_B64.match(/.{1,64}/g),
  '-----END PUBLIC KEY-----',
].join('\n');

const REQUEST_TIMEOUT_MS = 25000;

const state = {
  connectorToken: null,
  connectorUser: null,
  connectorAccountUsed: null,
  consoleToken: null,
  consoleUser: null,
  consoleAccountUsed: null,
};

function parseDotEnv(raw) {
  const result = {};
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    }
    if (key) result[key] = val;
  }
  return result;
}

export function loadConfig() {
  let fileEnv = {};
  try {
    if (fs.existsSync(ENV_PATH)) {
      fileEnv = parseDotEnv(fs.readFileSync(ENV_PATH, 'utf8'));
    }
  } catch {
    fileEnv = {};
  }
  const get = (k, fallback = '') => {
    const procVal = process.env[k];
    if (procVal !== undefined && procVal !== '') return procVal;
    const fileVal = fileEnv[k];
    if (fileVal !== undefined && fileVal !== '') return fileVal;
    return fallback;
  };
  return {
    connectorAccount: get('CONNECTOR_ACCOUNT').trim(),
    connectorPassword: get('CONNECTOR_PASSWORD'),
    connectorLoginType: get('CONNECTOR_LOGIN_TYPE', 'auto').trim().toLowerCase() || 'auto',
    connectorApiUrl: get('CONNECTOR_API_URL', 'https://api.yingdao.com').replace(/\/+$/, ''),
    consoleAccount: get('CONSOLE_ACCOUNT').trim(),
    consolePassword: get('CONSOLE_PASSWORD'),
    consoleApiUrl: get('CONSOLE_API_URL', 'https://api.yingdao.com').replace(/\/+$/, ''),
    envFileExists: fs.existsSync(ENV_PATH),
    envFilePath: ENV_PATH,
  };
}

export function encryptConnectorPassword(plain) {
  const key = Buffer.from(CONNECTOR_AES_KEY, 'utf8');
  const cipher = crypto.createCipheriv('aes-128-ecb', key, null);
  cipher.setAutoPadding(true);
  return Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]).toString('base64');
}

export function encryptConsolePassword(plain) {
  const encrypted = crypto.publicEncrypt(
    {
      key: CONSOLE_RSA_PUBLIC_KEY_PEM,
      padding: crypto.constants.RSA_PKCS1_PADDING,
    },
    Buffer.from(String(plain), 'utf8')
  );
  return encrypted.toString('base64');
}

export function maskAccount(account) {
  if (!account) return '';
  const s = String(account);
  if (s.includes('@')) {
    const [local, domain] = s.split('@');
    const maskedLocal = local.length <= 3 ? `${local[0] || ''}***` : `${local.slice(0, 3)}***${local.slice(-1)}`;
    return `${maskedLocal}@${domain}`;
  }
  if (/^\d{7,}$/.test(s)) {
    return `${s.slice(0, 3)}****${s.slice(-4)}`;
  }
  if (s.length <= 3) return `${s[0] || ''}***`;
  return `${s.slice(0, 2)}***${s.slice(-1)}`;
}

async function fetchJson(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs || REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: options.method || 'GET',
      headers: options.headers || {},
      body: options.body,
      signal: controller.signal,
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { rawText: text.slice(0, 300) };
    }
    return { ok: res.ok, status: res.status, json, rawText: text };
  } finally {
    clearTimeout(timer);
  }
}

function isAuthErrorResponse(resp) {
  if (!resp) return false;
  if (resp.status === 401) return true;
  const code = resp.json?.code;
  if (code === 401 || String(code) === '401') return true;
  const msg = String(resp.json?.msg || resp.json?.message || '');
  if (/token.*(?:invalid|expired|失效|过期)|unauthorized/i.test(msg)) return true;
  return false;
}

function sanitizeJsonError(json, status) {
  const code = json?.code ?? status;
  const msg = String(json?.msg || json?.message || json?.error_description || json?.error || `HTTP ${status}`);
  return { code, msg: msg.slice(0, 300) };
}

export async function loginConnector(force = false) {
  const cfg = loadConfig();
  if (!cfg.connectorAccount || !cfg.connectorPassword) {
    throw new Error(
      `Connector credentials are not configured. Fill CONNECTOR_ACCOUNT and CONNECTOR_PASSWORD in ${cfg.envFilePath}`
    );
  }
  if (!force && state.connectorToken && state.connectorAccountUsed === cfg.connectorAccount) {
    return { token: state.connectorToken, user: state.connectorUser };
  }

  let mode = cfg.connectorLoginType;
  if (mode !== 'account' && mode !== 'rpa') {
    mode = cfg.connectorAccount.includes('@') ? 'rpa' : 'account';
  }

  const encryptedPassword = encryptConnectorPassword(cfg.connectorPassword);
  const pathUrl = mode === 'rpa' ? '/connector/login/rpa/password' : '/connector/login/password';
  const payload =
    mode === 'rpa'
      ? { account: cfg.connectorAccount, password: encryptedPassword }
      : { identity: cfg.connectorAccount, password: encryptedPassword };

  const resp = await fetchJson(`${cfg.connectorApiUrl}${pathUrl}`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  const token = resp.json?.data?.token || resp.json?.token || '';
  if (!resp.ok || !token) {
    const err = sanitizeJsonError(resp.json, resp.status);
    if (/captcha|验证码|滑块|robot/i.test(err.msg)) {
      throw new Error(`Connector login requires interactive verification (${err.code}: ${err.msg}). Fall back to browser tab.`);
    }
    throw new Error(`Connector login failed (${mode}, ${err.code}): ${err.msg}`);
  }

  state.connectorToken = String(token);
  state.connectorAccountUsed = cfg.connectorAccount;

  // Fetch safe non-secret user profile
  const meResp = await fetchJson(`${cfg.connectorApiUrl}/connector/v1/user/me`, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      'X-auth-code': state.connectorToken,
      'X-Connector-Token': state.connectorToken,
    },
  });
  const me = meResp.json?.data || {};
  state.connectorUser = {
    id: me.id != null ? String(me.id) : '',
    nickname: me.nickname || '',
    isPlatformAdmin: Boolean(me.isPlatformAdmin),
    isStaff: Boolean(me.isStaff),
    loginMode: mode,
  };
  return { token: state.connectorToken, user: state.connectorUser };
}

export async function connectorFetch(apiPath, { method = 'GET', query, body, tenantId, spaceId } = {}) {
  const cfg = loadConfig();
  const buildUrl = () => {
    const url = new URL(`${cfg.connectorApiUrl}${apiPath}`);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== null && v !== '') {
          url.searchParams.set(k, String(v));
        }
      }
    }
    return url.toString();
  };

  for (let attempt = 0; attempt < 2; attempt++) {
    const { token } = await loginConnector(attempt === 1);
    const headers = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'X-auth-code': token,
      'X-Connector-Token': token,
    };
    if (tenantId !== undefined && tenantId !== null && tenantId !== '') {
      headers['X-Tenant-Id'] = String(tenantId);
    }
    if (spaceId !== undefined && spaceId !== null && spaceId !== '') {
      headers['X-Space-Id'] = String(spaceId);
    }

    const resp = await fetchJson(buildUrl(), {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    if (attempt === 0 && isAuthErrorResponse(resp)) {
      state.connectorToken = null;
      continue;
    }
    return resp;
  }
  throw new Error('Connector API request failed after re-authentication.');
}

function extractStringUuidFromRaw(rawText, parsedUser) {
  // Prefer raw JSON regex so 18-digit snowflake IDs are never rounded by JS float64
  if (typeof rawText === 'string') {
    const m1 = rawText.match(/"uuid"\s*:\s*"([^"]+)"/);
    if (m1 && m1[1]) return m1[1];
    const m2 = rawText.match(/"userId"\s*:\s*"(\d+)"/);
    if (m2 && m2[1]) return m2[1];
    const m3 = rawText.match(/"userId"\s*:\s*(\d{10,})/);
    if (m3 && m3[1]) return m3[1];
  }
  if (parsedUser?.uuid) return String(parsedUser.uuid);
  if (parsedUser?.userUuid) return String(parsedUser.userUuid);
  return '';
}

export async function loginConsole(force = false) {
  const cfg = loadConfig();
  if (!cfg.consoleAccount || !cfg.consolePassword) {
    throw new Error(
      `Console credentials are not configured. Fill CONSOLE_ACCOUNT and CONSOLE_PASSWORD in ${cfg.envFilePath}`
    );
  }
  if (!force && state.consoleToken && state.consoleAccountUsed === cfg.consoleAccount) {
    return { token: state.consoleToken, user: state.consoleUser };
  }

  const encryptedPassword = encryptConsolePassword(cfg.consolePassword);
  const url = new URL(`${cfg.consoleApiUrl}/oauth/token/v2`);
  url.searchParams.set('username', cfg.consoleAccount);
  url.searchParams.set('password', encryptedPassword);
  url.searchParams.set('crypt', 'fire');
  url.searchParams.set('grant_type', 'password');
  url.searchParams.set('scope', 'all');

  const resp = await fetchJson(url.toString(), {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      Authorization: CONSOLE_BASIC_AUTH,
    },
  });

  const codeStr = String(resp.json?.code ?? resp.status);
  if (resp.status === 403 || codeStr === '403') {
    const msg = String(resp.json?.msg || resp.json?.message || 'Interactive verification required');
    const hasRedirect = Boolean(resp.json?.data?.redirectUrl);
    throw new Error(
      `Console login requires interactive verification (403${hasRedirect ? ', redirectUrl provided' : ''}): ${msg.slice(0, 200)}. Please sign in via browser tab instead.`
    );
  }

  const token =
    resp.json?.data?.access_token ||
    resp.json?.data?.token ||
    resp.json?.access_token ||
    resp.json?.token ||
    '';

  if (!resp.ok || !token) {
    const err = sanitizeJsonError(resp.json, resp.status);
    if (/captcha|验证码|滑块|mfa|二步|二次验证/i.test(err.msg)) {
      throw new Error(`Console login requires interactive/MFA verification (${err.code}: ${err.msg}). Fall back to browser tab.`);
    }
    throw new Error(`Console login failed (${err.code}): ${err.msg}`);
  }

  state.consoleToken = String(token);
  state.consoleAccountUsed = cfg.consoleAccount;

  const infoResp = await fetchJson(`${cfg.consoleApiUrl}/api/v1/user/info/rich`, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${state.consoleToken}`,
    },
  });
  const infoData = infoResp.json?.data || {};
  const uuid = extractStringUuidFromRaw(infoResp.rawText, infoData);
  state.consoleUser = {
    uuid,
    name: infoData.name || cfg.consoleAccount,
    enterpriseUserName: infoData.enterpriseUserName || '',
    enterpriseName: infoData.enterprise?.name || infoData.enterpriseName || '',
  };
  return { token: state.consoleToken, user: state.consoleUser };
}

export async function consoleFetch(apiPath, { method = 'GET', query, body } = {}) {
  const cfg = loadConfig();
  const buildUrl = () => {
    const url = new URL(`${cfg.consoleApiUrl}${apiPath}`);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== null && v !== '') {
          url.searchParams.set(k, String(v));
        }
      }
    }
    return url.toString();
  };

  for (let attempt = 0; attempt < 2; attempt++) {
    const { token } = await loginConsole(attempt === 1);
    const headers = {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
    };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const resp = await fetchJson(buildUrl(), {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    if (attempt === 0 && isAuthErrorResponse(resp)) {
      state.consoleToken = null;
      continue;
    }
    return resp;
  }
  throw new Error('Console API request failed after re-authentication.');
}

export async function getAuthStatus({ testLogin = true } = {}) {
  const cfg = loadConfig();
  const result = {
    envFileExists: cfg.envFileExists,
    envFilePath: cfg.envFilePath,
    connector: {
      configured: Boolean(cfg.connectorAccount && cfg.connectorPassword),
      accountMasked: maskAccount(cfg.connectorAccount),
      loginType: cfg.connectorLoginType,
      apiUrl: cfg.connectorApiUrl,
      loginOk: null,
      user: null,
      error: null,
    },
    console: {
      configured: Boolean(cfg.consoleAccount && cfg.consolePassword),
      accountMasked: maskAccount(cfg.consoleAccount),
      apiUrl: cfg.consoleApiUrl,
      loginOk: null,
      user: null,
      error: null,
    },
  };

  if (testLogin && result.connector.configured) {
    try {
      const { user } = await loginConnector(false);
      result.connector.loginOk = true;
      result.connector.user = user;
    } catch (e) {
      result.connector.loginOk = false;
      result.connector.error = String(e.message || e);
    }
  }

  if (testLogin && result.console.configured) {
    try {
      const { user } = await loginConsole(false);
      result.console.loginOk = true;
      result.console.user = {
        uuid: user.uuid,
        name: maskAccount(user.name),
        enterpriseUserName: user.enterpriseUserName,
        enterpriseName: user.enterpriseName,
      };
    } catch (e) {
      result.console.loginOk = false;
      result.console.error = String(e.message || e);
    }
  }

  return result;
}
