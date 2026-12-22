export type Locale = 'zh' | 'en';

const STRINGS: Record<string, { zh: string; en: string }> = {
  'dock.off': { zh: '持久模式', en: 'Persistent' },
  'dock.pending': { zh: '待命中', en: 'Ready' },
  'dock.advanced': { zh: '高级选项', en: 'Advanced options' },
  'dock.offHint': { zh: '点一下开启，然后在对话框直接说任务', en: 'Click to get ready, then just type your task in the chat box' },
  'dock.pendingHint': { zh: '已待命：直接在对话框发送任务，会自动开启持久模式；再点一次取消', en: 'Ready: type your task in the chat box and persistent mode starts automatically. Click again to cancel.' },
  'status.running': { zh: '运行中', en: 'Running' },
  'status.paused': { zh: '已暂停', en: 'Paused' },
  'status.complete-verified': { zh: '已验收完成', en: 'Done · verified' },
  'status.complete-by-human': { zh: '人工确认完成', en: 'Done · confirmed by you' },
  'status.complete-unverified': { zh: '已完成 · 未验收', en: 'Done · unverified' },
  'status.blocked': { zh: '已阻塞', en: 'Blocked' },
  'status.off': { zh: '未开启', en: 'Off' },
  'pill.aria': { zh: 'Astra 持久模式：{status}', en: 'Astra persistent mode: {status}' },
  'pill.elapsed': { zh: '已运行 {time}', en: 'Running {time}' },

  'panel.title': { zh: 'Astra 持久模式', en: 'Astra Persistent Mode' },
  'panel.subtitle': { zh: '测试说了算的持久模式 · 复用 DSH 原生目标循环', en: 'Completion is earned, not claimed · rides the native DSH goal loop' },
  'panel.close': { zh: '关闭', en: 'Close' },
  'panel.loading': { zh: '正在读取持久模式状态…', en: 'Loading persistent mode state…' },
  'confirm.forceText': {
    zh: '强制完成会立即让 DSH 把目标标记为完成，并跳过验收命令。只有你本人确认结果可以接受时才这样做。',
    en: 'Force-complete immediately marks the goal complete in DSH and skips the acceptance command. Do this only if you accept the result as it stands.',
  },
  'panel.emptyTitle': { zh: '把这个任务挂上持久模式', en: 'Put this task on persistent mode' },
  'panel.emptyDesc': {
    zh: '目标由 DSH 自己一轮轮续跑。只有验收命令退出码为 0，模型才能宣布完成。',
    en: 'DSH keeps the goal going round after round. The model may declare completion only after your acceptance command exits 0.',
  },
  'field.objective': { zh: '目标', en: 'Objective' },
  'placeholder.objective': { zh: '例如：修好所有失败的测试并保持 lint 通过', en: 'e.g. Fix every failing test and keep lint green' },
  'field.verify': { zh: '验收命令（可选）', en: 'Acceptance command (optional)' },
  'placeholder.verify': { zh: '例如：pnpm test', en: 'e.g. pnpm test' },
  'hint.verify': {
    zh: '在会话工作目录运行，退出码 0 才算通过。留空则只做续跑与刹车，不做验收。',
    en: 'Runs in the session working directory; only exit code 0 passes. Leave empty for continuation + brakes without a gate.',
  },
  'field.limits': { zh: '刹车设置', en: 'Brakes' },
  'field.maxWall': { zh: '墙钟上限（分钟 · 0 关闭）', en: 'Wall-clock limit (min · 0 = off)' },
  'field.maxStall': { zh: '连续无进展轮数（0 关闭）', en: 'Stalled rounds in a row (0 = off)' },
  'field.maxRounds': { zh: '最大轮数', en: 'Max goal rounds' },
  'field.maxVerifyFailures': { zh: '连续验收失败上限（0 关闭）', en: 'Failed acceptances in a row (0 = off)' },
  'field.verifyTimeout': { zh: '验收超时（秒）', en: 'Acceptance timeout (s)' },
  'advanced.hide': { zh: '收起高级设置', en: 'Hide advanced settings' },
  'advanced.show': { zh: '高级设置', en: 'Advanced settings' },
  'btn.start': { zh: '开始持久模式', en: 'Start persistent mode' },
  'btn.starting': { zh: '正在创建目标…', en: 'Creating goal…' },
  'btn.pause': { zh: '暂停', en: 'Pause' },
  'btn.resume': { zh: '继续', en: 'Resume' },
  'btn.clear': { zh: '清除', en: 'Clear' },
  'btn.force': { zh: '强制完成', en: 'Force complete' },
  'btn.confirmForce': { zh: '确认强制完成（跳过验收）', en: 'Confirm force complete (skips verification)' },
  'btn.cancel': { zh: '取消', en: 'Cancel' },
  'btn.save': { zh: '保存', en: 'Save' },
  'btn.saving': { zh: '保存中…', en: 'Saving…' },
  'btn.retry': { zh: '重试', en: 'Retry' },
  'label.target': { zh: '目标', en: 'Objective' },
  'label.verify': { zh: '验收命令', en: 'Acceptance command' },
  'label.pauseReason': { zh: '暂停原因', en: 'Why it paused' },
  'label.lastVerify': { zh: '上次验收', en: 'Last verification' },
  'label.noVerify': { zh: '尚未运行过验收', en: 'No verification has run yet' },
  'label.failCount': { zh: '累计验收失败 {n} 次', en: '{n} failed verification(s) so far' },
  'label.verifyStreak': { zh: '当前连续验收失败 {n} / {max} 次', en: '{n} / {max} acceptance failures in a row' },
  'label.rounds': { zh: '目标轮次 {n} / {max}', en: 'Goal rounds {n} / {max}' },
  'label.noVerifySet': { zh: '验收闸门：未配置（仅续跑 + 刹车）', en: 'Gate: not configured (continuation + brakes only)' },
  'label.workspace': { zh: '工作区改动（相对上次快照）', en: 'Workspace changes since last snapshot' },
  'workspace.clean': { zh: '没有检测到未提交改动。', en: 'No uncommitted changes detected.' },
  'workspace.changed': { zh: '检测到 {n} 个文件改动；回滚会先暂停目标，再恢复这些文件。', en: '{n} changed file(s); rolling back pauses the goal first, then restores them.' },
  'btn.rollback': { zh: '回滚工作区…', en: 'Roll back workspace…' },
  'btn.confirmRollback': { zh: '确认回滚并暂停目标', en: 'Confirm rollback and pause' },
  'confirm.rollback': {
    zh: '回滚会把工作区恢复到上次开始或继续时的快照：改动文件还原，之后新增的非忽略文件会被删除。不会改动 git 历史或已忽略文件。',
    en: 'Rollback restores the workspace to the last arm/resume snapshot: modified files are restored and non-ignored files added since then are deleted. Git history and ignored files are untouched.',
  },
  'label.verifySet': { zh: '验收闸门：退出码 0 才放行“完成”', en: 'Gate: “complete” is accepted only after exit code 0' },
  'label.tools': { zh: '进展信号：{tools}', en: 'Progress signals: {tools}' },
  'pause.wall-time': {
    zh: '已运行 {minutes} 分钟，自动暂停。点“继续”会重新计时。',
    en: 'Ran for {minutes} min and paused itself. “Resume” restarts the clock.',
  },
  'pause.stall': {
    zh: '连续 {stallRounds} 轮没有修改任何文件，疑似原地打转，已自动暂停。',
    en: '{stallRounds} goal rounds in a row changed no files — looks stuck, so it paused itself.',
  },
  'pause.verify-failures': {
    zh: '连续 {failures} 次验收未通过（上限 {limit} 次），已自动暂停。点“继续”会清零计数；修好后再让模型继续。',
    en: 'Acceptance failed {failures} times in a row (limit {limit}), so it paused itself. “Resume” resets the streak; make real fixes before continuing.',
  },
  'pause.model-blocked': {
    zh: '模型报告受阻，已转为暂停等待你确认：{message}。点“继续”让它接着做，或选择强制完成 / 清除目标。',
    en: 'The model reported a blocker; the goal paused for your confirmation: {message}. Resume to let it continue, or force-complete / clear the goal.',
  },
  'pause.baseline-changed': {
    zh: '验收基线发生变化（{message}），已自动暂停。检查改动后点“继续”会按当前文件重新冻结基线（代表你认可当前测试与配置）。',
    en: 'The acceptance baseline drifted ({message}), so the goal paused. After checking the changes, Resume re-freezes the baseline from the current files (you are approving them).',
  },
  'pause.baseline-missing': {
    zh: '这个目标缺少冻结的验收基线（旧版本记录或基线丢失），已暂停。确认当前测试与配置可信后点“继续”重新冻结。',
    en: 'This goal has no frozen acceptance baseline (older record or lost snapshot), so it paused. Confirm the current tests and config, then Resume to freeze them.',
  },
  'pause.user': { zh: '你手动暂停了目标。', en: 'You paused the goal.' },
  'pause.host': {
    zh: 'DSH 重启后目标处于休眠状态（原生目标默认不自动续跑）。点“继续”恢复并重新计时。',
    en: 'After a DSH restart the goal is dormant (native goals never auto-run). “Resume” revives it and restarts the clock.',
  },
  'pause.external': { zh: '目标在 DSH 原生入口被暂停。', en: 'The goal was paused from the native DSH controls.' },
  'verify.pass': { zh: '通过', en: 'Passed' },
  'verify.fail': { zh: '失败', en: 'Failed' },
  'verify.exit': { zh: '退出码 {code}', en: 'exit {code}' },
  'verify.timeout': { zh: '超时', en: 'timed out' },
  'verify.aborted': { zh: '已取消', en: 'aborted' },
  'verify.duration': { zh: '耗时 {ms} ms', en: '{ms} ms' },
  'verify.tail': { zh: '输出尾部', en: 'Output tail' },
  'verify.emptyTail': { zh: '（无输出）', en: '(no output)' },
  'notice.unverified': {
    zh: '目标已完成，但最后一次完成没有经过验收命令（可能是在 DSH 原生入口手动完成的）。',
    en: 'The goal completed without passing the acceptance command (it was probably completed from the native DSH controls).',
  },
  'notice.verifiedByHuman': {
    zh: '你在本插件里强制完成了目标，验收命令被跳过。',
    en: 'You force-completed the goal here; the acceptance command was skipped.',
  },
  'notice.blocked': { zh: '目标被阻塞：{message}', en: 'Goal blocked: {message}' },
  'gate.auto': { zh: '自动验收（模型调用“完成”时触发）', en: 'Automatic gate (fires when the model calls “complete”)' },

  'error.VALIDATION': { zh: '输入不合法：{detail}', en: 'Invalid input: {detail}' },
  'error.AGENT_NOT_FOUND': { zh: '找不到这个会话的活体 Agent（会话可能已关闭或不在运行）。', en: 'No live agent for this session (it may be closed or not running).' },
  'error.ALREADY_MANAGED': { zh: '这个会话已有托管中的持久目标，请先“清除”再重新开始。', en: 'This session already has a managed persistent goal. Clear it before starting a new one.' },
  'error.AGENT_BUSY': { zh: '当前回复还没结束，请等它结束后再点 ∞ 开启持久模式。', en: 'The current response is still running. Wait for it to finish before switching on ∞.' },
  'error.GOAL_EXISTS': { zh: 'DSH 里已有一个未完成的原生目标。请先用官方目标卡片完成或清除它，再开启持久模式。', en: 'DSH already has an unfinished native goal. Complete or clear it with the native goal card first.' },
  'error.NOT_MANAGED': { zh: '这个会话没有由 Astra 持久模式托管的目标。', en: 'This session has no goal managed by Astra Mode.' },
  'error.GOAL_NOT_ACTIVE': { zh: '目标已不在运行状态，本次操作未生效。请先恢复目标。', en: 'The goal is no longer active, so nothing changed. Resume it first.' },
  'error.ROUND_LIMIT': { zh: '已达到最大轮数上限，DSH 不再续跑。请清除后重新开始，或调大轮数。', en: 'The goal reached its maximum rounds; DSH will not continue it. Clear it and start again with a larger limit.' },
  'error.GOAL_API_ERROR': { zh: 'DSH 目标服务返回错误：{detail}', en: 'The DSH goal service returned an error: {detail}' },
  'error.NO_WORKSPACE_BASELINE': { zh: '这个目标没有可用的 git 工作区快照（会话目录不是 git 仓库，或快照失败），无法回滚。', en: 'This goal has no usable git workspace snapshot (the session directory is not a git repository, or snapshotting failed), so it cannot be rolled back.' },
  'error.ROLLBACK_FAILED': { zh: '回滚失败：{detail}', en: 'Rollback failed: {detail}' },
  'error.WORKDIR_ERROR': { zh: '无法解析会话工作目录：{detail}', en: 'Cannot resolve the session working directory: {detail}' },
  'error.NO_SHELL': { zh: '目标配置了验收命令，但当前环境没有可用的 shell 服务，无法验收。', en: 'A verification command is configured, but this environment has no shell service.' },
  'error.NETWORK': { zh: '无法连接插件后台：{detail}', en: 'Cannot reach the plugin backend: {detail}' },
  'error.BAD_JSON': { zh: '请求体不是合法 JSON。', en: 'Request body is not valid JSON.' },
  'error.NOT_FOUND': { zh: '接口不存在。', en: 'No such endpoint.' },
  'error.METHOD_NOT_ALLOWED': { zh: '不支持的请求方法。', en: 'Method not allowed.' },
  'error.INTERNAL': { zh: '插件内部错误：{detail}', en: 'Plugin error: {detail}' },
  'error.GENERIC': { zh: '操作失败：{detail}', en: 'Action failed: {detail}' },

  'settings.title': { zh: 'Astra 持久模式', en: 'Astra Persistent Mode' },
  'settings.desc': { zh: '点 ∞ 待命、在对话框发任务时，用这些默认值自动开启持久目标。', en: 'When you click ∞ and type a task in the chat box, the persistent goal starts with these defaults.' },
  'settings.defaultVerify': { zh: '默认验收命令（可选）', en: 'Default acceptance command (optional)' },
  'settings.hint.defaultVerify': { zh: '每条新持久目标都会自动运行它；退出码 0 才允许完成。留空则只续跑 + 刹车，不做验收。', en: 'Every new persistent goal runs this automatically; completion is allowed only after exit code 0. Leave empty for continuation + brakes without a gate.' },
  'settings.defaults': { zh: '默认刹车', en: 'Default brakes' },
  'settings.defaultWall': { zh: '默认墙钟上限（分钟 · 0 关闭）', en: 'Default wall-clock limit (min · 0 = off)' },
  'settings.defaultStall': { zh: '默认连续无进展轮数（0 关闭）', en: 'Default stalled rounds in a row (0 = off)' },
  'settings.defaultRounds': { zh: '默认最大轮数', en: 'Default max goal rounds' },
  'settings.defaultVerifyFailures': { zh: '默认连续验收失败上限（0 关闭）', en: 'Default failed acceptances in a row (0 = off)' },
  'settings.verifyTimeout': { zh: '默认验收超时（秒）', en: 'Default acceptance timeout (s)' },
  'settings.progressTools': { zh: '算作“有进展”的写工具', en: 'Write tools that count as progress' },
  'settings.hint.progressTools': { zh: '逗号或换行分隔的官方工具名。它们成功执行即视为本轮有进展。', en: 'Official tool names separated by commas or new lines. A successful call marks the round as progress.' },
  'settings.promptHint': { zh: '向模型注入验收提示', en: 'Tell the model about the gate in its system prompt' },
  'settings.hint.promptHint': { zh: '开启后，目标运行时会告诉模型：调用“完成”会自动运行验收命令，失败要修到通过。', en: 'While a goal is running, the model is told that calling “complete” triggers the acceptance command and must be fixed until it passes.' },
  'settings.save': { zh: '保存默认值', en: 'Save defaults' },
  'settings.saved': { zh: '已保存', en: 'Saved' },
  'settings.about': { zh: '关于', en: 'About' },
  'settings.version': { zh: '版本 {v}', en: 'Version {v}' },
  'settings.note': {
    zh: '不接管模型与推理强度，不替换 DSH 原生目标卡片；阶段与轮次始终以 DSH 为准。',
    en: 'Does not touch model or effort controls and does not replace the native goal card; phase and rounds always come from DSH.',
  },
  'settings.loading': { zh: '正在读取设置…', en: 'Loading settings…' },
};

export type I18nKey = keyof typeof STRINGS;

export function detectLocale(): Locale {
  try {
    const lang = typeof navigator !== 'undefined' ? (navigator.language || '') : '';
    return lang.toLowerCase().startsWith('zh') ? 'zh' : 'en';
  } catch {
    return 'zh';
  }
}

export function translate(locale: Locale, key: string, vars?: Record<string, string | number>): string {
  const entry = STRINGS[key];
  let text = entry ? entry[locale] : key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) text = text.split(`{${k}}`).join(String(v));
  }
  return text;
}

export function hasKey(key: string): boolean {
  return key in STRINGS;
}

export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}
