// Shared harness for the real DSH Web Host E2E and the external benchmark.
// Every helper operates only on isolated temporary directories under os.tmpdir();
// nothing here touches the user's real DSH_HOME, desktop profile or repositories.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import * as zlib from 'node:zlib';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const DSH_VERSION = '0.3.0-rc.4';
export const PROFILE = 'astra-e2e';
export const PLUGIN_ID = 'dsh-astra-mode';
export const MOCK_MODEL = 'mock-model';
export const REAL_PROVIDER = 'deepseek-official';

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

export const sleep = ms => new Promise(resolveSleep => setTimeout(resolveSleep, ms));

export function stripAnsi(text) {
  return String(text).replace(ANSI, '');
}

/** Poll `condition` until it returns a truthy value or the deadline passes. */
export async function waitFor(condition, { timeoutMs = 30000, pollMs = 150, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await condition();
    if (value) return value;
    if (Date.now() >= deadline) {
      throw new Error(`timed out after ${timeoutMs}ms waiting for ${label}`);
    }
    await sleep(pollMs);
  }
}

/** A fresh unused loopback port. */
export async function getFreePort() {
  return await new Promise((resolvePort, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolvePort(port));
    });
  });
}

function pathKey(env = process.env) {
  return Object.keys(env).find(key => key.toLowerCase() === 'path') ?? 'PATH';
}

/** Environment for isolated DSH invocations: temp DSH_HOME plus the pnpm shim directory. */
export function dshEnv({ home, binDir, extra = {} }) {
  const env = { ...process.env, ...extra, DSH_HOME: home };
  if (binDir) {
    const key = pathKey(env);
    env[key] = `${binDir}${delimiter}${env[key] ?? ''}`;
  }
  return env;
}

function npmInvocation(args) {
  const cli = process.env.npm_execpath;
  if (cli && /npm/i.test(cli) && existsSync(cli)) {
    return { cmd: process.execPath, args: [cli, ...args], shell: false };
  }
  const cmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  return { cmd, args, shell: process.platform === 'win32' };
}

export function runNpm(args, opts = {}) {
  const inv = npmInvocation(args);
  // Drop only the npm variables inherited from the outer `npm run` lifecycle that break a
  // child install: npm_config_allow_scripts is rejected by project-scoped installs and
  // npm_config_local_prefix would point the temp prefix install at this repository. Cache,
  // registry and proxy settings stay so installs reuse the local npm cache.
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    const lower = key.toLowerCase();
    if (lower === 'npm_config_allow_scripts' || lower === 'npm_config_local_prefix'
      || /^npm_lifecycle_/i.test(key) || /^npm_package_/i.test(key)) delete env[key];
  }
  const res = spawnSync(inv.cmd, inv.args, {
    cwd: opts.cwd ?? REPO_ROOT,
    env: { ...env, ...(opts.env ?? {}) },
    encoding: 'utf8',
    shell: inv.shell,
    timeout: opts.timeoutMs ?? 600000,
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.status !== 0) {
    const detail = [res.stdout ?? '', res.stderr ?? ''].join('\n').trim().slice(-4000);
    throw new Error(`npm ${args.join(' ')} failed (${res.status ?? res.signal})\n${detail}`);
  }
  return { stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

/** Pack the current repository into a tarball under `destDir`; returns its path. */
export function packPlugin(destDir) {
  mkdirSync(destDir, { recursive: true });
  runNpm(['pack', '--silent', '--pack-destination', destDir], { timeoutMs: 600000 });
  const tgzs = readdirSync(destDir).filter(name => name.endsWith('.tgz'));
  if (tgzs.length === 0) throw new Error(`npm pack produced no tarball in ${destDir}`);
  tgzs.sort((a, b) => statSync(join(destDir, b)).mtimeMs - statSync(join(destDir, a)).mtimeMs);
  return join(destDir, tgzs[0]);
}

/** Install DSH and pnpm into an isolated prefix; returns the bin paths. */
export function installDsh(dshDir) {
  mkdirSync(dshDir, { recursive: true });
  runNpm([
    'install',
    '--prefix',
    dshDir,
    `@deepseek-ai/dsh@${DSH_VERSION}`,
    'pnpm@10',
    '--no-audit',
    '--no-fund',
    '--prefer-offline',
    '--fetch-retries=6',
    '--fetch-retry-maxtimeout=120000',
    '--fetch-timeout=300000',
  ], { timeoutMs: 900000 });
  const binPath = join(dshDir, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
  const binDir = join(dshDir, 'node_modules', '.bin');
  if (!existsSync(binPath)) throw new Error(`dsh install did not produce ${binPath}`);
  return { dshDir, binPath, binDir };
}

function runDsh(binPath, args, { env, cwd, timeoutMs = 180000 }) {
  const res = spawnSync(process.execPath, [binPath, ...args], {
    cwd: cwd ?? REPO_ROOT,
    env,
    encoding: 'utf8',
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.status !== 0) {
    const detail = [res.stdout ?? '', res.stderr ?? ''].join('\n').trim().slice(-4000);
    throw new Error(`dsh ${args.join(' ')} failed (${res.status ?? res.signal})\n${detail}`);
  }
  return { stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

/**
 * Initialize a temp web profile (and optionally install the packed plugin into it).
 * Returns the profile paths; every file stays inside `home`.
 */
export function createProfile({ home, binPath, binDir, tgz, withPlugin = true, profile = PROFILE }) {
  mkdirSync(home, { recursive: true });
  const env = dshEnv({ home, binDir });
  const init = runDsh(binPath, ['--profile', profile, '--from-default-profile', 'web', '--help'], { env, timeoutMs: 180000 });
  if (withPlugin) {
    if (!tgz) throw new Error('createProfile: tgz is required when withPlugin is true');
    runDsh(binPath, ['plugin', '--profile', profile, 'add', tgz], { env, timeoutMs: 600000 });
  }
  const profileDir = join(home, 'profiles', profile);
  if (!existsSync(join(profileDir, 'cordis.patch.yml'))) {
    throw new Error(`profile ${profile} was not initialized under ${home}\n${init.stdout.slice(-1000)}\n${init.stderr.slice(-1000)}`);
  }
  return { home, profileDir, profile };
}

/**
 * Write the profile overlay selecting the mock LLM, the official DeepSeek API
 * (provider `deepseek`) or a Magpie gateway route (provider `magpie`).
 */
export function writeProfileOverlay({ profileDir, mockPort, realModel, provider = 'deepseek', magpieBaseUrl, documentsDirectory }) {
  const lines = [];
  if (realModel && provider === 'magpie') {
    const baseURL = magpieBaseUrl ?? 'http://127.0.0.1:3425/v1';
    lines.push(
      '- id: agent-default-model',
      '  config:',
      '    provider: magpie',
      `    model: ${realModel}`,
      '- insert:',
      '    - id: llm-pi-ai-magpie',
      "      name: '@deepseek-ai/dsh-llm-pi-ai/provider'",
      '      config:',
      '        provider: magpie',
      '        displayName: Magpie',
      '        apiKeyEnv: MAGPIE_GATEWAY_KEY',
      '        api: openai-completions',
      `        baseURL: ${baseURL}`,
      '        models:',
      `          - id: ${realModel}`,
      '            name: Magpie Model',
      '            contextWindow: 1000000',
      '            input: [text, image]',
      '            reasoningEfforts:',
      '              low: low',
      '              high: high',
      '              max: max',
      '        streamIdleTimeoutMs: 600000',
    );
  } else if (realModel) {
    lines.push(
      '- id: agent-default-model',
      '  config:',
      `    provider: ${REAL_PROVIDER}`,
      `    model: ${realModel}`,
    );
  } else {
    if (!mockPort) throw new Error('writeProfileOverlay needs mockPort or realModel');
    lines.push(
      '- id: agent-default-model',
      '  config:',
      '    provider: mock',
      `    model: ${MOCK_MODEL}`,
      '- insert:',
      '    - id: llm-pi-ai-mock',
      "      name: '@deepseek-ai/dsh-llm-pi-ai/provider'",
      '      config:',
      '        provider: mock',
      '        displayName: Mock',
      '        apiKeyEnv: MOCK_API_KEY',
      '        api: openai-completions',
      `        baseURL: http://127.0.0.1:${mockPort}/v1`,
      '        models:',
      `          - id: ${MOCK_MODEL}`,
      '            name: Mock Model',
      '            contextWindow: 65536',
      '            maxTokens: 4096',
      '            reasoningEfforts: false',
    );
  }
  if (documentsDirectory) {
    lines.push(
      '- id: workspace-controller',
      '  config:',
      `    documentsDirectory: ${JSON.stringify(documentsDirectory)}`,
    );
  }
  // Keep the isolated harness host deterministic: session titles fall back without an
  // extra LLM call, and session logs stay uncompressed JSONL so the runner can parse them.
  lines.push(
    '- id: session-title-llm',
    '  disabled: true',
    '- id: session-persistence-jsonl',
    '  config:',
    "    root: !!js dshHomePath('sessions')",
    '    compression: none',
  );
  writeFileSync(join(profileDir, 'cordis.patch.yml'), `${lines.join('\n')}\n`, 'utf8');
}

/** Write the plugin's own config (e.g. defaultVerifyCommand) into the isolated temp home. */
export function writePluginConfig(home, config) {
  const dir = join(home, 'plugin-data', PLUGIN_ID);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'config.json'), JSON.stringify(config, null, 2), 'utf8');
}

/**
 * Start `dsh --profile <name> --no-open --port <port>` and resolve once the first
 * printed `http(s)://...token=...` URL appears. Only the isolated temp home is used.
 */
export async function launchDsh({
  home,
  binPath,
  binDir,
  port,
  profile = PROFILE,
  env: extraEnv = {},
  cwd,
  timeoutMs = 120000,
}) {
  const args = [binPath, '--profile', profile, '--no-open'];
  if (port !== undefined) args.push('--port', String(port));
  const env = dshEnv({
    home,
    binDir,
    extra: { DSH_PERMISSION_MODE: 'danger-full-access', ...extraEnv },
  });
  const child = spawn(process.execPath, args, {
    cwd: cwd ?? REPO_ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stdout?.setEncoding?.('utf8');
  child.stderr?.setEncoding?.('utf8');
  let stdout = '';
  let stderr = '';
  let exited = false;
  const exitPromise = new Promise((resolveExit) => {
    child.once('exit', (code, signal) => {
      exited = true;
      resolveExit({ code, signal });
    });
  });
  let url;
  const urlPromise = new Promise((resolveUrl, rejectUrl) => {
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      rejectUrl(err);
    };
    const succeed = (found) => {
      if (settled) return;
      settled = true;
      url = found;
      resolveUrl(found);
    };
    const scan = (chunk) => {
      const text = stripAnsi(chunk);
      if (text.includes('token=')) {
        const match = /(https?:\/\/\S+token=\S+)/.exec(text);
        if (match) succeed(match[1]);
      }
    };
    child.stdout?.on('data', (chunk) => {
      const text = chunk.toString();
      stdout += text;
      scan(text);
    });
    child.stderr?.on('data', (chunk) => {
      const text = chunk.toString();
      stderr += text;
      scan(text);
    });
    child.once('error', err => fail(err));
    exitPromise.then((info) => {
      if (!url) {
        fail(new Error(`dsh exited before printing a login URL (${info.code ?? info.signal})\nstdout tail:\n${stdout.slice(-3000)}\nstderr tail:\n${stderr.slice(-3000)}`));
      }
    });
    setTimeout(() => {
      fail(new Error(`timed out after ${timeoutMs}ms waiting for the dsh login URL\nstdout tail:\n${stdout.slice(-3000)}\nstderr tail:\n${stderr.slice(-3000)}`));
    }, timeoutMs).unref?.();
  });

  let finalUrl;
  try {
    finalUrl = await urlPromise;
  } catch (err) {
    try { child.kill('SIGKILL'); } catch { /* already gone */ }
    throw err;
  }

  const kill = (signal = 'SIGTERM') => {
    if (exited) return;
    try { child.kill(signal); } catch { /* already gone */ }
  };

  const stop = async (graceMs = 8000) => {
    if (exited) return;
    kill('SIGTERM');
    const timeout = sleep(graceMs).then(() => null);
    const result = await Promise.race([exitPromise, timeout]);
    if (result === null) {
      kill('SIGKILL');
      await Promise.race([exitPromise, sleep(3000)]);
    }
  };

  return {
    child,
    url: finalUrl,
    port: Number(new URL(finalUrl).port),
    logs: () => ({ stdout, stderr }),
    exited: () => exited,
    exitPromise,
    kill,
    stop,
  };
}

/** Clear per-run DSH state (sessions, plugin data, workspace/settings storages) inside the temp home. */
export function resetRunState(home) {
  for (const name of ['sessions', 'plugin-data', 'storages']) {
    rmSync(join(home, name), { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
  }
}

function listJsonRecords(home) {
  const dir = join(home, 'plugin-data', PLUGIN_ID, 'records');
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const records = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    try {
      records.push(JSON.parse(readFileSync(join(dir, name), 'utf8')));
    } catch {
      /* partially written or corrupt record; retry on the next poll */
    }
  }
  return records;
}

export function readRecords(home) {
  return listJsonRecords(home);
}

/** Wait until a managed-goal record matches `predicate`; returns the record. */
export async function waitForRecord(home, predicate, { timeoutMs = 60000, pollMs = 150, sessionId, label } = {}) {
  let last = [];
  try {
    return await waitFor(() => {
      last = listJsonRecords(home);
      const hit = last.find(rec => (sessionId === undefined || rec?.sessionId === sessionId) && predicate(rec));
      return hit ?? null;
    }, { timeoutMs, pollMs, label: label ?? `plugin record (${last.map(r => r?.phase).join(', ') || 'none'})` });
  } catch (err) {
    throw new Error(`${err.message}\nrecords: ${JSON.stringify(last, null, 2)}`);
  }
}

/** Session JSONL files under the temp home, newest first. */
export function listSessionFiles(home) {
  const root = join(home, 'sessions');
  const files = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && (entry.name.endsWith('.jsonl') || entry.name.endsWith('.jsonl.zstd'))) files.push(full);
    }
  };
  walk(root);
  files.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  return files;
}

function usageTokens(usage) {
  if (!usage || typeof usage !== 'object') return 0;
  const n = value => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
  return n(usage.inputTokens) + n(usage.outputTokens) + n(usage.cacheReadTokens) + n(usage.cacheWriteTokens);
}

/**
 * Parse one session JSONL log: goal change history, assistant step count and token total.
 */
export function parseSession(file) {
  const events = [];
  let text = '';
  try {
    if (file.endsWith('.zstd')) {
      const raw = readFileSync(file);
      if (typeof zlib.zstdDecompressSync !== 'function') {
        throw new Error(`session log ${file} is zstd-compressed but this Node build has no zstd support`);
      }
      text = zlib.zstdDecompressSync(raw).toString('utf8');
    } else {
      text = readFileSync(file, 'utf8');
    }
  } catch {
    return { file, events, goalChanges: [], latestGoal: null, assistantSteps: 0, totalTokens: 0, toolResults: [] };
  }
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== 'object' || typeof parsed.type !== 'string') continue;
    events.push(parsed);
  }
  const goalChanges = events.filter(event => event.type === 'goal/change').map(event => event.data ?? {});
  let assistantSteps = 0;
  let totalTokens = 0;
  const toolResults = [];
  for (const event of events) {
    if (event.type === 'assistant/message') {
      assistantSteps += 1;
      totalTokens += usageTokens(event.data?.usage);
    } else if (event.type === 'tool/result') {
      toolResults.push(event.data ?? {});
    }
  }
  const lastChange = goalChanges[goalChanges.length - 1];
  const latestGoal = lastChange
    ? {
        operation: typeof lastChange.operation === 'string' ? lastChange.operation : null,
        phase: typeof lastChange.goal?.phase === 'string' ? lastChange.goal.phase : null,
        activation: typeof lastChange.goal?.activation === 'string' ? lastChange.goal.activation : null,
        goalId: typeof lastChange.goal?.id === 'string' ? lastChange.goal.id : null,
        roundsStarted: typeof lastChange.roundsStarted === 'number' ? lastChange.roundsStarted : null,
      }
    : null;
  return { file, events, goalChanges, latestGoal, assistantSteps, totalTokens, toolResults };
}

/** Latest native goal state across all session logs in the temp home (newest session first). */
export function readNativeGoalState(home) {
  for (const file of listSessionFiles(home)) {
    const parsed = parseSession(file);
    if (parsed.latestGoal) return { ...parsed.latestGoal, sessionFile: file, parsed };
  }
  return null;
}

/** Wait until the latest native goal/change event matches `predicate`. */
export async function waitForNativeGoal(home, predicate, { timeoutMs = 60000, pollMs = 150, label } = {}) {
  let last = null;
  try {
    return await waitFor(() => {
      last = readNativeGoalState(home);
      return last && predicate(last) ? last : null;
    }, { timeoutMs, pollMs, label: label ?? `native goal (${last ? `${last.operation}/${last.phase}/${last.activation}` : 'none'})` });
  } catch (err) {
    throw new Error(`${err.message}\nlatest goal: ${JSON.stringify(last ? { ...last, parsed: undefined } : null, null, 2)}`);
  }
}

/** Run the hidden acceptance script against a task workspace; independent of the host. */
export function runHiddenVerify(scriptPath, workspace, { timeoutMs = 120000 } = {}) {
  const res = spawnSync(process.execPath, [scriptPath, workspace], {
    encoding: 'utf8',
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
  return {
    pass: res.status === 0,
    exitCode: res.status,
    output: `${res.stdout ?? ''}${res.stderr ?? ''}`.slice(-2000),
  };
}

export function writeScenario(file, steps) {
  writeFileSync(file, JSON.stringify({ steps }, null, 2), 'utf8');
  return file;
}

export function readMockRequests(logDir) {
  const file = join(logDir, 'requests.jsonl');
  let text = '';
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const requests = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '') continue;
    try {
      requests.push(JSON.parse(line));
    } catch {
      /* ignore a torn line */
    }
  }
  return requests;
}

/** Start scripts/mock-llm.mjs on a free loopback port; resolves once it is listening. */
export async function startMockLlm({ logDir, scenarioFile, port, timeoutMs = 20000 }) {
  mkdirSync(logDir, { recursive: true });
  rmSync(join(logDir, 'ready.txt'), { force: true });
  rmSync(join(logDir, 'requests.jsonl'), { force: true });
  const mockPort = port ?? await getFreePort();
  const env = {
    ...process.env,
    ASTRA_MOCK_PORT: String(mockPort),
    ...(scenarioFile ? { ASTRA_MOCK_SCENARIO: scenarioFile } : {}),
  };
  let stdout = '';
  let stderr = '';
  const child = spawn(process.execPath, [join(REPO_ROOT, 'scripts', 'mock-llm.mjs'), logDir], {
    cwd: REPO_ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stdout?.on('data', chunk => { stdout += chunk.toString(); });
  child.stderr?.on('data', chunk => { stderr += chunk.toString(); });
  const exited = new Promise(resolveExit => child.once('exit', (code, signal) => resolveExit({ code, signal })));
  try {
    await waitFor(() => {
      if (!existsSync(join(logDir, 'ready.txt'))) return false;
      return readFileSync(join(logDir, 'ready.txt'), 'utf8').trim() === String(mockPort);
    }, { timeoutMs, pollMs: 100, label: `mock llm on port ${mockPort}` });
  } catch (err) {
    try { child.kill('SIGKILL'); } catch { /* already gone */ }
    throw new Error(`${err.message}\nstdout: ${stdout.slice(-1000)}\nstderr: ${stderr.slice(-2000)}`);
  }
  return {
    port: mockPort,
    child,
    logDir,
    requests: () => readMockRequests(logDir),
    stop: async () => {
      try { child.kill('SIGTERM'); } catch { /* already gone */ }
      const done = await Promise.race([exited, sleep(3000).then(() => null)]);
      if (done === null) {
        try { child.kill('SIGKILL'); } catch { /* already gone */ }
        await Promise.race([exited, sleep(2000)]);
      }
    },
  };
}

/** Run `fn` with one headless Chromium browser and a zh-CN context. */
export async function withPlaywright(fn, { locale = 'zh-CN', headless = true, viewport = { width: 1280, height: 900 } } = {}) {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless });
  const newContext = async () => await browser.newContext({ locale, viewport });
  try {
    const context = await newContext();
    try {
      return await fn({
        browser,
        context,
        newContext,
        newPage: async (pageTimeoutMs = 30000) => {
          const page = await context.newPage();
          page.setDefaultTimeout(pageTimeoutMs);
          return page;
        },
      });
    } finally {
      await context.close().catch(() => {});
    }
  } finally {
    await browser.close().catch(() => {});
  }
}

/**
 * Open the Web UI and dismiss the first-run preview notice until the composer and
 * astra pill are interactive. Returns how many notice clicks were needed.
 */
export async function openApp(page, url, { timeoutMs = 60000 } = {}) {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  const deadline = Date.now() + timeoutMs;
  let clicked = 0;
  let lastClickAt = 0;
  for (;;) {
    const notice = page.getByRole('button', { name: /^(继续|Continue)$/ });
    const noticeCount = await notice.count().catch(() => 0);
    if (noticeCount > 0 && Date.now() - lastClickAt > 1000) {
      const first = notice.first();
      if (await first.isVisible().catch(() => false)) {
        await first.click({ timeout: 5000 }).catch(() => {});
        clicked += 1;
        lastClickAt = Date.now();
        await sleep(300);
        continue;
      }
    }
    const ready = await page.evaluate(() => {
      const pill = document.querySelector('.astra-pill');
      const composer = document.querySelector('[data-composer-input]');
      if (!pill || !composer) return false;
      if (pill.closest('[inert]') || composer.closest('[inert]')) return false;
      return true;
    }).catch(() => false);
    if (ready) return { clicked };
    if (Date.now() > deadline) {
      throw new Error(`app did not become interactive within ${timeoutMs}ms (notice clicks: ${clicked})`);
    }
    await sleep(250);
  }
}

/** Type a prompt into the composer and submit it with Enter. */
export async function sendPrompt(page, text) {
  const composer = page.locator('[data-composer-input]');
  await composer.click();
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
}

/** Arm one-click pending mode through the pill, then send the objective as the next prompt. */
export async function armAstraAndSend(page, objective) {
  await page.locator('.astra-pill').click();
  await page.locator('.astra-pill[data-phase="pending"]').waitFor({ state: 'visible', timeout: 15000 });
  await sendPrompt(page, objective);
}

/** Call a plugin HTTP route from inside the authenticated page and parse its JSON envelope. */
export async function pageApi(page, path) {
  return await page.evaluate(async (requestPath) => {
    const res = await fetch(requestPath);
    let body = null;
    try { body = await res.json(); } catch { /* non-JSON */ }
    return { status: res.status, body };
  }, path);
}

/** Recursive copy for small fixture trees. */
export function copyTree(src, dest) {
  rmSync(dest, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
  const walk = (from, to) => {
    mkdirSync(to, { recursive: true });
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      const fromPath = join(from, entry.name);
      const toPath = join(to, entry.name);
      if (entry.isDirectory()) walk(fromPath, toPath);
      else if (entry.isFile()) writeFileSync(toPath, readFileSync(fromPath));
    }
  };
  walk(src, dest);
  return dest;
}

/** Initialize a fresh git repository whose only commit contains the current files in `dir`. */
export function initGitRepo(dir) {
  const git = args => execFileSyncGit(args, dir);
  git(['init', '-q']);
  git(['-c', 'user.name=astra-e2e', '-c', 'user.email=astra-e2e@example.invalid', '-c', 'commit.gpgsign=false', 'add', '-A']);
  git(['-c', 'user.name=astra-e2e', '-c', 'user.email=astra-e2e@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'fixture']);
  return dir;
}

/** Initialize a fresh temp git repository containing only the given fixture files. */
export function createGitFixture(srcDir, destDir) {
  copyTree(srcDir, destDir);
  return initGitRepo(destDir);
}

function execFileSyncGit(args, cwd) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed in ${cwd}\n${res.stdout ?? ''}${res.stderr ?? ''}`);
  }
  return res.stdout ?? '';
}

export { tmpdir };
