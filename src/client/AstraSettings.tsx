import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { AstraConfig, ConfigUpdate } from '../shared/types.ts';
import { VERSION } from '../shared/types.ts';
import { detectLocale, hasKey, translate } from '../shared/i18n.ts';
import { ClientError, fetchConfig, saveConfig } from './api.ts';

interface SettingsForm {
  defaultVerify: string;
  wall: string;
  stall: string;
  rounds: string;
  verifyFailures: string;
  timeoutSec: string;
  progressTools: string;
  promptHint: boolean;
}

function formFrom(config: AstraConfig): SettingsForm {
  return {
    defaultVerify: config.defaultVerifyCommand,
    wall: String(config.defaultMaxWallMinutes),
    stall: String(config.defaultMaxStallRounds),
    rounds: String(config.defaultMaxGoalRounds),
    verifyFailures: String(config.defaultMaxVerifyFailures),
    timeoutSec: String(Math.round(config.verifyTimeoutMs / 1000)),
    progressTools: config.progressTools.join(', '),
    promptHint: config.promptHint,
  };
}

function parseNumber(text: string): number | undefined {
  const trimmed = text.trim();
  if (trimmed === '') return undefined;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : undefined;
}

function parseTools(text: string): string[] {
  const seen = new Set<string>();
  for (const part of text.split(/[\s,，]+/u)) {
    const name = part.trim();
    if (name !== '') seen.add(name);
  }
  return [...seen];
}

function errorInfo(locale: 'zh' | 'en', err: unknown): string {
  if (err instanceof ClientError) {
    const key = `error.${err.code}`;
    if (hasKey(key)) return translate(locale, key, { detail: err.message });
    return translate(locale, 'error.GENERIC', { detail: `${err.code}: ${err.message}` });
  }
  return translate(locale, 'error.GENERIC', { detail: err instanceof Error ? err.message : String(err) });
}

export function AstraSettings() {
  const locale = useMemo(() => detectLocale(), []);
  const t = useCallback((key: string, vars?: Record<string, string | number>) => translate(locale, key, vars), [locale]);
  const ids = useId();

  const [config, setConfig] = useState<AstraConfig | null>(null);
  const [form, setForm] = useState<SettingsForm | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);

  const load = useCallback(() => {
    setLoadError(null);
    fetchConfig()
      .then(result => {
        if (!mounted.current) return;
        setConfig(result.config);
        setForm(formFrom(result.config));
      })
      .catch(err => {
        if (mounted.current) setLoadError(errorInfo(locale, err));
      });
  }, [locale]);

  useEffect(() => {
    mounted.current = true;
    load();
    return () => {
      mounted.current = false;
      if (savedTimer.current) clearTimeout(savedTimer.current);
    };
  }, [load]);

  const set = <K extends keyof SettingsForm>(key: K, value: SettingsForm[K]) => {
    setSaved(false);
    setForm(prev => (prev ? { ...prev, [key]: value } : prev));
  };

  const submit = async () => {
    if (!form || !config || saving) return;
    setSaveError(null);
    const tools = parseTools(form.progressTools);
    if (tools.length === 0) {
      setSaveError(t('error.VALIDATION', { detail: t('settings.progressTools') }));
      return;
    }
    const timeoutSec = parseNumber(form.timeoutSec);
    const patch: ConfigUpdate = {
      defaultVerifyCommand: form.defaultVerify,
      defaultMaxWallMinutes: parseNumber(form.wall),
      defaultMaxStallRounds: parseNumber(form.stall),
      defaultMaxGoalRounds: parseNumber(form.rounds),
      defaultMaxVerifyFailures: parseNumber(form.verifyFailures),
      verifyTimeoutMs: timeoutSec === undefined ? undefined : Math.round(timeoutSec * 1000),
      progressTools: tools,
      promptHint: form.promptHint,
    };
    setSaving(true);
    try {
      const result = await saveConfig(patch);
      if (!mounted.current) return;
      setConfig(result.config);
      setForm(formFrom(result.config));
      setSaved(true);
      if (savedTimer.current) clearTimeout(savedTimer.current);
      savedTimer.current = setTimeout(() => {
        if (mounted.current) setSaved(false);
      }, 2400);
    } catch (err) {
      if (mounted.current) setSaveError(errorInfo(locale, err));
    } finally {
      if (mounted.current) setSaving(false);
    }
  };

  return (
    <div className="astra-scope astra-settings">
      <div className="astra-settings-head">
        <h2><span className="astra-title-inf" aria-hidden="true">∞</span>{t('settings.title')}</h2>
        <p>{t('settings.desc')}</p>
      </div>

      {loadError && !config ? (
        <div className="astra-error" role="alert">
          {loadError}{' '}
          <button type="button" className="astra-linkbtn" onClick={load}>{t('btn.retry')}</button>
        </div>
      ) : !form || !config ? (
        <div className="astra-note"><span className="astra-spinner" aria-hidden="true" /> {t('settings.loading')}</div>
      ) : (
        <>
          <div className="astra-card">
            <h3>{t('settings.defaults')}</h3>
            <div className="astra-field">
              <label htmlFor={`${ids}-default-verify`}>{t('settings.defaultVerify')}</label>
              <input id={`${ids}-default-verify`} className="astra-input astra-mono" type="text" spellCheck={false} autoComplete="off" value={form.defaultVerify} placeholder={t('placeholder.verify')} onChange={e => set('defaultVerify', e.target.value)} />
              <p className="astra-hint">{t('settings.hint.defaultVerify')}</p>
            </div>
            <div className="astra-grid">
              <div className="astra-field">
                <label htmlFor={`${ids}-wall`}>{t('settings.defaultWall')}</label>
                <input id={`${ids}-wall`} className="astra-input" type="number" min={0} max={config.maxWallMinutesCeil} value={form.wall} onChange={e => set('wall', e.target.value)} />
              </div>
              <div className="astra-field">
                <label htmlFor={`${ids}-stall`}>{t('settings.defaultStall')}</label>
                <input id={`${ids}-stall`} className="astra-input" type="number" min={0} max={config.maxStallRoundsCeil} value={form.stall} onChange={e => set('stall', e.target.value)} />
              </div>
              <div className="astra-field">
                <label htmlFor={`${ids}-rounds`}>{t('settings.defaultRounds')}</label>
                <input id={`${ids}-rounds`} className="astra-input" type="number" min={1} max={config.maxGoalRoundsCeil} value={form.rounds} onChange={e => set('rounds', e.target.value)} />
              </div>
              <div className="astra-field">
                <label htmlFor={`${ids}-verify-failures`}>{t('settings.defaultVerifyFailures')}</label>
                <input id={`${ids}-verify-failures`} className="astra-input" type="number" min={0} max={config.maxVerifyFailuresCeil} value={form.verifyFailures} onChange={e => set('verifyFailures', e.target.value)} />
              </div>
              <div className="astra-field">
                <label htmlFor={`${ids}-timeout`}>{t('settings.verifyTimeout')}</label>
                <input id={`${ids}-timeout`} className="astra-input" type="number" min={5} max={Math.round(config.verifyTimeoutCeilMs / 1000)} value={form.timeoutSec} onChange={e => set('timeoutSec', e.target.value)} />
              </div>
            </div>
            <div className="astra-field">
              <label htmlFor={`${ids}-tools`}>{t('settings.progressTools')}</label>
              <input id={`${ids}-tools`} className="astra-input astra-mono" type="text" spellCheck={false} autoComplete="off" value={form.progressTools} onChange={e => set('progressTools', e.target.value)} />
              <p className="astra-hint">{t('settings.hint.progressTools')}</p>
            </div>
            <label className="astra-check" htmlFor={`${ids}-prompt`}>
              <input id={`${ids}-prompt`} type="checkbox" checked={form.promptHint} onChange={e => set('promptHint', e.target.checked)} />
              <span>
                {t('settings.promptHint')}
                <span className="astra-hint" style={{ display: 'block' }}>{t('settings.hint.promptHint')}</span>
              </span>
            </label>
            {saveError ? <div className="astra-error" role="alert">{saveError}</div> : null}
            <div className="astra-save-row">
              <button type="button" className="astra-btn astra-primary" disabled={saving} onClick={() => void submit()}>
                {saving ? <span className="astra-spinner" aria-hidden="true" /> : null}
                {saving ? t('btn.saving') : t('settings.save')}
              </button>
              {saved ? <span className="astra-saved" role="status">✓ {t('settings.saved')}</span> : null}
            </div>
          </div>

          <div className="astra-card">
            <h3>{t('settings.about')}</h3>
            <div className="astra-about">
              <span>Astra Mode · {t('settings.version', { v: VERSION })} · MIT</span>
              <span>{t('settings.note')}</span>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
