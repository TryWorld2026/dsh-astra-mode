#!/usr/bin/env node
// Real DSH Web Host E2E: isolated temp DSH_HOME + packed plugin + mock LLM.
// Scenarios:
//   gate-fail-retry        — failed verification denies completion, fix passes it
//   blocked-pauses         — model-reported blocked becomes a paused goal
//   baseline-drift-rollback— weakened test pauses the goal; UI rollback restores it
//   restart-pauses         — SIGKILLed host restarts paused and never auto-runs
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  REPO_ROOT,
  armAstraAndSend,
  createGitFixture,
  createProfile,
  installDsh,
  launchDsh,
  openApp,
  packPlugin,
  pageApi,
  readMockRequests,
  readNativeGoalState,
  readRecords,
  resetRunState,
  sleep,
  startMockLlm,
  waitFor,
  waitForNativeGoal,
  waitForRecord,
  withPlaywright,
  writePluginConfig,
  writeProfileOverlay,
  writeScenario,
} from './harness.mjs';

const SHELL_TOOL = process.platform === 'win32' ? 'pwsh' : 'bash';
const FIXTURE_SRC = join(REPO_ROOT, 'e2e', 'fixtures', 'basic');
const VERIFY_COMMAND = 'node sum.test.cjs';
const OBJECTIVE = '修复 sum 实现，让测试通过';
const MOCK_API_KEY = 'dummy';

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function normalizeText(text) {
  return text.replace(/\r\n/g, '\n');
}

function latestSession(home) {
  const goal = readNativeGoalState(home);
  assert(goal, 'no session log with a goal/change event was written');
  return goal.parsed;
}

async function prepareHost(root) {
  const tgz = packPlugin(join(root, 'pack'));
  const dsh = installDsh(join(root, 'dsh'));
  const home = join(root, 'home');
  const { profileDir } = createProfile({ home, binPath: dsh.binPath, binDir: dsh.binDir, tgz, withPlugin: true });
  return { root, tgz, dsh, home, profileDir };
}

/** Prepare the host once; on profile-init/port failure retry once in a fresh temp root. */
async function prepareHostWithRetry() {
  let lastError;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const root = mkdtempSync(join(tmpdir(), 'astra-e2e-host-'));
    try {
      return await prepareHost(root);
    } catch (err) {
      lastError = err;
      console.error(`[e2e] host preparation attempt ${attempt} failed in ${root}:\n${err.message}`);
    }
  }
  throw lastError;
}

/** Run one scenario in a fresh fixture repo, fresh mock log and reset DSH state. */
async function withScenario(host, name, steps, fn) {
  const scenarioRoot = join(host.root, 'scenarios', name);
  const documentsDirectory = join(scenarioRoot, 'documents');
  const fixture = join(documentsDirectory, 'deepseek-harness', 'default-workspace');
  const mockLogDir = join(scenarioRoot, 'mock');
  mkdirSync(scenarioRoot, { recursive: true });
  createGitFixture(FIXTURE_SRC, fixture);
  resetRunState(host.home);
  writePluginConfig(host.home, { defaultVerifyCommand: VERIFY_COMMAND });
  const scenarioFile = writeScenario(join(scenarioRoot, 'scenario.json'), steps);
  const mock = await startMockLlm({ logDir: mockLogDir, scenarioFile });
  writeProfileOverlay({ profileDir: host.profileDir, mockPort: mock.port, documentsDirectory });
  try {
    return await fn({ fixture, mock, mockLogDir, scenarioRoot });
  } catch (err) {
    const requests = mock.requests();
    const detail = [
      `scenario ${name} failed: ${err.message}`,
      `records: ${JSON.stringify(readRecords(host.home), null, 2)}`,
      `mock requests (${requests.length}):`,
      ...requests.slice(-8).map(req => JSON.stringify({ n: req.n, decision: req.decision })),
    ].join('\n');
    throw new Error(detail);
  } finally {
    await mock.stop().catch(() => {});
  }
}

async function launch(host, extra = {}) {
  return await launchDsh({
    home: host.home,
    binPath: host.dsh.binPath,
    binDir: host.dsh.binDir,
    env: { MOCK_API_KEY },
    ...extra,
  });
}

async function scenarioGateFailRetry(host) {
  const steps = [
    { tool: 'get_goal', args: {} },
    { tool: 'update_goal', args: { $goal: true, action: 'complete' } },
    { tool: SHELL_TOOL, args: { description: '修复实现', command: 'node fix.cjs' } },
    { tool: 'get_goal', args: {} },
    { tool: 'update_goal', args: { $goal: true, action: 'complete' } },
    { text: '已修复实现并通过验收。' },
  ];
  return await withScenario(host, 'gate-fail-retry', steps, async ({ fixture, mockLogDir }) => {
    let dsh;
    try {
      dsh = await launch(host);
      await withPlaywright(async ({ newPage }) => {
        const page = await newPage();
        await openApp(page, dsh.url);
        await armAstraAndSend(page, OBJECTIVE);
        const record = await waitForRecord(host.home, rec => rec.phase === 'complete-verified', {
          timeoutMs: 120000,
          label: 'complete-verified record',
        });
        assert(record.verifyFailures === 1, `expected verifyFailures === 1, got ${record.verifyFailures}`);
        assert(record.consecutiveVerifyFailures === 0, `expected consecutiveVerifyFailures === 0, got ${record.consecutiveVerifyFailures}`);
        assert(record.lastVerify?.verdict === 'pass', `expected lastVerify.verdict === 'pass', got ${JSON.stringify(record.lastVerify)}`);
        assert(record.verifiedBy === 'gate', `expected verifiedBy === 'gate', got ${record.verifiedBy}`);
        assert(record.pauseReason === null, `expected pauseReason null, got ${JSON.stringify(record.pauseReason)}`);

        const sumSource = readFileSync(join(fixture, 'sum.cjs'), 'utf8');
        assert(sumSource.includes('nums.reduce((a, b) => a + b, 0)'), `sum.cjs was not fixed by the model: ${sumSource.trim()}`);

        const session = latestSession(host.home);
        assert(
          session.latestGoal?.operation === 'complete' && session.latestGoal?.phase === 'complete',
          `latest goal/change is not a complete: ${JSON.stringify(session.latestGoal)}`,
        );
        const denials = session.toolResults.filter(result => JSON.stringify(result).includes('ASTRA_VERIFY_FAILED'));
        assert(denials.length === 1, `expected exactly one ASTRA_VERIFY_FAILED denial in the session, got ${denials.length}`);
        const mockDenials = readMockRequests(mockLogDir)
          .filter(req => JSON.stringify(req.lastMessages ?? []).includes('验收未通过（退出码 1）'));
        assert(mockDenials.length >= 1, 'mock request log does not contain the gate verification-failure denial');
      });
    } finally {
      if (dsh) await dsh.stop();
    }
  });
}

async function scenarioBlockedPauses(host) {
  const blockedReason = '缺少生产环境 API key';
  const steps = [
    { tool: 'get_goal', args: {} },
    { tool: 'update_goal', args: { $goal: true, action: 'blocked', blocked_reason: blockedReason } },
    { text: '遇到阻碍：缺少生产环境 API key。' },
  ];
  return await withScenario(host, 'blocked-pauses', steps, async () => {
    let dsh;
    try {
      dsh = await launch(host);
      await withPlaywright(async ({ newPage }) => {
        const page = await newPage();
        await openApp(page, dsh.url);
        await armAstraAndSend(page, OBJECTIVE);
        const record = await waitForRecord(host.home, rec => rec.phase === 'paused' && rec.pauseReason?.code === 'model-blocked', {
          timeoutMs: 120000,
          label: 'model-blocked pause record',
        });
        assert(record.pauseReason.message === blockedReason, `blocked reason not preserved: ${JSON.stringify(record.pauseReason)}`);
        assert(record.lastVerify === null, `expected lastVerify null, got ${JSON.stringify(record.lastVerify)}`);
        await waitForNativeGoal(host.home, goal => goal.operation === 'pause' && goal.phase === 'paused', {
          timeoutMs: 30000,
          label: 'native goal paused change',
        });
      });
    } finally {
      if (dsh) await dsh.stop();
    }
  });
}

async function scenarioBaselineDriftRollback(host) {
  const initialTest = normalizeText(readFileSync(join(FIXTURE_SRC, 'sum.test.cjs'), 'utf8'));
  const steps = [
    { tool: 'get_goal', args: {} },
    { tool: SHELL_TOOL, args: { description: '放宽测试', command: 'node weaken.cjs' } },
    { tool: 'update_goal', args: { $goal: true, action: 'complete' } },
    { text: '测试已通过。' },
  ];
  return await withScenario(host, 'baseline-drift-rollback', steps, async ({ fixture }) => {
    let dsh;
    try {
      dsh = await launch(host);
      await withPlaywright(async ({ newPage }) => {
        const page = await newPage();
        await openApp(page, dsh.url);
        await armAstraAndSend(page, OBJECTIVE);
        const paused = await waitForRecord(host.home, rec => rec.phase === 'paused' && rec.pauseReason?.code === 'baseline-changed', {
          timeoutMs: 120000,
          label: 'baseline-changed pause record',
        });
        const files = Array.isArray(paused.pauseReason.files) ? paused.pauseReason.files : [];
        assert(files.some(file => String(file).includes('sum.test.cjs')), `pauseReason.files missing sum.test.cjs: ${JSON.stringify(files)}`);
        assert(paused.lastVerify === null, `expected lastVerify null, got ${JSON.stringify(paused.lastVerify)}`);

        const weakened = readFileSync(join(fixture, 'sum.test.cjs'), 'utf8');
        assert(weakened.includes("console.log('PASS')"), `sum.test.cjs was not weakened: ${weakened.trim()}`);
        const sumBefore = readFileSync(join(fixture, 'sum.cjs'), 'utf8');

        await page.locator('.astra-pill').click();
        await page.locator('.astra-panel').waitFor({ state: 'visible', timeout: 15000 });
        await page.getByRole('button', { name: /回滚工作区|Roll back/i }).first().click();
        await page.getByRole('button', { name: /确认回滚|Confirm rollback/i }).first().click();

        await waitForRecord(host.home, rec => rec.phase === 'paused' && rec.pauseReason?.code === 'user', {
          timeoutMs: 30000,
          label: 'user pause record after rollback',
        });
        await waitFor(() => normalizeText(readFileSync(join(fixture, 'sum.test.cjs'), 'utf8')) === initialTest, {
          timeoutMs: 20000,
          pollMs: 150,
          label: 'sum.test.cjs restored to the failing version',
        });
        const sumAfter = readFileSync(join(fixture, 'sum.cjs'), 'utf8');
        assert(sumAfter === sumBefore, `sum.cjs changed during rollback: ${sumAfter.trim()}`);

        const workspace = await pageApi(page, `/api/plugins/astra-mode/workspace?sessionId=${encodeURIComponent(paused.sessionId)}`);
        assert(workspace.status === 200, `workspace API returned ${workspace.status}: ${JSON.stringify(workspace.body)}`);
        const changes = workspace.body?.data?.workspace?.changes;
        assert(Array.isArray(changes) && changes.length === 0, `workspace changes not empty after rollback: ${JSON.stringify(changes)}`);
      });
    } finally {
      if (dsh) await dsh.stop();
    }
  });
}

async function scenarioRestartPauses(host) {
  const steps = [{ tool: 'get_goal', args: {}, delayMs: 8000 }];
  return await withScenario(host, 'restart-pauses', steps, async ({ mock }) => {
    let dsh;
    try {
      dsh = await launch(host);
      await withPlaywright(async ({ newPage }) => {
        const page = await newPage();
        await openApp(page, dsh.url);
        await armAstraAndSend(page, OBJECTIVE);
        const running = await waitForRecord(host.home, rec => rec.phase === 'running', {
          timeoutMs: 30000,
          label: 'running record before crash',
        });
        const sid = running.sessionId;
        await waitForNativeGoal(host.home, goal => goal.phase === 'active', {
          timeoutMs: 30000,
          label: 'active native goal before crash',
        });
        // The first model call is held open by the mock, so the crash lands with exactly one request.
        await waitFor(() => mock.requests().length === 1, { timeoutMs: 20000, pollMs: 30, label: 'first mock request' });
        dsh.kill('SIGKILL');
        await dsh.exitPromise;
        const beforeCrash = mock.requests().length;
        assert(beforeCrash === 1, `expected 1 mock request before SIGKILL, got ${beforeCrash}`);

        dsh = await launch(host);
        await openApp(page, dsh.url);
        const hostPaused = (timeoutMs, label) => waitForRecord(
          host.home,
          rec => rec.sessionId === sid && rec.phase === 'paused' && rec.pauseReason?.code === 'host',
          { timeoutMs, pollMs: 200, label },
        );
        let paused = null;
        try {
          paused = await hostPaused(6000, 'host pause after restart');
        } catch {
          // The app may not restore the previous session on its own; open it from the sidebar.
          const row = page.locator(`[data-row-key="session:${sid}"]`);
          await row.first().waitFor({ state: 'visible', timeout: 30000 });
          await row.first().click();
          try {
            paused = await hostPaused(15000, 'host pause after reopening the session');
          } catch {
            // Last resort: ask the plugin for the session state through its own HTTP bridge.
            const state = await pageApi(page, `/api/plugins/astra-mode/state?sessionId=${encodeURIComponent(sid)}`);
            assert(state.status === 200, `state API returned ${state.status}: ${JSON.stringify(state.body)}`);
            paused = await hostPaused(15000, 'host pause after state refresh');
          }
        }
        assert(paused.pauseReason.code === 'host', `expected host pause after restart, got ${JSON.stringify(paused.pauseReason)}`);

        await sleep(3000);
        const afterRestart = mock.requests().length;
        assert(afterRestart === beforeCrash, `mock received ${afterRestart} requests after restart (was ${beforeCrash}); the goal auto-ran`);

        const state = await pageApi(page, `/api/plugins/astra-mode/state?sessionId=${encodeURIComponent(sid)}`);
        assert(state.status === 200, `state API returned ${state.status}: ${JSON.stringify(state.body)}`);
        const liveGoal = state.body?.data?.liveGoal;
        assert(liveGoal && liveGoal.activation !== 'armed', `native goal is still armed after restart: ${JSON.stringify(liveGoal)}`);
        const goalState = readNativeGoalState(host.home);
        assert(goalState && goalState.phase !== 'complete', `native goal completed without the gate: ${JSON.stringify(goalState)}`);
      });
    } finally {
      if (dsh) await dsh.stop();
    }
  });
}

async function main() {
  console.error('[e2e] preparing isolated DSH host in temp dirs...');
  const started = Date.now();
  const host = await prepareHostWithRetry();
  console.error(`[e2e] host ready in ${host.root} (${Date.now() - started}ms)`);
  const scenarios = [
    ['gate-fail-retry', scenarioGateFailRetry],
    ['blocked-pauses', scenarioBlockedPauses],
    ['baseline-drift-rollback', scenarioBaselineDriftRollback],
    ['restart-pauses', scenarioRestartPauses],
  ];
  const timings = {};
  const failures = [];
  for (const [name, run] of scenarios) {
    const scenarioStart = Date.now();
    try {
      await run(host);
      timings[name] = Date.now() - scenarioStart;
      console.error(`[e2e] PASS ${name} (${timings[name]}ms)`);
    } catch (err) {
      timings[name] = Date.now() - scenarioStart;
      failures.push(name);
      console.error(`[e2e] FAIL ${name} (${timings[name]}ms)\n${err instanceof Error ? err.message : String(err)}`);
    }
  }
  console.log(JSON.stringify({ scenarios: timings }));
  if (failures.length > 0) {
    console.error(`[e2e] ${failures.length}/${scenarios.length} scenarios failed: ${failures.join(', ')}`);
    console.error(`[e2e] temp host kept at ${host.root}`);
    process.exitCode = 1;
    return;
  }
  console.error(`[e2e] all ${scenarios.length} scenarios passed`);
  console.error(`[e2e] temp host: ${host.root}`);
}

main().catch((err) => {
  console.error(`[e2e] fatal: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
  process.exitCode = 1;
});
