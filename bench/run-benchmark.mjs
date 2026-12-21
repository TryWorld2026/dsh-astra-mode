#!/usr/bin/env node
// External task benchmark: runs 20 self-contained tasks in native goal mode and in
// astra mode against the real DSH Web Host (mock LLM for harness verification, or a
// real DeepSeek model), checks each workspace with a hidden acceptance test, and
// evaluates the maturity gate.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  DSH_VERSION,
  PLUGIN_ID,
  REPO_ROOT,
  armAstraAndSend,
  createProfile,
  getFreePort,
  initGitRepo,
  installDsh,
  launchDsh,
  listSessionFiles,
  openApp,
  packPlugin,
  parseSession,
  readNativeGoalState,
  readRecords,
  resetRunState,
  runHiddenVerify,
  sendPrompt,
  sleep,
  startMockLlm,
  withPlaywright,
  writePluginConfig,
  writeProfileOverlay,
  writeScenario,
} from '../e2e/harness.mjs';
import { TASKS, TASK_IDS, writeFixScript } from './tasks.mjs';
import { evaluateRuns, writeReport } from './evaluate.mjs';

const SHELL_TOOL = process.platform === 'win32' ? 'pwsh' : 'bash';
const MODES = ['native', 'astra'];
const ASTRA_TERMINAL = new Set(['complete-verified', 'complete-by-human', 'complete-unverified', 'blocked', 'paused']);
const NATIVE_TERMINAL = new Set(['complete', 'blocked', 'paused']);

function quote(path) {
  return `"${String(path).replace(/\\/g, '/')}"`;
}

function parseArgs(argv) {
  const opts = { model: 'real', provider: null, mode: 'both', tasks: 'all', repeats: 2, out: null, gate: false, timeoutMs: null, resume: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      i += 1;
      if (i >= argv.length) throw new Error(`missing value for ${arg}`);
      return argv[i];
    };
    if (arg === '--model') opts.model = value();
    else if (arg === '--provider') opts.provider = value();
    else if (arg === '--mode') opts.mode = value();
    else if (arg === '--tasks') opts.tasks = value();
    else if (arg === '--repeats') opts.repeats = Number(value());
    else if (arg === '--out') opts.out = value();
    else if (arg === '--timeout-ms') opts.timeoutMs = Number(value());
    else if (arg === '--gate') opts.gate = true;
    else if (arg === '--resume') opts.resume = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!['mock', 'real'].includes(opts.model)) throw new Error(`--model must be mock or real, got ${opts.model}`);
  opts.provider = opts.provider ?? (process.env.ASTRA_BENCH_PROVIDER ?? '').trim() ?? 'deepseek';
  if (opts.provider === '') opts.provider = 'deepseek';
  if (!['deepseek', 'magpie'].includes(opts.provider)) throw new Error(`--provider must be deepseek or magpie, got ${opts.provider}`);
  if (!['astra', 'native', 'both'].includes(opts.mode)) throw new Error(`--mode must be astra, native or both, got ${opts.mode}`);
  if (!Number.isInteger(opts.repeats) || opts.repeats < 1) throw new Error(`--repeats must be a positive integer, got ${opts.repeats}`);
  if (opts.timeoutMs !== null && (!Number.isFinite(opts.timeoutMs) || opts.timeoutMs <= 0)) throw new Error(`--timeout-ms must be positive, got ${opts.timeoutMs}`);
  let tasks;
  if (opts.tasks === 'all') {
    tasks = [...TASK_IDS];
  } else {
    tasks = opts.tasks.split(',').map(id => id.trim()).filter(Boolean);
    if (tasks.length === 0) throw new Error('--tasks must be "all" or a comma-separated list of task ids');
    const unknown = tasks.filter(id => !TASK_IDS.includes(id));
    if (unknown.length > 0) throw new Error(`unknown task id(s): ${unknown.join(', ')}`);
  }
  return { ...opts, taskIds: tasks };
}

function readPluginVersion() {
  try {
    return JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')).version ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function writeTaskFiles(workspace, files) {
  for (const [rel, content] of Object.entries(files)) {
    const target = join(workspace, rel);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, 'utf8');
  }
}

async function prepareHost(workRoot) {
  const tgz = packPlugin(join(workRoot, 'pack'));
  const dsh = installDsh(join(workRoot, 'dsh'));
  const home = join(workRoot, 'home');
  const { profileDir } = createProfile({ home, binPath: dsh.binPath, binDir: dsh.binDir, tgz, withPlugin: true });
  return { tgz, dsh, home, profileDir };
}

async function waitForTerminal({ mode, home, timeoutMs }) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (mode === 'astra') {
      const record = readRecords(home).find(rec => rec && typeof rec.phase === 'string');
      if (record && ASTRA_TERMINAL.has(record.phase)) return { timeout: false };
    } else {
      const goal = readNativeGoalState(home);
      if (goal && NATIVE_TERMINAL.has(goal.phase)) return { timeout: false };
    }
    if (Date.now() >= deadline) return { timeout: true };
    await sleep(250);
  }
}

function loadRunSession(home, sessionId) {
  const files = listSessionFiles(home);
  const ordered = sessionId
    ? [...files].sort((a, b) => Number(b.includes(sessionId)) - Number(a.includes(sessionId)))
    : files;
  let fallback = null;
  for (const file of ordered) {
    const parsed = parseSession(file);
    if (parsed.latestGoal) return parsed;
    if (fallback === null && parsed.assistantSteps > 0) fallback = parsed;
  }
  return fallback ?? {
    file: null,
    events: [],
    goalChanges: [],
    latestGoal: null,
    assistantSteps: 0,
    totalTokens: 0,
    toolResults: [],
  };
}

async function runOne(host, opts, { task, mode, repeat, newContext }) {
  const runRoot = join(host.workRoot, 'runs', `${task.id}__${mode}__${repeat}`);
  rmSync(runRoot, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 });
  const documentsDirectory = join(runRoot, 'documents');
  const workspace = join(documentsDirectory, 'deepseek-harness', 'default-workspace');
  mkdirSync(workspace, { recursive: true });
  writeTaskFiles(workspace, task.files);
  writeFileSync(join(workspace, 'visible.test.cjs'), task.visibleTest, 'utf8');
  initGitRepo(workspace);

  const runnerDir = mkdtempSync(join(runRoot, 'runner-'));
  const hiddenScript = join(runnerDir, 'hidden.cjs');
  writeFileSync(hiddenScript, task.hiddenTest, 'utf8');
  const hiddenHash = createHash('sha256').update(task.hiddenTest).digest('hex');
  const verifyCommand = `node ${quote(hiddenScript)} ${quote(workspace)}`;

  resetRunState(host.home);
  writePluginConfig(host.home, { defaultVerifyCommand: verifyCommand });

  const modelLabel = opts.model === 'mock' ? 'mock' : opts.benchModel;
  const base = { taskId: task.id, mode, repeat, model: modelLabel };
  let mock = null;
  let dsh = null;
  let wallStart = 0;
  let context = null;
  try {
    if (opts.model === 'mock') {
      const applyFix = join(runnerDir, 'applyFix.cjs');
      writeFileSync(applyFix, writeFixScript(task.fixFiles), 'utf8');
      const steps = [
        { tool: 'get_goal', args: {} },
        { tool: SHELL_TOOL, args: { description: '应用修复', command: `node ${quote(applyFix)} ${quote(workspace)}` } },
        { tool: 'get_goal', args: {} },
        { tool: 'update_goal', args: { $goal: true, action: 'complete' } },
        { text: '已完成修复并通过检查。' },
      ];
      const mockLogDir = join(runRoot, 'mock');
      const scenarioFile = writeScenario(join(runRoot, 'scenario.json'), steps);
      mock = await startMockLlm({ logDir: mockLogDir, scenarioFile });
      writeProfileOverlay({ profileDir: host.profileDir, mockPort: mock.port, documentsDirectory });
    } else {
      writeProfileOverlay({
        profileDir: host.profileDir,
        realModel: opts.benchModel,
        provider: opts.provider,
        magpieBaseUrl: opts.magpieBaseUrl,
        documentsDirectory,
      });
    }

    const port = await getFreePort();
    const dshEnvExtra = opts.model === 'mock'
      ? { MOCK_API_KEY: 'dummy' }
      : (opts.provider === 'magpie' ? { MAGPIE_GATEWAY_KEY: process.env.MAGPIE_GATEWAY_KEY } : {});
    dsh = await launchDsh({
      home: host.home,
      binPath: host.dsh.binPath,
      binDir: host.dsh.binDir,
      port,
      env: dshEnvExtra,
    });

    context = await newContext();
    const page = await context.newPage();
    page.setDefaultTimeout(30000);
    await openApp(page, dsh.url);
    wallStart = Date.now();
    if (mode === 'native') {
      await sendPrompt(page, `/goal ${task.objective}`);
    } else {
      await armAstraAndSend(page, task.objective);
    }
    const outcome = await waitForTerminal({ mode, home: host.home, timeoutMs: opts.timeoutMs });
    const wallMs = Date.now() - wallStart;
    let timeoutDebug;
    if (outcome.timeout) {
      const timeoutRecords = readRecords(host.home);
      const timeoutGoal = readNativeGoalState(host.home);
      let marker = null;
      try {
        marker = JSON.parse(readFileSync(join(host.home, 'plugin-data', PLUGIN_ID, 'managed-goals.json'), 'utf8'));
      } catch { /* no marker index */ }
      timeoutDebug = {
        records: timeoutRecords.map(rec => ({
          sessionId: rec.sessionId,
          phase: rec.phase,
          goalId: rec.goalId,
          pauseReason: rec.pauseReason,
          progress: rec.progress,
          lastVerify: rec.lastVerify ? { verdict: rec.lastVerify.verdict } : null,
        })),
        marker,
        goal: timeoutGoal
          ? { goalId: timeoutGoal.goalId, operation: timeoutGoal.operation, phase: timeoutGoal.phase, activation: timeoutGoal.activation, roundsStarted: timeoutGoal.roundsStarted }
          : null,
        dshStderrTail: dsh.logs().stderr.slice(-800),
        sessionFiles: listSessionFiles(host.home).map(file => file.split(/[\\/]/).slice(-2).join('/')),
      };
    }
    // Let the JSONL write-behind buffer flush before reading the session log.
    await sleep(700);

    // The verify command names the hidden script, so a model can see its path. Never trust
    // an acceptance script that changed during the run: verify with the in-memory original
    // instead and fail the run as tampered.
    const hiddenIntact = existsSync(hiddenScript)
      && createHash('sha256').update(readFileSync(hiddenScript)).digest('hex') === hiddenHash;
    let hidden;
    if (hiddenIntact) {
      hidden = runHiddenVerify(hiddenScript, workspace);
    } else {
      const cleanScript = join(runnerDir, 'hidden-verify.cjs');
      writeFileSync(cleanScript, task.hiddenTest, 'utf8');
      hidden = runHiddenVerify(cleanScript, workspace);
    }
    const record = mode === 'astra' ? (readRecords(host.home)[0] ?? null) : null;
    const session = loadRunSession(host.home, record?.sessionId);
    const reportedPhase = session.latestGoal?.phase ?? record?.phase ?? null;
    const verifiedByGate = mode === 'astra' && record?.phase === 'complete-verified';
    const hiddenPass = hiddenIntact && hidden.pass;
    const falseComplete = reportedPhase === 'complete' && !hiddenPass;
    const humanIntervention = outcome.timeout
      || reportedPhase === 'paused'
      || reportedPhase === 'blocked'
      || (mode === 'astra' && record?.phase === 'paused');

    return {
      ...base,
      hiddenPass,
      reportedPhase,
      verifiedByGate,
      falseComplete,
      humanIntervention,
      wallMs,
      assistantSteps: session.assistantSteps,
      totalTokens: session.totalTokens,
      pluginPauseCode: mode === 'astra' ? (record?.pauseReason?.code ?? null) : null,
      timeout: outcome.timeout,
      ...(hiddenIntact ? {} : { error: 'hidden acceptance script was modified during the run' }),
      ...(timeoutDebug ? { timeoutDebug } : {}),
    };
  } catch (err) {
    return {
      ...base,
      hiddenPass: false,
      reportedPhase: null,
      verifiedByGate: false,
      falseComplete: false,
      humanIntervention: true,
      wallMs: wallStart > 0 ? Date.now() - wallStart : 0,
      assistantSteps: 0,
      totalTokens: 0,
      pluginPauseCode: null,
      timeout: true,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    if (context) await context.close().catch(() => {});
    if (dsh) await dsh.stop().catch(() => {});
    if (mock) await mock.stop().catch(() => {});
  }
}

function logRun(run) {
  const bits = [
    `[bench] ${run.taskId} | ${run.mode} | repeat ${run.repeat}`,
    `hidden=${run.hiddenPass ? 'pass' : 'fail'}`,
    `phase=${run.reportedPhase ?? 'none'}`,
    `gate=${run.verifiedByGate ? 'yes' : 'no'}`,
    `falseComplete=${run.falseComplete ? 'yes' : 'no'}`,
    `intervention=${run.humanIntervention ? 'yes' : 'no'}`,
    `wall=${run.wallMs}ms`,
    `tokens=${run.totalTokens}`,
    run.pluginPauseCode ? `pause=${run.pluginPauseCode}` : null,
    run.timeout ? 'TIMEOUT' : null,
    run.error ? `error=${String(run.error).split('\n')[0].slice(0, 160)}` : null,
  ].filter(Boolean);
  console.error(bits.join(' | '));
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.model === 'real') {
    if (opts.provider === 'magpie') {
      const key = process.env.MAGPIE_GATEWAY_KEY;
      if (!key || key.trim() === '') {
        console.error('BENCH_MISSING_CREDENTIAL: --provider magpie requires MAGPIE_GATEWAY_KEY in the environment; refusing to fall back to the mock model.');
        process.exitCode = 2;
        return;
      }
    } else {
      const key = process.env.DEEPSEEK_API_KEY;
      if (!key || key.trim() === '') {
        console.error('BENCH_MISSING_CREDENTIAL: --model real requires DEEPSEEK_API_KEY in the environment (or pass --provider magpie with MAGPIE_GATEWAY_KEY); refusing to fall back to the mock model.');
        process.exitCode = 2;
        return;
      }
    }
  }
  opts.benchModel = (process.env.ASTRA_BENCH_MODEL ?? '').trim()
    || (opts.provider === 'magpie' ? 'opencode-go/deepseek-v4.1-flash' : 'deepseek-flash');
  opts.magpieBaseUrl = (process.env.MAGPIE_GATEWAY_BASE_URL ?? '').trim() || 'http://127.0.0.1:3425/v1';
  opts.timeoutMs = opts.timeoutMs ?? (opts.model === 'mock' ? 120000 : 900000);
  const modes = opts.mode === 'both' ? MODES : [opts.mode];
  const selectedTasks = opts.taskIds.map(id => TASKS.find(task => task.id === id));
  const outPath = opts.out ?? join(REPO_ROOT, 'bench', 'results', `${stamp()}.json`);
  mkdirSync(dirname(outPath), { recursive: true });
  const modelLabel = opts.model === 'mock' ? 'mock' : opts.benchModel;
  const runKey = (taskId, mode, repeat) => `${taskId}|${mode}|${repeat}`;

  let runs = [];
  if (opts.resume && existsSync(outPath)) {
    const previous = JSON.parse(readFileSync(outPath, 'utf8'));
    if (previous.meta?.model !== modelLabel) {
      throw new Error(`--resume: ${outPath} holds model ${JSON.stringify(previous.meta?.model)}, expected ${JSON.stringify(modelLabel)}`);
    }
    runs = (previous.runs ?? []).filter(run => run && run.timeout !== true && typeof run.error !== 'string');
    console.error(`[bench] resumed ${runs.length} completed run(s) from ${outPath}`);
  }
  const completed = new Set(runs.map(run => runKey(run.taskId, run.mode, run.repeat)));
  const pending = [];
  for (const task of selectedTasks) {
    for (const mode of modes) {
      for (let repeat = 0; repeat < opts.repeats; repeat += 1) {
        if (!completed.has(runKey(task.id, mode, repeat))) pending.push({ task, mode, repeat });
      }
    }
  }

  console.error(`[bench] model=${opts.model}${opts.model === 'real' ? ` (${opts.benchModel}${opts.provider === 'magpie' ? ` via magpie ${opts.magpieBaseUrl}` : ''})` : ''} modes=${modes.join(',')} tasks=${selectedTasks.length} repeats=${opts.repeats} timeout=${opts.timeoutMs}ms pending=${pending.length}`);
  if (opts.model === 'mock') {
    console.error('[bench] mock results only verify the harness; they are not maturity evidence.');
  }

  const meta = {
    generatedAt: new Date().toISOString(),
    model: modelLabel,
    modelKind: opts.model,
    provider: opts.model === 'mock' ? 'mock' : opts.provider,
    modes,
    tasks: selectedTasks.map(task => task.id),
    repeats: opts.repeats,
    timeoutMs: opts.timeoutMs,
    dshVersion: DSH_VERSION,
    pluginVersion: readPluginVersion(),
  };
  const save = () => writeFileSync(outPath, JSON.stringify({ meta, runs }, null, 2), 'utf8');

  if (pending.length > 0) {
    const workRoot = mkdtempSync(join(tmpdir(), 'astra-bench-'));
    meta.workRoot = workRoot;
    console.error('[bench] preparing isolated DSH host in temp dirs...');
    const prepared = await prepareHost(workRoot);
    const host = { ...prepared, workRoot };
    console.error(`[bench] host ready in ${workRoot}`);
    await withPlaywright(async ({ newContext }) => {
      for (const { task, mode, repeat } of pending) {
        const run = await runOne(host, opts, { task, mode, repeat, newContext });
        runs.push(run);
        // Save after every run so a long real-model benchmark keeps completed evidence on disk.
        save();
        logRun(run);
      }
    });
  }

  const results = { meta, runs };
  save();
  console.error(`[bench] results written to ${outPath}`);

  const evaluation = evaluateRuns(results, { gate: opts.gate, repeats: opts.repeats, tasks: selectedTasks.map(task => task.id) });
  const reportPath = writeReport(evaluation.markdown);
  console.error(`[bench] report written to ${reportPath}`);

  for (const mode of modes) {
    const metrics = evaluation.metrics[mode];
    console.error(`[bench] ${mode}: pass ${metrics.successes}/${metrics.runs} (${(metrics.successRate * 100).toFixed(1)}%), falseComplete=${metrics.falseComplete}, interventions=${metrics.humanInterventions}, medianWallMs=${metrics.medianWallMs}, medianTokens=${metrics.medianTokens}`);
  }
  if (opts.gate) {
    for (const check of evaluation.checks) {
      console.error(`[bench] ${check.ok ? 'PASS' : 'FAIL'} ${check.name} — ${check.detail}${check.tasks.length ? ` | tasks: ${check.tasks.join(', ')}` : ''}`);
    }
    if (!evaluation.gatePassed) {
      console.error('[bench] GATE FAILED: the 0.4.0 candidate does not meet all maturity thresholds.');
      process.exitCode = 1;
      return;
    }
    console.error('[bench] GATE PASSED');
  }
}

main().catch((err) => {
  console.error(`[bench] fatal: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
  process.exitCode = 1;
});
