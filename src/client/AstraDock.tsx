import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { AstraConfig, PauseReason, StateSnapshot, VerifyRecord, WorkspaceSummary } from '../shared/types.ts';
import { VERSION } from '../shared/types.ts';
import { detectLocale, formatDuration, hasKey, translate } from '../shared/i18n.ts';
import {
  ClientError,
  armGoal,
  clearGoal,
  fetchState,
  fetchWorkspace,
  forceCompleteGoal,
  pauseGoal,
  resumeGoal,
  rollbackWorkspace,
  setPendingMode,
  subscribeState,
} from './api.ts';

type Phase = 'off' | 'pending' | 'running' | 'paused' | 'complete-verified' | 'complete-by-human' | 'complete-unverified' | 'blocked';

function isTerminalPhase(phase: string): boolean {
  return phase === 'complete-verified' || phase === 'complete-by-human' || phase === 'complete-unverified';
}

interface ArmForm {
  objective: string;
  verifyCommand: string;
  maxWallMinutes: string;
  maxStallRounds: string;
  maxGoalRounds: string;
  maxVerifyFailures: string;
  verifyTimeoutSec: string;
}

function formFromConfig(config: AstraConfig): ArmForm {
  return {
    objective: '',
    verifyCommand: '',
    maxWallMinutes: String(config.defaultMaxWallMinutes),
    maxStallRounds: String(config.defaultMaxStallRounds),
    maxGoalRounds: String(config.defaultMaxGoalRounds),
    maxVerifyFailures: String(config.defaultMaxVerifyFailures),
    verifyTimeoutSec: String(Math.round(config.verifyTimeoutMs / 1000)),
  };
}

function numberOf(value: string): number | undefined {
  const text = value.trim();
  if (text === '') return undefined;
  const n = Number(text);
  return Number.isFinite(n) ? n : undefined;
}

function errorInfo(locale: 'zh' | 'en', err: unknown): string {
  if (err instanceof ClientError) {
    const key = `error.${err.code}`;
    if (hasKey(key)) return translate(locale, key, { detail: err.message });
    return translate(locale, 'error.GENERIC', { detail: `${err.code}: ${err.message}` });
  }
  return translate(locale, 'error.GENERIC', { detail: err instanceof Error ? err.message : String(err) });
}

function pauseText(locale: 'zh' | 'en', reason: PauseReason | null | undefined): string {
  if (!reason) return '';
  const key = `pause.${reason.code}`;
  if (!hasKey(key)) return '';
  return translate(locale, key, {
    minutes: reason.minutes ?? '',
    stallRounds: reason.stallRounds ?? '',
    failures: reason.failures ?? '',
    limit: reason.limit ?? '',
    message: reason.message ?? (reason.files?.join(', ') ?? ''),
    files: reason.files?.join(', ') ?? '',
  });
}

function badgeClassFor(phase: string): string {
  switch (phase) {
    case 'running': return 'astra-badge-blue';
    case 'complete-verified':
    case 'complete-by-human': return 'astra-badge-green';
    case 'paused':
    case 'complete-unverified': return 'astra-badge-amber';
    case 'blocked': return 'astra-badge-red';
    default: return '';
  }
}

function CloseIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

export function AstraDock({ sessionId }: { sessionId: string }) {
  const locale = useMemo(() => detectLocale(), []);
  const t = useCallback((key: string, vars?: Record<string, string | number>) => translate(locale, key, vars), [locale]);
  const intlLocale = locale === 'zh' ? 'zh-CN' : 'en-US';
  const ids = useId();

  const [snap, setSnap] = useState<StateSnapshot | null>(null);
  const [open, setOpen] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [form, setForm] = useState<ArmForm | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const [confirmForce, setConfirmForce] = useState(false);
  const [workspace, setWorkspace] = useState<WorkspaceSummary | null>(null);
  const [confirmRollback, setConfirmRollback] = useState(false);
  const [workspaceBusy, setWorkspaceBusy] = useState(false);
  const [pos, setPos] = useState<{ left: number; bottom: number; width: number; maxHeight: number } | null>(null);
  const [tick, setTick] = useState(() => Date.now());

  const rootRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const formInitialized = useRef(false);

  // ── initial state + live SSE updates ────────────────────────────────────────
  useEffect(() => {
    let alive = true;
    let unsubscribe: (() => void) | undefined;
    const accept = (incoming: StateSnapshot, initial: boolean) => {
      if (!alive) return;
      setSnap(incoming);
      if (!formInitialized.current && !incoming.record) {
        formInitialized.current = true;
        setForm(formFromConfig(incoming.config));
      }
      if (incoming.record) formInitialized.current = true;
      if (initial) setLoadError(null);
    };
    fetchState(sessionId)
      .then(s => accept(s, true))
      .catch(err => {
        if (alive) setLoadError(errorInfo(locale, err));
      });
    unsubscribe = subscribeState(
      sessionId,
      s => accept(s, false),
      status => {
        if (alive && status === 'open') setLoadError(null);
      },
    );
    return () => {
      alive = false;
      unsubscribe?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  const pending = snap?.pending === true;
  const phase: Phase = pending ? 'pending' : snap?.record ? snap.record.phase : 'off';
  const running = phase === 'running';

  // ── elapsed clock ───────────────────────────────────────────────────────────
  useEffect(() => {
    if (!running) return;
    setTick(Date.now());
    const timer = setInterval(() => setTick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);

  const elapsed = running && snap?.record?.armedAt != null ? formatDuration(tick - snap.record.armedAt) : '';

  // ── workspace change summary (relative to the last accepted snapshot) ───────
  const workspaceKey = snap?.record
    ? `${snap.record.goalId}:${snap.record.phase}:${snap.record.workspace?.capturedAt ?? ''}`
    : '';
  useEffect(() => {
    if (!open || !snap?.record) {
      setWorkspace(null);
      setConfirmRollback(false);
      return;
    }
    let alive = true;
    fetchWorkspace(sessionId)
      .then(result => {
        if (alive) setWorkspace(result.workspace);
      })
      .catch(() => {
        if (alive) setWorkspace(null);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, sessionId, workspaceKey]);

  // ── popover positioning + outside-click / Escape ────────────────────────────
  const updatePos = useCallback(() => {
    const el = buttonRef.current;
    if (!el || typeof window === 'undefined') return;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.min(408, vw - 24);
    // Anchor to the ∞ control's leading edge so the panel opens over the conversation,
    // not across the navigation sidebar when the composer starts in the main column.
    const left = Math.max(12, Math.min(rect.left, vw - width - 12));
    const bottom = Math.max(12, vh - rect.top + 8);
    const maxHeight = Math.max(220, Math.min(vh * 0.72, rect.top - 14));
    setPos({ left, bottom, width, maxHeight });
  }, []);

  const openPanel = () => {
    if (open) {
      setOpen(false);
      setConfirmRollback(false);
      return;
    }
    updatePos();
    setActionError(null);
    setConfirmForce(false);
    setConfirmRollback(false);
    if (snap && !snap.record && !form) {
      setForm(formFromConfig(snap.config));
      formInitialized.current = true;
    }
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (rootRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    const onResize = () => updatePos();
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
    };
  }, [open, updatePos]);

  // ── actions ─────────────────────────────────────────────────────────────────
  const perform = async (label: string, action: () => Promise<StateSnapshot>) => {
    if (busy) return;
    setBusy(label);
    setActionError(null);
    try {
      const next = await action();
      setSnap(next);
    } catch (err) {
      setActionError(errorInfo(locale, err));
    } finally {
      setBusy(null);
    }
  };

  const submitArm = async () => {
    if (!form || !snap) return;
    const objective = form.objective.trim();
    if (objective === '') {
      setActionError(t('error.VALIDATION', { detail: t('field.objective') }));
      return;
    }
    const timeoutSec = numberOf(form.verifyTimeoutSec);
    await perform('arm', () => armGoal({
      sessionId,
      objective,
      verifyCommand: form.verifyCommand.trim() === '' ? undefined : form.verifyCommand.trim(),
      verifyTimeoutMs: timeoutSec === undefined ? undefined : Math.round(timeoutSec * 1000),
      maxWallMinutes: numberOf(form.maxWallMinutes),
      maxStallRounds: numberOf(form.maxStallRounds),
      maxGoalRounds: numberOf(form.maxGoalRounds),
      maxVerifyFailures: numberOf(form.maxVerifyFailures),
    }));
    // If arming failed, the error is shown in the panel; if it succeeded the record view replaces the form.
  };

  const onPause = () => perform('pause', () => pauseGoal(sessionId));
  const onResume = () => perform('resume', () => resumeGoal(sessionId));
  const onClear = async () => {
    if (busy) return;
    setBusy('clear');
    setActionError(null);
    try {
      const next = await clearGoal(sessionId);
      setSnap(next);
      setConfirmForce(false);
      if (!next.record) {
        formInitialized.current = true;
        setForm(formFromConfig(next.config));
      }
    } catch (err) {
      setActionError(errorInfo(locale, err));
    } finally {
      setBusy(null);
    }
  };
  const onForce = () => perform('force', () => forceCompleteGoal(sessionId));

  const onRollback = async () => {
    if (busy || workspaceBusy) return;
    setWorkspaceBusy(true);
    setActionError(null);
    try {
      const result = await rollbackWorkspace(sessionId);
      setSnap(result.snapshot);
      setConfirmRollback(false);
      const next = await fetchWorkspace(sessionId).catch(() => null);
      setWorkspace(next?.workspace ?? null);
    } catch (err) {
      setActionError(errorInfo(locale, err));
    } finally {
      setWorkspaceBusy(false);
    }
  };

  const onPillClick = async () => {
    if (!snap) {
      openPanel();
      return;
    }
    if (snap.pending) {
      setOpen(false);
      await perform('pending', () => setPendingMode(sessionId, false));
      return;
    }
    if (!snap.record || isTerminalPhase(snap.record.phase)) {
      setOpen(false);
      await perform('pending', () => setPendingMode(sessionId, true));
      return;
    }
    openPanel();
  };

  const pillLabel = phase === 'off' ? t('dock.off') : phase === 'pending' ? t('dock.pending') : t(`status.${phase}`);
  const pillTitle = t('pill.aria', { status: pillLabel });

  // ── panel content ───────────────────────────────────────────────────────────
  const renderVerifyCard = (verify: VerifyRecord) => {
    const meta: string[] = [];
    if (verify.timedOut) meta.push(t('verify.timeout'));
    else if (verify.aborted) meta.push(t('verify.aborted'));
    else meta.push(t('verify.exit', { code: verify.exitCode === null ? '—' : verify.exitCode }));
    meta.push(t('verify.duration', { ms: verify.durationMs }));
    meta.push(new Date(verify.at).toLocaleTimeString(intlLocale, { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
    return (
      <div className="astra-verify-card">
        <div className="astra-verify-head">
          <span className={`astra-badge ${verify.verdict === 'pass' ? 'astra-badge-green' : 'astra-badge-red'}`}>
            {verify.verdict === 'pass' ? t('verify.pass') : t('verify.fail')}
          </span>
          <span className="astra-verify-meta">{meta.join(' · ')}</span>
        </div>
        {verify.error && verify.error !== 'NO_SHELL' ? (
          <div className="astra-verify-meta" style={{ marginTop: 4 }}>{verify.error}</div>
        ) : null}
        {verify.tail !== '' ? (
          <>
            <div className="astra-verify-meta" style={{ marginTop: 7 }}>{t('verify.tail')}</div>
            <pre className="astra-tail">{verify.tail}</pre>
          </>
        ) : (
          <div className="astra-verify-meta" style={{ marginTop: 7 }}>{t('verify.emptyTail')}</div>
        )}
      </div>
    );
  };

  const renderCreation = () => {
    if (!form || !snap) return null;
    const config = snap.config;
    return (
      <>
        <div className="astra-empty-title">{t('panel.emptyTitle')}</div>
        <div className="astra-empty-desc">{t('panel.emptyDesc')}</div>
        <div className="astra-stack">
          <div className="astra-field">
            <label htmlFor={`${ids}-objective`}>{t('field.objective')}</label>
            <textarea
              id={`${ids}-objective`}
              className="astra-textarea"
              value={form.objective}
              placeholder={t('placeholder.objective')}
              onChange={e => setForm({ ...form, objective: e.target.value })}
            />
          </div>
          <div className="astra-field">
            <label htmlFor={`${ids}-verify`}>{t('field.verify')}</label>
            <input
              id={`${ids}-verify`}
              className="astra-input astra-mono"
              type="text"
              spellCheck={false}
              autoComplete="off"
              value={form.verifyCommand}
              placeholder={t('placeholder.verify')}
              onChange={e => setForm({ ...form, verifyCommand: e.target.value })}
            />
            <p className="astra-hint">{t('hint.verify')}</p>
          </div>
          <div>
            <button type="button" className="astra-linkbtn" onClick={() => setAdvanced(v => !v)} aria-expanded={advanced}>
              {advanced ? `${t('advanced.hide')} ▴` : `${t('advanced.show')} ▾`}
            </button>
          </div>
          {advanced ? (
            <div className="astra-advanced">
              <div className="astra-grid2">
                <div className="astra-field">
                  <label htmlFor={`${ids}-wall`}>{t('field.maxWall')}</label>
                  <input id={`${ids}-wall`} className="astra-input" type="number" min={0} max={config.maxWallMinutesCeil} value={form.maxWallMinutes} onChange={e => setForm({ ...form, maxWallMinutes: e.target.value })} />
                </div>
                <div className="astra-field">
                  <label htmlFor={`${ids}-stall`}>{t('field.maxStall')}</label>
                  <input id={`${ids}-stall`} className="astra-input" type="number" min={0} max={config.maxStallRoundsCeil} value={form.maxStallRounds} onChange={e => setForm({ ...form, maxStallRounds: e.target.value })} />
                </div>
                <div className="astra-field">
                  <label htmlFor={`${ids}-rounds`}>{t('field.maxRounds')}</label>
                  <input id={`${ids}-rounds`} className="astra-input" type="number" min={1} max={config.maxGoalRoundsCeil} value={form.maxGoalRounds} onChange={e => setForm({ ...form, maxGoalRounds: e.target.value })} />
                </div>
                <div className="astra-field">
                  <label htmlFor={`${ids}-timeout`}>{t('field.verifyTimeout')}</label>
                  <input id={`${ids}-timeout`} className="astra-input" type="number" min={5} max={Math.round(config.verifyTimeoutCeilMs / 1000)} value={form.verifyTimeoutSec} onChange={e => setForm({ ...form, verifyTimeoutSec: e.target.value })} />
                </div>
                <div className="astra-field">
                  <label htmlFor={`${ids}-verify-failures`}>{t('field.maxVerifyFailures')}</label>
                  <input id={`${ids}-verify-failures`} className="astra-input" type="number" min={0} max={config.maxVerifyFailuresCeil} value={form.maxVerifyFailures} onChange={e => setForm({ ...form, maxVerifyFailures: e.target.value })} />
                </div>
              </div>
            </div>
          ) : null}
          {actionError ? <div className="astra-error" role="alert">{actionError}</div> : null}
          <button type="button" className="astra-btn astra-primary" style={{ width: '100%', height: 36 }} disabled={busy !== null || form.objective.trim() === ''} onClick={() => void submitArm()}>
            {busy === 'arm' ? <span className="astra-spinner" aria-hidden="true" /> : null}
            {busy === 'arm' ? t('btn.starting') : t('btn.start')}
          </button>
        </div>
      </>
    );
  };

  const renderRecord = () => {
    if (!snap?.record) return null;
    const rec = snap.record;
    const live = snap.liveGoal;
    const nonTerminal = rec.phase === 'running' || rec.phase === 'paused' || rec.phase === 'blocked';
    return (
      <>
        <div className="astra-meta-row">
          <span className={`astra-badge ${badgeClassFor(rec.phase)}`}>{t(`status.${rec.phase}`)}</span>
          {rec.phase === 'running' && elapsed !== '' ? <span className="astra-chip">{t('pill.elapsed', { time: elapsed })}</span> : null}
          {live ? <span className="astra-chip">{t('label.rounds', { n: live.roundsStarted, max: live.maxGoalRounds })}</span> : null}
        </div>

        <div className="astra-kv">
          <div className="astra-k">{t('label.target')}</div>
          <div className="astra-objective">{live?.objective ?? rec.objective}</div>
        </div>

        <div className="astra-kv">
          <div className="astra-k">{t('label.verify')}</div>
          {rec.verify ? (
            <>
              <div className="astra-code">{rec.verify.command}</div>
              <p className="astra-hint">{t('label.verifySet')}</p>
            </>
          ) : (
            <div className="astra-note">{t('label.noVerifySet')}</div>
          )}
        </div>

        {rec.phase === 'paused' && rec.pauseReason ? (
          <div className="astra-note astra-amber" style={{ marginTop: 11 }}>
            <strong>{t('label.pauseReason')}：</strong>{pauseText(locale, rec.pauseReason)}
          </div>
        ) : null}
        {rec.phase === 'blocked' ? (
          <div className="astra-note astra-red" style={{ marginTop: 11 }}>
            {t('notice.blocked', { message: live?.blockedReason?.message ?? live?.blockedReason?.code ?? '—' })}
          </div>
        ) : null}
        {rec.phase === 'complete-unverified' ? (
          <div className="astra-note astra-amber" style={{ marginTop: 11 }}>{t('notice.unverified')}</div>
        ) : null}
        {rec.phase === 'complete-by-human' ? (
          <div className="astra-note astra-amber" style={{ marginTop: 11 }}>{t('notice.verifiedByHuman')}</div>
        ) : null}

        {rec.verify ? (
          <div className="astra-kv">
            <div className="astra-k">{t('label.lastVerify')}</div>
            {rec.lastVerify ? renderVerifyCard(rec.lastVerify) : <div className="astra-note">{t('label.noVerify')}</div>}
            {rec.verifyFailures > 0 ? <p className="astra-hint">{t('label.failCount', { n: rec.verifyFailures })}</p> : null}
            {rec.maxVerifyFailures > 0 && rec.consecutiveVerifyFailures > 0 ? <p className="astra-hint">{t('label.verifyStreak', { n: rec.consecutiveVerifyFailures, max: rec.maxVerifyFailures })}</p> : null}
          </div>
        ) : null}

        {workspace?.available ? (
          <div className="astra-kv">
            <div className="astra-k">{t('label.workspace')}</div>
            {workspace.changes.length === 0 ? (
              <div className="astra-note">{t('workspace.clean')}</div>
            ) : (
              <>
                <div className="astra-note">{t('workspace.changed', { n: workspace.changes.length })}</div>
                <pre className="astra-tail">
                  {workspace.changes.slice(0, 8).map(c => `${c.status === 'added' ? 'A' : c.status === 'deleted' ? 'D' : 'M'} ${c.path}`).join('\n')}
                  {workspace.changes.length > 8 ? '\n…' : ''}
                </pre>
                {confirmRollback ? (
                  <div className="astra-confirm">
                    <div>{t('confirm.rollback')}</div>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <button type="button" className="astra-btn astra-danger" disabled={workspaceBusy || busy !== null} onClick={() => void onRollback()}>
                        {workspaceBusy ? <span className="astra-spinner" aria-hidden="true" /> : null}
                        {t('btn.confirmRollback')}
                      </button>
                      <button type="button" className="astra-btn astra-ghost" onClick={() => setConfirmRollback(false)}>{t('btn.cancel')}</button>
                    </div>
                  </div>
                ) : (
                  <button type="button" className="astra-btn astra-ghost" disabled={workspaceBusy || busy !== null} onClick={() => setConfirmRollback(true)}>
                    {workspaceBusy ? <span className="astra-spinner" aria-hidden="true" /> : null}
                    {t('btn.rollback')}
                  </button>
                )}
              </>
            )}
          </div>
        ) : null}

        {confirmForce ? (
          <div className="astra-confirm">
            <div>{t('confirm.forceText')}</div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button type="button" className="astra-btn astra-danger" disabled={busy !== null} onClick={() => { setConfirmForce(false); void onForce(); }}>
                {busy === 'force' ? <span className="astra-spinner" aria-hidden="true" /> : null}
                {t('btn.confirmForce')}
              </button>
              <button type="button" className="astra-btn astra-ghost" onClick={() => setConfirmForce(false)}>{t('btn.cancel')}</button>
            </div>
          </div>
        ) : null}

        <div className="astra-actions">
          {rec.phase === 'running' ? (
            <button type="button" className="astra-btn" disabled={busy !== null} onClick={() => void onPause()}>
              {busy === 'pause' ? <span className="astra-spinner" aria-hidden="true" /> : null}
              {t('btn.pause')}
            </button>
          ) : null}
          {(rec.phase === 'paused' || rec.phase === 'blocked') ? (
            <button type="button" className="astra-btn astra-primary" disabled={busy !== null} onClick={() => void onResume()}>
              {busy === 'resume' ? <span className="astra-spinner" aria-hidden="true" /> : null}
              {t('btn.resume')}
            </button>
          ) : null}
          {nonTerminal && !confirmForce ? (
            <button type="button" className="astra-btn astra-ghost" disabled={busy !== null} onClick={() => setConfirmForce(true)}>
              {t('btn.force')}
            </button>
          ) : null}
          <button type="button" className="astra-btn astra-ghost" disabled={busy !== null} onClick={() => void onClear()}>
            {busy === 'clear' ? <span className="astra-spinner" aria-hidden="true" /> : null}
            {t('btn.clear')}
          </button>
        </div>

        {actionError ? <div className="astra-error" role="alert" style={{ marginTop: 10 }}>{actionError}</div> : null}

        <div className="astra-footer">
          <span>Astra Mode v{VERSION}</span>
          <span>DSH native goal</span>
        </div>
      </>
    );
  };

  const panel = open && pos ? createPortal(
    <div
      ref={panelRef}
      className="astra-scope astra-panel"
      role="dialog"
      aria-label={t('panel.title')}
      style={{ position: 'fixed', left: pos.left, bottom: pos.bottom, width: pos.width, maxHeight: pos.maxHeight, zIndex: 2147483000 }}
    >
      <div className="astra-head">
        <div>
          <div className="astra-title"><span className="astra-title-inf" aria-hidden="true">∞</span>{t('panel.title')}</div>
          <p className="astra-subtitle">{t('panel.subtitle')}</p>
        </div>
        <button type="button" className="astra-iconbtn" aria-label={t('panel.close')} onClick={() => setOpen(false)}><CloseIcon /></button>
      </div>
      {loadError && !snap ? (
        <div className="astra-error" role="alert">{loadError}</div>
      ) : !snap ? (
        <div className="astra-note"><span className="astra-spinner" aria-hidden="true" /> {t('settings.loading')}</div>
      ) : snap.record ? renderRecord() : renderCreation()}
    </div>,
    document.body,
  ) : null;

  return (
    <div ref={rootRef} className="astra-scope astra-dock">
      <button
        ref={buttonRef}
        type="button"
        className="astra-pill"
        data-phase={phase}
        aria-label={pillTitle}
        aria-haspopup={phase === 'off' || phase === 'pending' ? undefined : 'dialog'}
        aria-expanded={open}
        aria-pressed={phase === 'pending' ? true : undefined}
        title={open ? undefined : (phase === 'pending' ? t('dock.pendingHint') : phase === 'off' ? t('dock.offHint') : pillTitle)}
        onClick={() => void onPillClick()}
      >
        <span className="astra-inf" aria-hidden="true">∞</span>
        <span className="astra-pill-label">{pillLabel}</span>
        {elapsed !== '' ? <span className="astra-pill-time">{elapsed}</span> : null}
      </button>
      {phase === 'off' || phase === 'pending' || isTerminalPhase(phase) ? (
        <button
          type="button"
          className="astra-gear"
          aria-label={t('dock.advanced')}
          title={t('dock.advanced')}
          aria-expanded={open}
          onClick={() => (open ? setOpen(false) : openPanel())}
        >
          <svg width="9" height="9" viewBox="0 0 9 9" fill="none" aria-hidden="true">
            <path d="M1.5 3.25L4.5 6.25L7.5 3.25" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      ) : null}
      {panel}
      {actionError && !open ? <div className="astra-toast" role="alert">{actionError}</div> : null}
    </div>
  );
}
