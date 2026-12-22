# dsh-astra-mode · Astra-style persistent mode for DeepSeek Harness

[![npm](https://img.shields.io/npm/v/dsh-astra-mode.svg)](https://www.npmjs.com/package/dsh-astra-mode)
[![CI](https://github.com/TryWorld2026/dsh-astra-mode/actions/workflows/ci.yml/badge.svg)](https://github.com/TryWorld2026/dsh-astra-mode/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

> An **∞ button**, a **machine-run acceptance gate**, and **brakes** on top of DSH's native goal loop.
> It does not run a second loop or touch model/effort controls: goal phase and rounds always come from DSH.

> **0.4.0 status (experimental / personal-use tool, no real-user validation yet)**: it is an acceptance gate for unattended DSH goal runs. It does not make the model stronger and does not claim parity with any closed "persistent mode". Real-model benchmark (20 synthetic tasks x native/astra x 2 repeats = 80 runs, `opencode-go/deepseek-v4.1-flash` via DSH 0.3.0-rc.4): astra passed 40/40 hidden acceptance tests with 0 false completes; native passed 39/40 with 1 false complete; all 6 gate checks passed. Small sample, one model and one host version — see `bench/report.md` and Limitations.

[中文 README](./README.md)

![Real DSH Desktop 0.2.1 run: the model fixed the cube function, acceptance exited 0 in 754 ms with 0 failures](docs/screenshots/verified-panel.png)

> Real 0.2.1 run (DSH Desktop 0.3.0-rc.4 · Windows · DeepSeek V4.1 Flash · OpenCode Go; navigation sidebar cropped out): one click on ∞, then an ordinary message in the composer. The model fixed `.e2e-real/demo/cube.cjs` and requested completion; the gate actually ran `node .e2e-real/demo/verify.cjs`, exited 0 in 754 ms with 0 failures. See the [other screenshot](docs/screenshots/one-click-pending.png) for the quieter Ready state with the panel closed.

▶ **[Watch the 30-second demo](docs/assets/demo.mp4)** (1280×720, silent, downloadable or embeddable) · 🌐 **[Landing page](https://TryWorld2026.github.io/dsh-astra-mode/)** (install, mechanics, real run and limits)

[![30-second demo poster: the model edits code, the gate checks the result](docs/assets/demo-poster.png)](docs/assets/demo.mp4)

## What it fixes

DSH 0.3's native goal mode already continues a goal round after round. Two things are left to the caller: automated acceptance and budget/stall control. In practice:

- the model calls `update_goal(action="complete")` and its own claim ends the goal;
- it rereads files for round after round with nobody stopping it;
- there is no obvious "enter persistent mode" switch and no visible elapsed time.

`dsh-astra-mode` leaves DSH's goal driver alone and adds three things around it:

| Capability | How |
| --- | --- |
| **∞ switch** | Click the `∞ Persistent` pill to get ready, then just type your task in the normal composer and send it. That message becomes the native DSH goal objective; there is no popup to fill in first |
| **Acceptance gate** | Intercepts the model's `update_goal(complete)` tool call, runs your command (e.g. `npm test`) in the session working directory, and lets completion through only on exit code 0. On failure the model receives a tool error with exit code, duration and output tail and keeps working |
| **Brakes** | Wall-clock limit pauses the goal automatically; N consecutive rounds with no successful write-tool call count as stalling and pause it too. Only you can resume |

Completion is decided by your test, not by the model.

Additional guarantees in 0.4.0:

- **A model-reported block no longer silently ends a goal**: `update_goal(blocked)` is turned into a native pause (`model-blocked`); you decide whether to resume, force-complete or clear.
- **Frozen verification baseline**: arming or resuming records the verify command, workdir, git HEAD and sha256 of protected tests/fixtures/config/scripts. Weakening them before completion is denied and paused (`baseline-changed`); records without a baseline pause as `baseline-missing`; Resume refreezes against the current files.
- **Workspace snapshot and one-click rollback**: non-invasive git snapshot (your index/refs/stash untouched); the panel lists changed files against the snapshot and can roll back (pausing a running goal first).
- **Fail-closed records**: primary record + `.bak` + `session -> goalId` ownership index; if both copies are unreadable or the record is gone, completion is denied and any still-armed native goal is paused.
- **Plugin dispose / disable / host crash**: every still active+armed managed goal is paused; nothing auto-resumes after a restart.

## Install

Requires DSH `>= 0.3.0-rc.1 < 0.4.0` with the web or desktop profile.

```bash
# Web/CLI profile: install from npm
dsh plugin --profile web add dsh-astra-mode

# Web/CLI profile: from a local tarball (offline/development)
npm pack
dsh plugin --profile web add ./dsh-astra-mode-0.4.0.tgz

# DSH Desktop: open Plugins → Add plugin, enter dsh-astra-mode, a Git repo URL or a local path,
# then enable and restart. The desktop profile is owned by Electron; do not use the plugin CLI on it.
```

GitHub repository: <https://github.com/TryWorld2026/dsh-astra-mode> (for Git installs, the `npm install` `prepare` script builds `dist`).

Restart the profile afterwards. On an isolated DSH 0.3.0-rc.4 web profile, `scripts/mock-llm.mjs` drove the full failure/brake path: first acceptance failure denied, three stalled rounds paused the goal, a human resumed it, and the retry passed verification. On desktop DSH 0.3.0-rc.4, a real model was driven through the complete flow: clicking ∞ only entered pending (no panel), sending an ordinary composer task auto-created a native goal, the model edited the file and called `update_goal(complete)`, and the gate actually ran the acceptance command. Two real 0.2.1 runs covered: (1) consecutive-failure auto-pause → human Resume → a deliberately failing acceptance denied → the model kept working → the third acceptance passed with exit 0 in 815 ms; (2) a fresh session from one-click pending to a verified completion, exit 0 in 754 ms with 0 failures (see [CHANGELOG](CHANGELOG.md)).

The switch is a compact segmented control in the bottom composer toolbar (`conversation.input.left`, beside `Full access` and `+`): the **∞ main button** toggles one-click pending and opens the status panel; the **⌄ Advanced options** chevron opens the full form or the completed record. The main button is colour-coded by state (grey = off, terracotta pulse = running, amber = paused/unverified, green = verified, red = blocked). Colours use `light-dark()` against the host-provided `color-scheme` rather than the OS preference, so it follows the active Claude or DSH theme. The panel aligns with the control's left edge and stays over the conversation column.

## Use

1. Open a session (wait for any current response to finish), then click **`∞ Persistent`** once in the bottom composer toolbar. It turns terracotta **`∞ Ready`** and no panel opens.
2. Type and send your task in the ordinary composer. That user message also becomes the native goal objective; it remains your normal human turn rather than a hidden instruction. Click the **∞** main button again to cancel pending.
3. To give one-click goals an automatic acceptance command, open **Settings → Astra Persistent Mode** and fill in **Default acceptance command** (e.g. `npm test`). It runs before completion of every newly created goal. Leave it empty for continuation and brakes only. Acceptance timeout, wall clock, stalled rounds and max rounds defaults live on the same page.
4. For a one-off objective, command or set of brake limits, click the **⌄ (Advanced options)** chevron to open the full form. While running/paused/blocked, click the **∞ main button** to see the status panel.
5. The main button shows state and elapsed time (ellipsized when long); the panel shows rounds, last verification (pass/fail, exit code, duration, output tail) and total failures. After **Done · verified**, clicking the main button readies it for the next message; **⌄** opens the completed record, including the verification card and Clear.
6. **Pause / Resume / Clear** any time. **Force complete** needs confirmation, skips verification and is recorded as confirmed by you.

Pending details: it can only be switched on while the agent is idle. When the next real user message is admitted, auto-creation refuses without touching an unfinished/paused native goal or an unfinished managed record. Finished records (verified, human-confirmed, unverified) or cleared ones do not block a new goal. Pending lives only in process memory and does not survive a restart. A contentless/attachment-only message uses the fallback objective “完成我在本会话中发送的任务（含附件）。”; text is truncated to 8000 characters.

## Behaviour

### Acceptance gate

- Fires on the `tools/pre-execute` hook when `exec.name === 'update_goal'`, `action === 'complete'`, the session has a managed running goal, and an acceptance command is set.
- Runs the command through DSH's shell service in the session working directory, default timeout 600 s with `onExpiry: 'kill'`; keeps the last 2000 characters of output. The command inherits the originating session's sandbox policy (a Full access session can write the workspace), matching the model's own tools; a read-only session keeps its acceptance read-only, so use read-only checks there or run in a session with write access.
- Pass requires a normal shell result with `exitCode === 0`, not timed out, not aborted. Pass records `verifiedBy = gate`, allows completion, and the state reads **Done · verified**.
- Failure **denies** that `complete` call. The model gets a tool error carrying exit code / timeout / abort and the output tail; the goal stays active and the official loop continues. A verification run (pass or fail) resets the stall counter so a fresh error is not immediately braked.
- Missing shell service or an unrunnable command is a failure, never a silent pass.
- If the goal is completed from native DSH controls, the plugin never reopens it; it marks the state **Done · unverified** and explains. You stay the final authority.
- If the model never calls `complete`, the gate never runs — it guards the claim of completion, it is not a continuously running referee.

### Brakes

- **Wall clock** starts when the goal is armed (created or resumed) and calls the official `pause` on expiry. Resume restarts the clock. After a DSH restart native goals start disarmed, so the timer stays dormant.
- **Stall**: at the start of each goal round the previous round is scored. Any successful call to a progress write tool (default `write`, `edit`, `apply_patch`, `str_replace_editor`) clears the counter; otherwise it increments. Reaching the limit calls the official `pause`. A successful/failed verification run resets it.
- **Consecutive acceptance failures**: after N failed verification runs in a row (non-zero exit, timeout, abort or missing shell all count), the plugin calls the official `pause` and records the reason as `verify-failures`. Default cap 3; set 0 to keep reporting failures without pausing. A passing verification resets the streak; a human Resume resets it too, while the cumulative failure total stays visible. Each failed attempt is still counted once, so a paused goal cannot spin the model indefinitely.
- Stall detection is a heuristic: it counts write-tool successes, does not inspect diffs, and does not treat shell side effects as progress. Read-only research goals or goals that only edit through scripts may be paused by mistake; raise the limit, change the tool list, or set 0. The wall clock is a hard limit.
- No token or cost budget in this version.

### Relationship with native goals

- Phase, activation, roundsStarted and revision are always read from `ctx.goals.get(agent)` and resynced on goal events. There is no second goal state machine.
- The plugin's own persisted records hold only managed configuration, pause reason, last verification result and counters, stored under the plugin data directory in `DSH_HOME`.
- Native goal cards, clear, edit, etc. keep working. Pauses/clears made natively are reconciled on the next event or refresh.
- Model/effort controls and other plugins are untouched. Only when "Tell the model about the gate" is on and a managed goal is running does it add a small runtime prompt section explaining that `complete` triggers the acceptance command.

## Configuration

Defaults live under **Settings → Astra Persistent Mode**. Backend API is mounted at `/api/plugins/astra-mode` (requires the DSH Web session):

- `GET /state?sessionId=…`, `GET|POST /config`
- `POST /arm` — `{sessionId, objective, verifyCommand?, maxWallMinutes?, maxStallRounds?, maxGoalRounds?, maxVerifyFailures?, verifyTimeoutMs?}`
- `POST /pending` — `{sessionId, enabled: true|false}` arms/cancels one-click mode for the next user message
- `POST /pause` · `POST /resume` · `POST /clear` — `{sessionId}`
- `POST /force-complete` — `{sessionId, confirm: true}`
- `GET /events?sessionId=…` — SSE state snapshots (25 s heartbeat)

Config keys and defaults: `maxWallMinutesCeil` 1440, `maxStallRoundsCeil` 50, `maxGoalRoundsCeil` 256, `maxVerifyFailuresCeil` 20, `verifyTimeoutCeilMs` 3600000, `defaultMaxWallMinutes` 90, `defaultMaxStallRounds` 3, `defaultMaxGoalRounds` 64, `defaultMaxVerifyFailures` 3, `defaultVerifyCommand` `""`, `verifyTimeoutMs` 600000, `verifyOutputTailChars` 2000, `progressTools` `[write, edit, apply_patch, str_replace_editor]`, `promptHint` true.

## Development

```bash
npm install
npm run typecheck
npm test        # 11 files, 157 tests
npm run build   # host ESM + client CJS (window.__ModuleLoader__)
npm run check   # typecheck + test + build
npm run e2e:host  # real DSH Web Host E2E (temp DSH_HOME, pinned dsh 0.3.0-rc.4, packed plugin, mock LLM, 4 scenarios)
npm run bench -- --model mock --mode both --tasks all --repeats 1 --gate   # harness smoke
# real-model benchmark (missing credentials exit 2 with BENCH_MISSING_CREDENTIAL; never falls back to mock):
#   --provider deepseek requires DEEPSEEK_API_KEY (default model deepseek-flash)
#   --provider magpie   requires MAGPIE_GATEWAY_KEY (default model opencode-go/deepseek-v4.1-flash)
npm run bench -- --model real --provider magpie --mode both --tasks all --repeats 2 --gate
```

## Limitations

- DSH 0.3.x only; 0.4 changes to config, HTTP or slots need adapting.
- Web UI only (composer toolbar switch + settings section); no TUI surface. The backend API and gate do not depend on a specific UI.
- One-click pending applies only to this session's next ordinary user text message, is not persisted, and never creates goals for other sources (subagents, scheduled tasks).
- The acceptance command is arbitrary shell you authorize in the session working directory; keep it safe and idempotent.
- Rounds are DSH goal rounds, not tokens; there is no cost cap yet.
- Real DSH Web Host E2E is scripted and runs in CI (`npm run e2e:host`, mock-model driven); real models have only been run through the benchmark's 20 synthetic tasks, not on real repositories or real user tasks.
- No per-project verify command (one global default only), no verify-command preflight, no token/cost budget, no audit history.
- Real models must still choose to call `update_goal`; the gate only guards the completion claim. The benchmark hashes the hidden acceptance script against tampering; the plugin only protects files listed in its protected set.

## License

MIT
