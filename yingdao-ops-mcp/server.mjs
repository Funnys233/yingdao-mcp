import { getAuthStatus } from './lib/auth.mjs';
import { findCompanyErrors, getJobDiagnosis, getTaskConfig, listRobotConfigs, retryTaskJobs, searchTenants } from './lib/connector.mjs';
import { ensureCollaborator } from './lib/console.mjs';
import { resolveActivityNames, runShadowBotUi } from './lib/shadowbot_client.mjs';

const SERVER_INFO = { name: 'yingdao-ops-mcp', version: '1.0.0' };
const PROTOCOL_VERSION = '2025-03-26';

const TOOLS = [
  {
    name: 'ops_health_check',
    description:
      'Check .env configuration and optionally verify direct API login for Yingdao Connector and Yingdao Console. Never returns raw passwords or tokens.',
    inputSchema: {
      type: 'object',
      properties: {
        test_login: {
          type: 'boolean',
          description: 'Whether to perform live login checks if credentials are configured (default true).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'connector_search_tenants',
    description:
      'Search Yingdao Connector companies (tenants) and their spaces by company name via the official admin API (not limited by the monitor Feishu ledger).',
    inputSchema: {
      type: 'object',
      properties: {
        tenant_name: { type: 'string', description: 'Company name keyword.' },
        page: { type: 'integer', description: 'Page number (default 1).' },
        size: { type: 'integer', description: 'Page size (default 20).' },
      },
      required: ['tenant_name'],
      additionalProperties: false,
    },
  },
  {
    name: 'connector_find_errors',
    description:
      'One-shot lookup of abnormal connector jobs for a company (by company_name or tenant_id/space_id) with automatic error triage (ops / element / code) and failing app summary.',
    inputSchema: {
      type: 'object',
      properties: {
        company_name: { type: 'string', description: 'Company name keyword (optional if tenant_id is provided).' },
        tenant_id: { type: 'string', description: 'Explicit tenantId.' },
        space_id: { type: 'string', description: 'Explicit spaceId.' },
        space_name: { type: 'string', description: 'Optional space name filter when resolving tenant/space.' },
        run_date: { type: 'string', description: 'Run date YYYY-MM-DD (defaults to today in Asia/Shanghai).' },
        status: {
          type: 'string',
          description: 'Job status filter: all_errors (default: abnormal + shop_disappear), abnormal, shop_disappear, no_data, running, pending, complete, cancel.',
        },
        keyword: { type: 'string', description: 'Optional keyword filter over jobId, appName, taskName, shopName, errorMsg.' },
        size: { type: 'integer', description: 'Max jobs fetched per status (default 50, max 100).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'connector_job_diagnosis',
    description:
      'One-shot job diagnosis: fetch run-records and paginated RPA logs, extract chained Traceback / _block / line / XPath / activity_<id>, and resolve local instruction pack names.',
    inputSchema: {
      type: 'object',
      properties: {
        tenant_id: { type: 'string', description: 'Tenant ID of the company.' },
        space_id: { type: 'string', description: 'Space ID.' },
        job_id: { type: 'string', description: 'Task job ID.' },
        max_log_pages: { type: 'integer', description: 'Maximum log pages (200 rows/page, default 5, max 10).' },
      },
      required: ['tenant_id', 'space_id', 'job_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'connector_list_robot_configs',
    description:
      'Read-only overview of a company/space connector /task configuration page: robots, time slots, robot-bound task schedules, and optional shops/storages/alarm configs. Passwords, secrets, tokens, and webhooks are always redacted.',
    inputSchema: {
      type: 'object',
      properties: {
        company_name: { type: 'string', description: 'Company name keyword (optional if tenant_id is provided).' },
        tenant_id: { type: 'string', description: 'Explicit tenantId.' },
        space_id: { type: 'string', description: 'Explicit spaceId.' },
        space_name: { type: 'string', description: 'Optional space name filter.' },
        keyword: { type: 'string', description: 'Optional filter over taskId, name, appName, shopName, account.' },
        include_tasks: { type: 'boolean', description: 'Include robot-bound tasks and schedule fields (default true).' },
        include_shops: { type: 'boolean', description: 'Include enterprise shops list (default false).' },
        include_storages: { type: 'boolean', description: 'Include enterprise storage targets with secrets redacted (default false).' },
        include_alarm: { type: 'boolean', description: 'Include enterprise alarm config with webhooks/secrets redacted (default false).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'connector_get_task_config',
    description:
      'Read-only full inspection of one connector task drawer (all config tabs): task custom params, extra params, app default input params, storage config, retry config, and robot/trigger schedule binding. All passwords, secrets, tokens, and webhooks are strictly redacted.',
    inputSchema: {
      type: 'object',
      properties: {
        tenant_id: { type: 'string', description: 'Tenant ID of the company.' },
        space_id: { type: 'string', description: 'Space ID.' },
        task_id: { type: 'string', description: 'Task ID.' },
        app_id: { type: 'string', description: 'Optional platformAppId (auto-inferred from robot binding if omitted).' },
      },
      required: ['tenant_id', 'space_id', 'task_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'connector_retry_jobs',
    description:
      'Write action: trigger retry for specific connector taskJobIds via PATCH /connector/admin/task-jobs/retry (deduplicated numeric IDs, max 50 per call). Only invoke after the user asks or confirms retrying those specific jobs.',
    inputSchema: {
      type: 'object',
      properties: {
        tenant_id: { type: 'string', description: 'Tenant ID of the company.' },
        space_id: { type: 'string', description: 'Space ID.' },
        job_ids: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: 50,
          description: 'List of numeric taskJobId strings to retry.',
        },
      },
      required: ['tenant_id', 'space_id', 'job_ids'],
      additionalProperties: false,
    },
  },
  {
    name: 'console_ensure_collaborator',
    description:
      'Search a connector app or instruction pack in Yingdao Console (excluding --副本 unless requested), check if the current Console user is already owner/collaborator, and auto-add if missing.',
    inputSchema: {
      type: 'object',
      properties: {
        app_name: { type: 'string', description: 'Exact or keyword name of the app or instruction pack.' },
        app_id: { type: 'string', description: 'Optional explicit appId.' },
        app_type: {
          type: 'string',
          enum: ['', 'app', 'activity'],
          description: 'Optional filter: "app" (connector app) or "activity" (instruction pack).',
        },
        include_copies: { type: 'boolean', description: 'Include --副本 entries (default false).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'resolve_activity_name',
    description:
      'Read-only scan of local ShadowBot package.json files to map activity_<id> hashes or connector app names to exact instruction pack display names.',
    inputSchema: {
      type: 'object',
      properties: {
        activity_ids: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of activity_<id> identifiers to resolve.',
        },
        app_name_query: {
          type: 'string',
          description: 'Optional connector app name keyword to inspect its activity dependencies.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'shadowbot_client_action',
    description:
      'Control local ShadowBot.Shell client via UIAutomation/simulated mouse click when Studio MCP (xbot-bash) is unavailable or switching between apps/instruction packs. Always distinguish section="app" (我开发的应用) vs section="activity" (我开发的指令). Verify has_unsaved_changes=false via xbot-bash app info before using close-studio or auto_close_studio=true.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['inspect', 'click-tab', 'switch-section', 'search-open', 'close-studio'],
          description: 'inspect (read-only), click-tab, switch-section, search-open, or close-studio (closes idle Studio Designer to return to main list).',
        },
        section: {
          type: 'string',
          enum: ['', 'app', 'acquired', 'activity'],
          description: 'Left sidebar section: "app" (我开发的应用), "acquired" (我获取的应用), or "activity" (我开发的指令). Required when distinguishing apps vs instruction packs.',
        },
        query: { type: 'string', description: 'App or instruction pack name for search-open.' },
        tab_index: { type: 'integer', description: 'Optional 0-based top tab index.' },
        wait_ms: { type: 'integer', description: 'Wait time in ms after search (default 1500).' },
        auto_close_studio: {
          type: 'boolean',
          description: 'If true and Studio Designer is currently open, close it first to return to main list (only pass true after confirming has_unsaved_changes=false).',
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
];

async function handleToolCall(name, args = {}) {
  switch (name) {
    case 'ops_health_check':
      return getAuthStatus({ testLogin: args.test_login !== false });
    case 'connector_search_tenants':
      return searchTenants(args.tenant_name, args.page || 1, args.size || 20);
    case 'connector_find_errors':
      return findCompanyErrors({
        companyName: args.company_name || '',
        tenantId: args.tenant_id || '',
        spaceId: args.space_id || '',
        spaceName: args.space_name || '',
        runDate: args.run_date || '',
        status: args.status || 'all_errors',
        keyword: args.keyword || '',
        size: args.size || 50,
      });
    case 'connector_job_diagnosis':
      return getJobDiagnosis({
        tenantId: args.tenant_id,
        spaceId: args.space_id,
        jobId: args.job_id,
        maxLogPages: args.max_log_pages || 5,
      });
    case 'connector_list_robot_configs':
      return listRobotConfigs({
        companyName: args.company_name || '',
        tenantId: args.tenant_id || '',
        spaceId: args.space_id || '',
        spaceName: args.space_name || '',
        keyword: args.keyword || '',
        includeTasks: args.include_tasks !== false,
        includeShops: Boolean(args.include_shops),
        includeStorages: Boolean(args.include_storages),
        includeAlarm: Boolean(args.include_alarm),
      });
    case 'connector_get_task_config':
      return getTaskConfig({
        tenantId: args.tenant_id,
        spaceId: args.space_id,
        taskId: args.task_id,
        appId: args.app_id || '',
      });
    case 'connector_retry_jobs':
      return retryTaskJobs({
        tenantId: args.tenant_id,
        spaceId: args.space_id,
        jobIds: args.job_ids,
      });
    case 'console_ensure_collaborator':
      return ensureCollaborator({
        appName: args.app_name || '',
        appId: args.app_id || '',
        appType: args.app_type || '',
        includeCopies: Boolean(args.include_copies),
      });
    case 'resolve_activity_name':
      return resolveActivityNames({
        activityIds: Array.isArray(args.activity_ids) ? args.activity_ids : [],
        appNameQuery: args.app_name_query || '',
      });
    case 'shadowbot_client_action':
      return runShadowBotUi({
        action: args.action,
        section: args.section || '',
        query: args.query || '',
        tabIndex: args.tab_index !== undefined ? args.tab_index : -1,
        waitMs: args.wait_ms || 1500,
        autoCloseStudio: Boolean(args.auto_close_studio),
      });
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

let useContentLength = false;

function writeMessage(msg) {
  const payload = JSON.stringify(msg);
  if (useContentLength) {
    const byteLen = Buffer.byteLength(payload, 'utf8');
    process.stdout.write(`Content-Length: ${byteLen}\r\n\r\n${payload}`);
  } else {
    process.stdout.write(`${payload}\n`);
  }
}

async function handleRequest(msg) {
  const { id, method, params } = msg;
  const isNotification = id === undefined || id === null;

  if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
    return;
  }

  try {
    if (method === 'initialize') {
      const clientProto = params?.protocolVersion;
      writeMessage({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: clientProto || PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        },
      });
      return;
    }
    if (method === 'ping') {
      writeMessage({ jsonrpc: '2.0', id, result: {} });
      return;
    }
    if (method === 'tools/list') {
      writeMessage({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
      return;
    }
    if (method === 'tools/call') {
      const toolName = params?.name;
      const toolArgs = params?.arguments || {};
      try {
        const result = await handleToolCall(toolName, toolArgs);
        writeMessage({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
            isError: false,
          },
        });
      } catch (toolErr) {
        writeMessage({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify({ ok: false, error: String(toolErr?.message || toolErr) }, null, 2) }],
            isError: true,
          },
        });
      }
      return;
    }
    if (!isNotification) {
      writeMessage({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      });
    }
  } catch (err) {
    if (!isNotification) {
      writeMessage({
        jsonrpc: '2.0',
        id,
        error: { code: -32603, message: String(err?.message || err) },
      });
    }
  }
}

let buffer = Buffer.alloc(0);

function processBuffer() {
  while (buffer.length > 0) {
    const headerStr = buffer.slice(0, Math.min(buffer.length, 64)).toString('ascii');
    if (/^Content-Length:/i.test(headerStr)) {
      const sepIdx = buffer.indexOf('\r\n\r\n');
      const sepLen = sepIdx !== -1 ? 4 : 2;
      const actualSep = sepIdx !== -1 ? sepIdx : buffer.indexOf('\n\n');
      if (actualSep === -1) return;

      const headerBlock = buffer.slice(0, actualSep).toString('ascii');
      const match = headerBlock.match(/Content-Length:\s*(\d+)/i);
      if (!match) {
        buffer = buffer.slice(actualSep + sepLen);
        continue;
      }
      const len = Number(match[1]);
      const msgEnd = actualSep + sepLen + len;
      if (buffer.length < msgEnd) return;

      useContentLength = true;
      const raw = buffer.slice(actualSep + sepLen, msgEnd).toString('utf8');
      buffer = buffer.slice(msgEnd);
      try {
        const msg = JSON.parse(raw);
        void handleRequest(msg);
      } catch (e) {
        process.stderr.write(`[yingdao-ops-mcp] invalid JSON: ${e.message}\n`);
      }
    } else {
      const nlIdx = buffer.indexOf('\n');
      if (nlIdx === -1) return;
      const line = buffer.slice(0, nlIdx).toString('utf8').trim();
      buffer = buffer.slice(nlIdx + 1);
      if (!line) continue;
      try {
        const msg = JSON.parse(line);
        void handleRequest(msg);
      } catch (e) {
        process.stderr.write(`[yingdao-ops-mcp] skipping non-JSON line: ${line.slice(0, 80)}\n`);
      }
    }
  }
}

process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  processBuffer();
});

process.stdin.on('end', () => {
  process.exit(0);
});
