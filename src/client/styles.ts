export const STYLE_ID = 'astra-mode-styles';

const CSS = `
.astra-scope {
  --astra-font: ui-sans-serif, system-ui, -apple-system, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  --astra-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, "Cascadia Mono", "Liberation Mono", monospace;
  /* Follow the host's color-scheme (DSH sets it on the root), not the OS preference. */
  --astra-surface: light-dark(#ffffff, #1c1c19);
  --astra-surface-2: light-dark(#f7f7f5, #242420);
  --astra-surface-3: light-dark(#f0f0ed, #2d2d28);
  --astra-border: light-dark(rgba(22, 22, 22, 0.10), rgba(244, 244, 240, 0.09));
  --astra-border-strong: light-dark(rgba(22, 22, 22, 0.16), rgba(244, 244, 240, 0.16));
  --astra-text: light-dark(#1f1f1c, #f3f2ed);
  --astra-text-2: light-dark(#3f3f3a, #d5d4cd);
  --astra-muted: light-dark(#6e6e66, #a3a299);
  --astra-accent: light-dark(#b85632, #e79575);
  --astra-accent-soft: light-dark(rgba(184, 86, 50, 0.10), rgba(231, 149, 117, 0.14));
  --astra-accent-contrast: light-dark(#ffffff, #20140f);
  --astra-green: light-dark(#2f7a4f, #7fbf9a);
  --astra-green-soft: light-dark(rgba(47, 122, 79, 0.10), rgba(127, 191, 154, 0.12));
  --astra-amber: light-dark(#9a5b13, #fbbf24);
  --astra-amber-soft: light-dark(rgba(154, 91, 19, 0.10), rgba(251, 191, 36, 0.12));
  --astra-red: light-dark(#b92d2a, #f87171);
  --astra-red-soft: light-dark(rgba(185, 45, 42, 0.08), rgba(248, 113, 113, 0.12));
  --astra-code-bg: light-dark(#f1f1ee, rgba(255, 255, 255, 0.06));
  --astra-hover: light-dark(rgba(22, 22, 22, 0.055), rgba(255, 255, 255, 0.07));
  --astra-chip-bg: light-dark(rgba(22, 22, 22, 0.055), rgba(255, 255, 255, 0.07));
  --astra-input-bg: light-dark(#ffffff, #161613);
}

/* ── composer toolbar ∞ control ─────────────────────────────────── */
/* Inherit the host's text color so the control belongs in either a light or dark composer. */
.astra-dock {
  display: inline-flex; align-items: center; gap: 0; position: relative;
  box-sizing: border-box; height: 28px; color: inherit;
  border: 1px solid color-mix(in srgb, currentColor 15%, transparent);
  border-radius: 8px; background: color-mix(in srgb, currentColor 3%, transparent);
  font-family: var(--astra-font); vertical-align: middle; flex: none;
  transition: background .15s ease, border-color .15s ease;
}
.astra-dock:hover { background: color-mix(in srgb, currentColor 6%, transparent); border-color: color-mix(in srgb, currentColor 22%, transparent); }
.astra-pill {
  display: inline-flex; align-items: center; gap: 5px; box-sizing: border-box; height: 26px; padding: 0 8px 0 6px;
  border: 0; border-radius: 7px; background: transparent; color: inherit; opacity: .78;
  cursor: pointer; font-family: var(--astra-font); font-size: 12.5px; font-weight: 550; line-height: 1;
  transition: background .15s ease, color .15s ease, opacity .15s ease;
  user-select: none; -webkit-appearance: none; appearance: none;
}
.astra-pill:hover { background: color-mix(in srgb, currentColor 8%, transparent); opacity: 1; }
.astra-pill:active { transform: translateY(.5px); }
.astra-pill:focus-visible, .astra-btn:focus-visible, .astra-iconbtn:focus-visible, .astra-linkbtn:focus-visible, .astra-gear:focus-visible { outline: 2px solid var(--astra-accent); outline-offset: 1px; }
.astra-pill .astra-inf {
  width: 16px; height: 16px; display: grid; place-items: center;
  font-size: 16px; font-weight: 650; line-height: 1; letter-spacing: 0; color: inherit;
}
.astra-pill[data-phase="pending"] { color: var(--astra-accent); background: color-mix(in srgb, var(--astra-accent) 10%, transparent); opacity: 1; }
.astra-pill[data-phase="running"] { color: var(--astra-accent); background: color-mix(in srgb, var(--astra-accent) 9%, transparent); opacity: 1; }
.astra-pill[data-phase="running"] .astra-inf { animation: astra-pulse 2.2s ease-in-out infinite; }
.astra-pill[data-phase="paused"] { color: var(--astra-amber); opacity: 1; }
.astra-pill[data-phase="complete-verified"], .astra-pill[data-phase="complete-by-human"] { color: var(--astra-green); opacity: 1; }
.astra-pill[data-phase="complete-unverified"] { color: var(--astra-amber); opacity: 1; }
.astra-pill[data-phase="blocked"] { color: var(--astra-red); opacity: 1; }
.astra-pill-label { max-width: 124px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.astra-pill-time { font-size: 11px; font-weight: 500; font-variant-numeric: tabular-nums; opacity: .72; }
.astra-gear {
  display: inline-grid; place-items: center; box-sizing: border-box; width: 22px; height: 26px; padding: 0;
  border: 0; border-left: 1px solid color-mix(in srgb, currentColor 14%, transparent);
  border-radius: 0 7px 7px 0; background: transparent; color: inherit; opacity: .55;
  cursor: pointer; transition: background .15s ease, opacity .15s ease;
}
.astra-gear:hover { background: color-mix(in srgb, currentColor 8%, transparent); opacity: 1; }
.astra-gear svg { transition: transform .15s ease; }
.astra-gear[aria-expanded="true"] { opacity: 1; }
.astra-gear[aria-expanded="true"] svg { transform: rotate(180deg); }
.astra-toast {
  position: absolute; bottom: calc(100% + 8px); left: 0; z-index: 2147483001;
  box-sizing: border-box; width: max-content; max-width: 340px; padding: 8px 10px;
  border-radius: 9px; border: 1px solid color-mix(in srgb, var(--astra-red) 42%, var(--astra-border));
  background: var(--astra-surface); color: var(--astra-red);
  box-shadow: 0 8px 24px rgba(0, 0, 0, .18);
  font-family: var(--astra-font); font-size: 12px; line-height: 1.45; font-weight: 500;
  white-space: normal; text-align: left;
}
@keyframes astra-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: .45; }
}
@media (prefers-reduced-motion: reduce) {
  .astra-pill[data-phase="running"] .astra-inf { animation: none; }
  .astra-spinner { animation: none !important; }
}

/* ── popover panel ──────────────────────────────────────────────── */
.astra-panel {
  box-sizing: border-box; font-family: var(--astra-font); font-size: 13px; line-height: 1.5;
  background: var(--astra-surface); color: var(--astra-text);
  border: 1px solid var(--astra-border-strong); border-radius: 16px; padding: 15px 16px 14px;
  box-shadow: 0 18px 48px rgba(0, 0, 0, .24), 0 2px 8px rgba(0, 0, 0, .10);
  overflow-y: auto; overscroll-behavior: contain;
}
.astra-panel * { box-sizing: border-box; }
.astra-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; margin-bottom: 12px; }
.astra-title { margin: 0; font-size: 15px; font-weight: 650; letter-spacing: .01em; display: flex; align-items: center; gap: 8px; }
.astra-title .astra-title-inf { width: 22px; height: 22px; border-radius: 50%; display: inline-grid; place-items: center; background: var(--astra-accent-soft); color: var(--astra-accent); font-size: 17px; font-weight: 700; line-height: 1; }
.astra-subtitle { margin: 3px 0 0; font-size: 12px; color: var(--astra-muted); }
.astra-iconbtn { flex: none; width: 26px; height: 26px; border-radius: 8px; border: none; background: transparent; color: var(--astra-muted); cursor: pointer; display: grid; place-items: center; }
.astra-iconbtn:hover { background: var(--astra-hover); color: var(--astra-text); }

.astra-stack { display: flex; flex-direction: column; gap: 11px; }
.astra-field > label, .astra-field-label { display: block; font-size: 12px; font-weight: 600; color: var(--astra-text-2); margin-bottom: 5px; }
.astra-input, .astra-textarea {
  display: block; width: 100%; background: var(--astra-input-bg); color: var(--astra-text);
  border: 1px solid var(--astra-border-strong); border-radius: 10px; padding: 8px 10px;
  font-family: var(--astra-font); font-size: 13px; line-height: 1.45; outline: none;
  transition: border-color .15s ease, box-shadow .15s ease;
}
.astra-textarea { min-height: 66px; resize: vertical; }
.astra-input.astra-mono { font-family: var(--astra-mono); font-size: 12px; }
.astra-input:focus, .astra-textarea:focus { border-color: var(--astra-accent); box-shadow: 0 0 0 3px var(--astra-accent-soft); }
.astra-input:disabled, .astra-textarea:disabled { opacity: .6; cursor: not-allowed; }
.astra-hint { margin: 5px 0 0; font-size: 11.5px; color: var(--astra-muted); }
.astra-grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.astra-advanced { display: flex; flex-direction: column; gap: 10px; padding: 11px; border-radius: 12px; background: var(--astra-surface-2); border: 1px solid var(--astra-border); }

.astra-empty-title { font-size: 13.5px; font-weight: 650; margin-bottom: 3px; }
.astra-empty-desc { font-size: 12.5px; color: var(--astra-muted); margin-bottom: 12px; }
.astra-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 32px; padding: 0 13px;
  border-radius: 9px; border: 1px solid var(--astra-border-strong); background: var(--astra-surface); color: var(--astra-text);
  font-family: var(--astra-font); font-size: 12.5px; font-weight: 600; line-height: 1; cursor: pointer; white-space: nowrap;
  transition: background .15s ease, border-color .15s ease, filter .15s ease, opacity .15s ease;
  -webkit-appearance: none; appearance: none;
}
.astra-btn:hover:not(:disabled) { background: var(--astra-hover); }
.astra-btn:disabled { opacity: .5; cursor: not-allowed; }
.astra-btn.astra-primary { background: var(--astra-accent); border-color: transparent; color: var(--astra-accent-contrast); }
.astra-btn.astra-primary:hover:not(:disabled) { filter: brightness(1.07); background: var(--astra-accent); }
.astra-btn.astra-danger { color: var(--astra-red); border-color: color-mix(in srgb, var(--astra-red) 42%, transparent); background: transparent; }
.astra-btn.astra-danger:hover:not(:disabled) { background: var(--astra-red-soft); }
.astra-btn.astra-ghost { border-color: transparent; background: transparent; color: var(--astra-text-2); }
.astra-btn.astra-ghost:hover:not(:disabled) { background: var(--astra-hover); color: var(--astra-text); }
.astra-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 13px; }
.astra-linkbtn { border: none; background: none; padding: 0; color: var(--astra-accent); font-family: var(--astra-font); font-size: 12px; font-weight: 600; cursor: pointer; }
.astra-linkbtn:hover { text-decoration: underline; }

.astra-badge { display: inline-flex; align-items: center; gap: 5px; height: 22px; padding: 0 8px; border-radius: 999px; font-size: 11.5px; font-weight: 600; background: var(--astra-chip-bg); color: var(--astra-text-2); white-space: nowrap; }
.astra-badge.astra-badge-green { background: var(--astra-green-soft); color: var(--astra-green); }
.astra-badge.astra-badge-amber { background: var(--astra-amber-soft); color: var(--astra-amber); }
.astra-badge.astra-badge-red { background: var(--astra-red-soft); color: var(--astra-red); }
.astra-badge.astra-badge-blue { background: var(--astra-accent-soft); color: var(--astra-accent); }
.astra-chip { display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px; color: var(--astra-text-2); background: var(--astra-chip-bg); border-radius: 8px; padding: 4px 8px; }
.astra-meta-row { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.astra-kv { margin-top: 10px; }
.astra-k { font-size: 11px; font-weight: 600; color: var(--astra-muted); margin-bottom: 4px; letter-spacing: .02em; }
.astra-objective { font-size: 13px; font-weight: 500; white-space: pre-wrap; word-break: break-word; background: var(--astra-surface-2); border: 1px solid var(--astra-border); border-radius: 10px; padding: 8px 10px; max-height: 112px; overflow-y: auto; }
.astra-code { font-family: var(--astra-mono); font-size: 12px; background: var(--astra-code-bg); border: 1px solid var(--astra-border); padding: 7px 9px; border-radius: 8px; white-space: pre-wrap; word-break: break-all; }
.astra-note { font-size: 12px; border-radius: 10px; padding: 8px 10px; background: var(--astra-surface-2); border: 1px solid var(--astra-border); color: var(--astra-text-2); }
.astra-note.astra-amber { background: var(--astra-amber-soft); border-color: color-mix(in srgb, var(--astra-amber) 30%, transparent); color: var(--astra-text); }
.astra-note.astra-red { background: var(--astra-red-soft); border-color: color-mix(in srgb, var(--astra-red) 30%, transparent); color: var(--astra-text); }
.astra-note.astra-green { background: var(--astra-green-soft); border-color: color-mix(in srgb, var(--astra-green) 28%, transparent); color: var(--astra-text); }
.astra-error { font-size: 12px; border-radius: 10px; padding: 8px 10px; background: var(--astra-red-soft); border: 1px solid color-mix(in srgb, var(--astra-red) 32%, transparent); color: var(--astra-red); word-break: break-word; }
.astra-verify-card { border: 1px solid var(--astra-border); background: var(--astra-surface-2); border-radius: 12px; padding: 10px; }
.astra-verify-head { display: flex; flex-wrap: wrap; align-items: center; gap: 7px; }
.astra-verify-meta { font-size: 11.5px; color: var(--astra-muted); font-variant-numeric: tabular-nums; }
.astra-tail { margin: 8px 0 0; padding: 8px 10px; background: var(--astra-code-bg); border: 1px solid var(--astra-border); border-radius: 8px; font-family: var(--astra-mono); font-size: 11.5px; line-height: 1.5; white-space: pre-wrap; word-break: break-word; max-height: 148px; overflow-y: auto; color: var(--astra-text); }
.astra-confirm { display: flex; flex-direction: column; gap: 8px; border: 1px solid color-mix(in srgb, var(--astra-amber) 35%, transparent); background: var(--astra-amber-soft); border-radius: 11px; padding: 10px; font-size: 12px; color: var(--astra-text); margin-top: 10px; }
.astra-footer { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; margin-top: 13px; padding-top: 10px; border-top: 1px solid var(--astra-border); font-size: 11px; color: var(--astra-muted); }
.astra-spinner { display: inline-block; width: 12px; height: 12px; border-radius: 50%; border: 2px solid currentColor; border-right-color: transparent; animation: astra-spin .8s linear infinite; vertical-align: -2px; }
@keyframes astra-spin { to { transform: rotate(360deg); } }

/* ── settings page ──────────────────────────────────────────────── */
.astra-settings { box-sizing: border-box; font-family: var(--astra-font); color: var(--astra-text); max-width: 780px; display: flex; flex-direction: column; gap: 16px; padding: 4px 2px 28px; font-size: 13px; line-height: 1.55; }
.astra-settings * { box-sizing: border-box; }
.astra-settings-head h2 { margin: 0 0 5px; font-size: 19px; font-weight: 650; letter-spacing: .01em; color: var(--astra-text); display: flex; align-items: center; gap: 9px; }
.astra-settings-head h2 .astra-title-inf { width: 24px; height: 24px; border-radius: 50%; display: inline-grid; place-items: center; background: var(--astra-accent-soft); color: var(--astra-accent); font-size: 18px; font-weight: 700; line-height: 1; }
.astra-settings-head p { margin: 0; font-size: 12.5px; color: var(--astra-muted); }
.astra-card { display: flex; flex-direction: column; gap: 12px; border: 1px solid var(--astra-border); background: var(--astra-surface-2); border-radius: 14px; padding: 14px 16px; }
.astra-card h3 { margin: 0; font-size: 13px; font-weight: 650; color: var(--astra-text); }
.astra-settings .astra-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 12px; }
.astra-check { display: flex; align-items: flex-start; gap: 8px; font-size: 13px; color: var(--astra-text); }
.astra-check input { width: 15px; height: 15px; margin-top: 2px; accent-color: var(--astra-accent); flex: none; }
.astra-save-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.astra-saved { font-size: 12px; font-weight: 600; color: var(--astra-green); }
.astra-about { font-size: 12px; color: var(--astra-muted); display: flex; flex-direction: column; gap: 4px; }
.astra-about a { color: var(--astra-accent); text-decoration: none; }
.astra-about a:hover { text-decoration: underline; }
`;

/** One reference count per actual <style> element, so an externally removed node never poisons a later mount. */
const styleRefs = new WeakMap<HTMLStyleElement, number>();

/**
 * Injects the plugin stylesheet once. Reference-counted so that a second mount
 * (for example a hot reload or two client entries) does not lose the styles
 * when only one of them is disposed. The returned disposer is idempotent.
 */
export function mountStyles(): () => void {
  if (typeof document === 'undefined') return () => undefined;
  let el = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement('style');
    el.id = STYLE_ID;
    el.textContent = CSS;
    document.head.appendChild(el);
  }
  const target = el;
  styleRefs.set(target, (styleRefs.get(target) ?? 0) + 1);
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    const left = Math.max(0, (styleRefs.get(target) ?? 1) - 1);
    if (left > 0) {
      styleRefs.set(target, left);
      return;
    }
    styleRefs.delete(target);
    if (target.parentNode) target.parentNode.removeChild(target);
  };
}
