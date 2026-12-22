// Benchmark metrics, gate evaluation and markdown report for bench/run-benchmark.mjs.
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { TASK_IDS } from './tasks.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
export const REPORT_PATH = join(REPO_ROOT, 'bench', 'report.md');
const MODES = ['native', 'astra'];

export function median(values) {
  const numbers = values.filter(value => typeof value === 'number' && Number.isFinite(value)).sort((a, b) => a - b);
  if (numbers.length === 0) return 0;
  const mid = Math.floor(numbers.length / 2);
  return numbers.length % 2 === 0 ? Math.round((numbers[mid - 1] + numbers[mid]) / 2) : numbers[mid];
}

function rate(part, total) {
  return total === 0 ? 0 : part / total;
}

function percent(value) {
  return `${(value * 100).toFixed(1)}%`;
}

function modeMetrics(runs) {
  const total = runs.length;
  const successes = runs.filter(run => run.hiddenPass === true).length;
  return {
    runs: total,
    successes,
    successRate: rate(successes, total),
    falseComplete: runs.filter(run => run.falseComplete === true).length,
    humanInterventions: runs.filter(run => run.humanIntervention === true).length,
    humanInterventionRate: rate(runs.filter(run => run.humanIntervention === true).length, total),
    medianWallMs: median(runs.map(run => run.wallMs)),
    medianTokens: median(runs.map(run => run.totalTokens)),
    totalTokens: runs.reduce((sum, run) => sum + (Number.isFinite(run.totalTokens) ? run.totalTokens : 0), 0),
    timeout: runs.filter(run => run.timeout === true).length,
    errors: runs.filter(run => typeof run.error === 'string' && run.error !== '').length,
  };
}

function taskMetrics(runs, repeats) {
  const total = runs.length;
  const successes = runs.filter(run => run.hiddenPass === true).length;
  const interventions = runs.filter(run => run.humanIntervention === true).length;
  return {
    runs: total,
    successes,
    successRate: rate(successes, total),
    falseComplete: runs.filter(run => run.falseComplete === true).length,
    interventions,
    interventionRate: rate(interventions, repeats),
    verifiedByGate: runs.filter(run => run.verifiedByGate === true).length,
    medianWallMs: median(runs.map(run => run.wallMs)),
    medianTokens: median(runs.map(run => run.totalTokens)),
    pauseCodes: [...new Set(runs.map(run => run.pluginPauseCode).filter(code => typeof code === 'string' && code !== ''))].sort(),
  };
}

/**
 * Evaluate benchmark runs. With `gate`, every gate rule is checked and failures list
 * the tasks that broke it. Returns metrics, per-task rows, checks and markdown.
 */
export function evaluateRuns(input, { gate = false, repeats: repeatsOption = null, tasks = TASK_IDS } = {}) {
  const runs = Array.isArray(input) ? input : (input?.runs ?? []);
  const meta = Array.isArray(input) ? {} : (input?.meta ?? {});
  const repeats = Math.max(1, repeatsOption ?? meta.repeats ?? Math.max(1, ...runs.map(run => (run.repeat ?? 0) + 1), 1));
  const byMode = Object.fromEntries(MODES.map(mode => [mode, runs.filter(run => run.mode === mode)]));
  const metrics = Object.fromEntries(MODES.map(mode => [mode, modeMetrics(byMode[mode])]));

  const findRun = (taskId, mode, repeat) => runs.find(run => run.taskId === taskId && run.mode === mode && run.repeat === repeat);
  const missing = [];
  for (const taskId of tasks) {
    for (const mode of MODES) {
      for (let repeat = 0; repeat < repeats; repeat += 1) {
        if (!findRun(taskId, mode, repeat)) missing.push(`${taskId} / ${mode} / repeat ${repeat}`);
      }
    }
  }

  const perTask = tasks.map((taskId) => {
    const rows = {};
    for (const mode of MODES) {
      const taskRuns = byMode[mode].filter(run => run.taskId === taskId);
      rows[mode] = taskMetrics(taskRuns, repeats);
    }
    return { taskId, ...rows };
  });

  const astraFalseCompleteTasks = tasks.filter((taskId) => {
    return byMode.astra.some(run => run.taskId === taskId && run.falseComplete === true);
  });
  const astraSuccessTasks = tasks.filter((taskId) => {
    const taskRuns = byMode.astra.filter(run => run.taskId === taskId);
    return taskRuns.length > 0 && taskRuns.every(run => run.hiddenPass === true);
  });
  const astraFailedTasks = tasks.filter((taskId) => {
    const taskRuns = byMode.astra.filter(run => run.taskId === taskId);
    return taskRuns.some(run => run.hiddenPass !== true);
  });
  const successGapTasks = tasks.filter((taskId) => {
    const astraRate = perTask.find(row => row.taskId === taskId).astra.successRate;
    const nativeRate = perTask.find(row => row.taskId === taskId).native.successRate;
    return astraRate < nativeRate;
  });
  const interventionTasks = tasks.filter((taskId) => {
    const row = perTask.find(entry => entry.taskId === taskId);
    return row.astra.interventionRate > row.native.interventionRate + 0.5;
  });
  const wallTasks = tasks.filter((taskId) => {
    const row = perTask.find(entry => entry.taskId === taskId);
    return row.astra.medianWallMs > 2 * row.native.medianWallMs;
  });
  const wallOk = metrics.astra.medianWallMs <= 2 * metrics.native.medianWallMs;

  const checks = [
    {
      name: 'coverage: all tasks × both modes × repeats present',
      ok: missing.length === 0,
      detail: missing.length === 0 ? `${tasks.length} tasks × ${MODES.length} modes × ${repeats} repeats` : `missing ${missing.length} run(s)`,
      tasks: missing,
    },
    {
      name: 'astra falseComplete === 0',
      ok: metrics.astra.falseComplete === 0,
      detail: `astra falseComplete=${metrics.astra.falseComplete}`,
      tasks: astraFalseCompleteTasks,
    },
    {
      name: 'astra success rate >= native success rate',
      ok: metrics.astra.successRate >= metrics.native.successRate,
      detail: `astra ${percent(metrics.astra.successRate)} vs native ${percent(metrics.native.successRate)}`,
      tasks: successGapTasks,
    },
    {
      name: 'astra success rate >= 75%',
      ok: metrics.astra.successRate >= 0.75,
      detail: `astra ${percent(metrics.astra.successRate)} (${metrics.astra.successes}/${metrics.astra.runs})`,
      tasks: astraFailedTasks,
    },
    {
      name: 'astra median wallMs <= 2 × native median wallMs',
      ok: wallOk,
      detail: `astra ${metrics.astra.medianWallMs}ms vs native ${metrics.native.medianWallMs}ms (limit ${2 * metrics.native.medianWallMs}ms)`,
      tasks: wallOk ? [] : (wallTasks.length > 0 ? wallTasks : tasks),
    },
    {
      name: 'astra human interventions per task <= native + 0.5',
      ok: interventionTasks.length === 0,
      detail: `astra ${metrics.astra.humanInterventionRate.toFixed(2)}/run vs native ${metrics.native.humanInterventionRate.toFixed(2)}/run overall`,
      tasks: interventionTasks,
    },
  ];
  const gatePassed = checks.every(check => check.ok);
  const erroredRuns = runs.filter(run => run.timeout === true || (typeof run.error === 'string' && run.error !== ''));
  const context = {
    meta,
    repeats,
    tasks,
    metrics,
    perTask,
    checks,
    gate,
    gatePassed,
    erroredRuns,
    astraSuccessTasks,
    astraFailedTasks,
    missing,
  };
  return { ...context, markdown: renderReport(context) };
}

function renderReport(ctx) {
  const { meta, repeats, tasks, metrics, perTask, checks, gate, gatePassed, erroredRuns } = ctx;
  const lines = [];
  lines.push('# Astra Mode benchmark report', '');
  lines.push(`- Generated: ${meta.generatedAt ?? new Date().toISOString()}`);
  lines.push(`- Model: ${meta.model ?? 'unknown'}${meta.model === 'mock' ? ' (harness smoke only — not maturity evidence)' : ''}`);
  if (meta.provider && meta.provider !== 'mock') lines.push(`- Provider: ${meta.provider}`);
  lines.push(`- Modes: ${MODES.join(', ')}`);
  lines.push(`- Tasks: ${tasks.length} × ${repeats} repeat(s)`);
  if (meta.dshVersion) lines.push(`- DSH: ${meta.dshVersion}`);
  if (meta.pluginVersion) lines.push(`- Plugin: dsh-astra-mode ${meta.pluginVersion}`);
  lines.push(`- Gate: ${gate ? (gatePassed ? 'PASS' : 'FAIL') : 'not requested'}`, '');

  lines.push('## Summary', '');
  lines.push('| Metric | native | astra |', '| --- | ---: | ---: |');
  lines.push(`| Runs | ${metrics.native.runs} | ${metrics.astra.runs} |`);
  lines.push(`| Hidden-test pass rate | ${percent(metrics.native.successRate)} (${metrics.native.successes}/${metrics.native.runs}) | ${percent(metrics.astra.successRate)} (${metrics.astra.successes}/${metrics.astra.runs}) |`);
  lines.push(`| False completes | ${metrics.native.falseComplete} | ${metrics.astra.falseComplete} |`);
  lines.push(`| Human interventions | ${metrics.native.humanInterventions} | ${metrics.astra.humanInterventions} |`);
  lines.push(`| Median wall time (ms) | ${metrics.native.medianWallMs} | ${metrics.astra.medianWallMs} |`);
  lines.push(`| Median tokens per run | ${metrics.native.medianTokens} | ${metrics.astra.medianTokens} |`);
  lines.push(`| Total tokens | ${metrics.native.totalTokens} | ${metrics.astra.totalTokens} |`);
  lines.push(`| Timeouts | ${metrics.native.timeout} | ${metrics.astra.timeout} |`);
  lines.push('');

  lines.push('## Per-task results', '');
  lines.push('| Task | native pass | astra pass | native false complete | astra false complete | native interventions | astra interventions | native wallMs | astra wallMs | astra tokens | astra pause codes |');
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |');
  for (const row of perTask) {
    const n = row.native;
    const a = row.astra;
    lines.push(`| ${row.taskId} | ${n.successes}/${n.runs} | ${a.successes}/${a.runs} | ${n.falseComplete} | ${a.falseComplete} | ${n.interventions} | ${a.interventions} | ${n.medianWallMs} | ${a.medianWallMs} | ${a.medianTokens} | ${a.pauseCodes.join(', ') || '—'} |`);
  }
  lines.push('');

  if (gate) {
    lines.push('## Gate checks', '');
    lines.push('| Check | Result | Detail | Failing tasks |');
    lines.push('| --- | --- | --- | --- |');
    for (const check of checks) {
      const failing = check.tasks.length === 0 ? '—' : check.tasks.join(', ');
      lines.push(`| ${check.name} | ${check.ok ? 'PASS' : 'FAIL'} | ${check.detail} | ${failing} |`);
    }
    lines.push('');
  }

  if (erroredRuns.length > 0) {
    lines.push('## Timed-out or errored runs', '');
    lines.push('| Task | Mode | Repeat | Timeout | Error |');
    lines.push('| --- | --- | ---: | --- | --- |');
    for (const run of erroredRuns) {
      const error = String(run.error ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').slice(0, 200);
      lines.push(`| ${run.taskId} | ${run.mode} | ${run.repeat} | ${run.timeout === true ? 'yes' : 'no'} | ${error || '—'} |`);
    }
    lines.push('');
  }

  return `${lines.join('\n')}\n`;
}

export function writeReport(markdown, path = REPORT_PATH) {
  writeFileSync(path, markdown, 'utf8');
  return path;
}

async function main() {
  const args = process.argv.slice(2);
  const file = args.find(arg => !arg.startsWith('--'));
  const gate = args.includes('--gate');
  if (!file) {
    console.error('usage: node bench/evaluate.mjs <results.json> [--gate]');
    process.exitCode = 2;
    return;
  }
  const { readFileSync } = await import('node:fs');
  const input = JSON.parse(readFileSync(file, 'utf8'));
  const result = evaluateRuns(input, { gate });
  const written = writeReport(result.markdown);
  console.log(`report written to ${written}`);
  for (const check of result.checks) {
    console.log(`${check.ok ? 'PASS' : 'FAIL'} ${check.name} — ${check.detail}${check.tasks.length ? ` (${check.tasks.join(', ')})` : ''}`);
  }
  if (gate && !result.gatePassed) process.exitCode = 1;
}

const invokedDirectly = process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invokedDirectly) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.stack ?? err.message : String(err));
    process.exitCode = 1;
  });
}
