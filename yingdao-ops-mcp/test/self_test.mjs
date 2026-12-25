import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { encryptConnectorPassword, encryptConsolePassword, maskAccount } from '../lib/auth.mjs';
import { classifyError, normalizeRetryJobIds, parseLogDiagnostics, redactConfigValue, redactTaskParams, todayInShanghai } from '../lib/connector.mjs';
import { resolveActivityNames } from '../lib/shadowbot_client.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_PATH = path.resolve(__dirname, '..', 'server.mjs');

async function testCrypto() {
  // Verify AES-128-ECB round-trip using official Connector key
  const sample = 'TestPass#123';
  const encAes = encryptConnectorPassword(sample);
  const decipher = crypto.createDecipheriv('aes-128-ecb', Buffer.from('SiubPKdSafnEfGJL', 'utf8'), null);
  decipher.setAutoPadding(true);
  const decAes = Buffer.concat([decipher.update(Buffer.from(encAes, 'base64')), decipher.final()]).toString('utf8');
  assert.equal(decAes, sample, 'AES-128-ECB round-trip must match original password');

  // Verify RSA PKCS1v1.5 encryption produces valid 128-byte Base64 ciphertext (1024-bit public key)
  const encRsa = encryptConsolePassword(sample);
  const rsaBytes = Buffer.from(encRsa, 'base64');
  assert.equal(rsaBytes.length, 128, 'RSA 1024-bit ciphertext must be 128 bytes');

  assert.equal(maskAccount('13812345678'), '138****5678');
  assert.equal(maskAccount('DemoUser8@example'), 'Dem***8@example');
  console.log('[PASS] Crypto helpers & masking');
}

function testTriageAndParser() {
  assert.equal(classifyError('shop_disappear', '', '').category, 'ops');
  assert.equal(classifyError('abnormal', '短信接收异常', '获取到的验证码超时').category, 'ops');
  assert.equal(classifyError('abnormal', '元素失效', 'xpath不正确：找到了0个元素').category, 'element');
  assert.equal(classifyError('abnormal', '未知错误', 'KeyError: foo').category, 'code');

  assert.match(todayInShanghai(), /^\d{4}-\d{2}-\d{2}$/);

  const diag = parseLogDiagnostics(
    [
      { logId: 1, time: '14:00:01', level: '信息', text: '开始执行...' },
      {
        logId: 2,
        time: '14:00:05',
        level: '错误',
        text: 'Traceback (most recent call last):\n  File "xbot_extensions.activity_e294905a/process3.py", line 10, in main',
      },
      {
        logId: 3,
        time: '14:00:05',
        level: '错误',
        text: 'Exception: <修复等级-元素失效><1024411>: 【Exception: xpath不正确：找到了0个元素！- 【//div[text()="视频"]】】 >>> 异常定位: 代码块: "测试模块", 22, "点击Xpath元素"',
      },
    ],
    ''
  );
  assert.deepEqual(diag.activityIds, ['activity_e294905a']);
  assert.equal(diag.blockLocations.length, 1);
  assert.equal(diag.blockLocations[0].block, '测试模块');
  assert.equal(diag.blockLocations[0].line, 22);
  assert.deepEqual(diag.xpaths, ['//div[text()="视频"]']);
  assert.equal(diag.tracebackCount, 1);

  // Regression: Windows backslash path + standalone `异常定位:` footer must not overwrite lastTraceback
  const diagWin = parseLogDiagnostics(
    [
      {
        logId: 10,
        time: '16:48:41',
        level: '信息',
        text: 'Traceback (most recent call last):\n  File "C:\\Users\\Administrator\\AppData\\Local\\ShadowBot\\users\\Assistant\\apps\\abc\\xbot_extensions\\activity_abcd1234\\process1.py", line 42, in main\n    raise Exception("boom")',
      },
      {
        logId: 11,
        time: '16:48:44',
        level: '错误',
        text: ' <修复等级-未分类异常><-1>: 【Exception: boom】 >>> 异常定位: 代码块: "main_", 20, "调用模块"',
      },
    ],
    ''
  );
  assert.deepEqual(diagWin.activityIds, ['activity_abcd1234']);
  assert.equal(diagWin.tracebackCount, 1);
  assert.ok(diagWin.lastTraceback && diagWin.lastTraceback.includes('Traceback (most recent call last):'), 'lastTraceback must keep full stack trace');
  assert.ok(diagWin.lastTraceback.includes('activity_abcd1234'), 'lastTraceback must preserve stack frame path');
  assert.ok(diagWin.finalException.includes('异常定位:'), 'finalException should keep concise footer');
  console.log('[PASS] Error triage & Traceback parser');
}

function testRedaction() {
  const redacted = redactConfigValue({
    host: 'db.internal',
    password: 'EncryptedValue==',
    nested: { webhook: 'https://example.com/hook', secret: 'abc123', name: 'mysql' },
    emptyPwd: '',
  });
  assert.equal(redacted.host, 'db.internal');
  assert.match(redacted.password, /^<REDACTED len=\d+>$/);
  assert.match(redacted.nested.webhook, /^<REDACTED len=\d+>$/);
  assert.match(redacted.nested.secret, /^<REDACTED len=\d+>$/);
  assert.equal(redacted.nested.name, 'mysql');
  assert.equal(redacted.emptyPwd, '');

  const params = redactTaskParams([
    { name: '默认下载天数', value: '30', type: 'int' },
    { name: '导出密码', value: 'secret123', type: 'str' },
  ]);
  assert.equal(params[0].value, '30');
  assert.equal(params[1].value, '<REDACTED len=9>');
  console.log('[PASS] Config & param redaction helpers');
}

function testRetryValidation() {
  assert.deepEqual(normalizeRetryJobIds(['1032516479880335360', ' 1032516479880335360 ', '1032516479838392320']), [
    '1032516479880335360',
    '1032516479838392320',
  ]);
  assert.throws(() => normalizeRetryJobIds([]), /at least one/);
  assert.throws(() => normalizeRetryJobIds(['abc123']), /Invalid taskJobId/);
  assert.throws(() => normalizeRetryJobIds(Array.from({ length: 51 }, (_, i) => String(i + 1))), /Too many/);
  console.log('[PASS] Retry job_ids validation');
}

function testResolveActivity() {
  const res = resolveActivityNames({ activityIds: [] });
  assert.equal(res.ok, true);
  assert.equal(typeof res.scannedPackages, 'number');
  console.log(`[PASS] resolveActivityNames scanned ${res.scannedPackages} local package.json file(s)`);
}

function testMcpStdio() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SERVER_PATH], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (d) => (stderr += d.toString('utf8')));

    let buf = '';
    const responses = new Map();
    let waiters = new Map();

    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      while (true) {
        const nl = buf.indexOf('\n');
        if (nl === -1) break;
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        responses.set(msg.id, msg);
        if (waiters.has(msg.id)) {
          waiters.get(msg.id)(msg);
          waiters.delete(msg.id);
        }
      }
    });

    const rpc = (id, method, params) =>
      new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error(`RPC timeout for ${method}`)), 15000);
        waiters.set(id, (msg) => {
          clearTimeout(t);
          res(msg);
        });
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      });

    (async () => {
      try {
        const init = await rpc(1, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'self-test', version: '1.0' } });
        assert.equal(init.result?.serverInfo?.name, 'yingdao-ops-mcp');

        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');

        const tools = await rpc(2, 'tools/list', {});
        const toolNames = (tools.result?.tools || []).map((t) => t.name);
        assert.equal(toolNames.length, 10, `Expected 10 tools, got ${toolNames.length}: ${toolNames.join(', ')}`);

        const health = await rpc(3, 'tools/call', { name: 'ops_health_check', arguments: { test_login: true } });
        assert.equal(health.result?.isError, false);
        const healthObj = JSON.parse(health.result.content[0].text);
        assert.equal(typeof healthObj.envFileExists, 'boolean');
        assert.equal(typeof healthObj.connector.configured, 'boolean');
        assert.equal(typeof healthObj.console.configured, 'boolean');

        const ui = await rpc(4, 'tools/call', { name: 'shadowbot_client_action', arguments: { action: 'inspect' } });
        const uiObj = JSON.parse(ui.result.content[0].text);
        if (ui.result?.isError) {
          console.log(`[INFO] shadowbot_client_action inspect skipped/error (client may be closed): ${uiObj.error}`);
        } else {
          assert.equal(uiObj.ok, true);
          assert.equal(uiObj.action, 'inspect');
          console.log(`[PASS] Live MCP shadowbot_client_action inspect (pid=${uiObj.processId}, items=${uiObj.itemCount})`);
        }

        child.stdin.end();
        child.once('exit', () => {
          assert.equal(stderr.trim(), '', `Unexpected stderr: ${stderr}`);
          console.log('[PASS] MCP stdio JSON-RPC handshake, tools/list (10), ops_health_check');
          resolve();
        });
      } catch (e) {
        child.kill();
        reject(e);
      }
    })();
  });
}

await testCrypto();
testTriageAndParser();
testRedaction();
testRetryValidation();
testResolveActivity();
await testMcpStdio();
console.log('ALL SELF-TESTS PASSED');
