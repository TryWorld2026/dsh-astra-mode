#!/usr/bin/env node
// External task benchmark: runs 20 self-contained tasks in native goal mode and in
// astra mode against the real DSH Web Host (mock LLM for harness verification, or a
// real DeepSeek model), checks each workspace with a hidden acceptance test, and
// evaluates the maturity gate.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  DSH_VERSION,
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
  const opts = { model: 'real', mode: 'both', tasks: 'all', repeats: 2, out: null, gate: false, timeoutMs: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      i += 1;
      if (i >= argv.length) throw new Error(`missing value for ${arg}`);
      return argv[i];
    };
    if (arg === '--model') opts.model = value();
    else if (arg === '--mode') opts.mode = value();
    else if (arg === '--tasks') opts.tasks = value();
    else if (arg === '--repeats') opts.repeats = Number(value());
    else if (arg === '--out') opts.out = value();
    else if (arg === '--timeout-ms') opts.timeoutMs = Number(value());
    else if (arg === '--gate') opts.gate = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!['mock', 'real'].includes(opts.model)) throw new Error(`--model must be mock or real, got ${opts.model}`);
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
      writeProfileOverlay({ profileDir: host.profileDir, realModel: opts.benchModel, documentsDirectory });
    }

    const port = await getFreePort();
    dsh = await launchDsh({
      home: host.home,
      binPath: host.dsh.binPath,
      binDir: host.dsh.binDir,
      port,
      env: opts.model === 'mock' ? { MOCK_API_KEY: 'dummy' } : {},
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
    // Let the JSONL write-behind buffer flush before reading the session log.
    await sleep(700);

    const hidden = runHiddenVerify(hiddenScript, workspace);
    const record = mode === 'astra' ? (readRecords(host.home)[0] ?? null) : null;
    const session = loadRunSession(host.home, record?.sessionId);
    const reportedPhase = session.latestGoal?.phase ?? record?.phase ?? null;
    const verifiedByGate = mode === 'astra' && record?.phase === 'complete-verified';
    const falseComplete = reportedPhase === 'complete' && !hidden.pass;
    const humanIntervention = outcome.timeout
      || reportedPhase === 'paused'
      || reportedPhase === 'blocked'
      || (mode === 'astra' && record?.phase === 'paused');

    return {
      ...base,
      hiddenPass: hidden.pass,
      reportedPhase,
      verifiedByGate,
      falseComplete,
      humanIntervention,
      wallMs,
      assistantSteps: session.assistantSteps,
      totalTokens: session.totalTokens,
      pluginPauseCode: mode === 'astra' ? (record?.pauseReason?.code ?? null) : null,
      timeout: outcome.timeout,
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
    const key = process.env.DEEPSEEK_API_KEY;
    if (!key || key.trim() === '') {
      console.error('BENCH_MISSING_CREDENTIAL: --model real requires DEEPSEEK_API_KEY in the environment; refusing to fall back to the mock model.');
      process.exitCode = 2;
      return;
    }
  }
  opts.benchModel = (process.env.ASTRA_BENCH_MODEL ?? '').trim() || 'deepseek-flash';
  opts.timeoutMs = opts.timeoutMs ?? (opts.model === 'mock' ? 120000 : 900000);
  const modes = opts.mode === 'both' ? MODES : [opts.mode];
  const selectedTasks = opts.taskIds.map(id => TASKS.find(task => task.id === id));
  const outPath = opts.out ?? join(REPO_ROOT, 'bench', 'results', `${stamp()}.json`);
  mkdirSync(dirname(outPath), { recursive: true });

  console.error(`[bench] model=${opts.model}${opts.model === 'real' ? ` (${opts.benchModel})` : ''} modes=${modes.join(',')} tasks=${selectedTasks.length} repeats=${opts.repeats} timeout=${opts.timeoutMs}ms`);
  if (opts.model === 'mock') {
    console.error('[bench] mock results only verify the harness; they are not maturity evidence.');
  }

  const workRoot = mkdtempSync(join(tmpdir(), 'astra-bench-'));
  console.error('[bench] preparing isolated DSH host in temp dirs...');
  const prepared = await prepareHost(workRoot);
  const host = { ...prepared, workRoot };
  console.error(`[bench] host ready in ${workRoot}`);

  const runs = [];
  await withPlaywright(async ({ newContext }) => {
    for (const task of selectedTasks) {
      for (const mode of modes) {
        for (let repeat = 0; repeat < opts.repeats; repeat += 1) {
          const run = await runOne(host, opts, { task, mode, repeat, newContext });
          runs.push(run);
          logRun(run);
        }
      }
    }
  });

  const results = {
    meta: {
      generatedAt: new Date().toISOString(),
      model: opts.model === 'mock' ? 'mock' : opts.benchModel,
      modelKind: opts.model,
      modes,
      tasks: selectedTasks.map(task => task.id),
      repeats: opts.repeats,
      timeoutMs: opts.timeoutMs,
      dshVersion: DSH_VERSION,
      pluginVersion: readPluginVersion(),
      workRoot,
    },
    runs,
  };
  writeFileSync(outPath, JSON.stringify(results, null, 2), 'utf8');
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
