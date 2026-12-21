# English short posts (optional)

## X / Mastodon / LinkedIn

I built a small open-source plugin for DeepSeek Harness (DSH): **dsh-astra-mode**.

Click ∞ in the composer toolbar, then send your task like a normal message. It becomes a native DSH goal. When the model tries to mark it complete, the gate actually runs your acceptance command in the session workspace. Exit 0 lets completion through. Anything else returns the exit code, duration and output tail to the model so it keeps working.

It also pauses automatically on wall-clock time, stalled rounds, or repeated failed acceptances.

Real run on DSH Desktop 0.3.0-rc.4 · Windows with DeepSeek V4.1 Flash: the model fixed a deliberately wrong `cube` function, the gate ran `node .e2e-real/demo/verify.cjs`, exited 0 in 754 ms with 0 failures.

30-second silent demo + install: https://TryWorld2026.github.io/dsh-astra-mode/
GitHub / npm: dsh-astra-mode · MIT · 118 tests.

Limits worth knowing: it only gates a model's `complete` call, not every possible exit; there is no token/cost budget; the command really runs with the session's sandbox permissions; real-model evidence is still limited to a small Windows desktop test.

## Reddit / Show HN

**Show HN: dsh-astra-mode – an acceptance gate and brakes for DeepSeek Harness goals**

DSH's native goal mode keeps the agent working across rounds, but the model's own `update_goal(complete)` call ends the goal. I wanted a check outside the model before that happens.

dsh-astra-mode adds three things around the native loop:

- A one-click ∞ switch. Send the next ordinary composer message and it becomes the goal objective.
- A pre-completion gate. When the model requests `complete`, run a user-supplied command in the session workspace. Exit 0 allows completion; non-zero, timeout or cancellation denies it and returns the output tail to the model.
- Automatic pauses for wall-clock time, rounds without a successful write-tool call, and consecutive failed acceptances.

It is a DSH 0.3.x plugin, MIT licensed, with no new runtime dependencies and 118 automated tests.

One honest bug from real testing: v0.2.0 initially failed to pass the session sandbox policy to the acceptance command, so it ran read-only and hit EPERM. Two failures triggered the new brake. v0.2.1 inherits the session policy. After resuming, a deliberately failing attempt was denied and the next attempt passed (exit 0, 815 ms). A fresh end-to-end run passed in 754 ms with 0 failures.

Demo (30s, silent, captioned) and install: https://TryWorld2026.github.io/dsh-astra-mode/
Source: https://github.com/TryWorld2026/dsh-astra-mode

Feedback on the gate model, failure modes and other DSH setups is welcome. I am particularly interested in whether the write-tool stall heuristic misfires on real projects.
