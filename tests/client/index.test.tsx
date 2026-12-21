import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup } from '@testing-library/react';
import React from 'react';
import { apply, inject, name } from '../../src/client/index.tsx';
import { AstraDock } from '../../src/client/AstraDock.tsx';
import { AstraSettings } from '../../src/client/AstraSettings.tsx';
import { STYLE_ID, mountStyles } from '../../src/client/styles.ts';

function makeSlots(options: { throwOnRegister?: number } = {}) {
  const slotCalls: string[] = [];
  const disposerCalls: string[] = [];
  const registrations: Array<{ def: any; component: any }> = [];
  let registerCount = 0;
  const slots = {
    inject(slotName: string, fn: () => any) {
      slotCalls.push(slotName);
      return fn();
    },
    register(def: any, component: any) {
      registerCount += 1;
      registrations.push({ def, component });
      if (options.throwOnRegister === registerCount) throw new Error('slot register failed');
      return () => { disposerCalls.push(def.id); };
    },
  };
  return { slots, slotCalls, disposerCalls, registrations };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.getElementById(STYLE_ID)?.remove();
});

describe('client entry', () => {
  it('registers the composer toolbar control and the settings section, and tears everything down', () => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('zh-CN');
    expect(name).toBe('astra-mode-client');
    expect(inject).toEqual(['slots']);

    const { slots, slotCalls, disposerCalls, registrations } = makeSlots();
    let cleanupFn: (() => void) | undefined;
    const ctx = { slots, effect(fn: () => any) { cleanupFn = fn(); } };
    apply(ctx);

    expect(slotCalls).toEqual(['conversation.input.left', 'settings.section']);
    expect(registrations).toHaveLength(2);
    const dock = registrations[0]!;
    const settings = registrations[1]!;
    expect(dock.def).toMatchObject({ name: 'conversation.input.left', id: 'astra-mode', order: 10 });
    expect(dock.def.inject('s1')).toEqual({ sessionId: 's1' });
    expect(dock.component).toBeTypeOf('function');
    expect(dock.component({})).toBeNull();
    expect(dock.component({ sessionId: 42 })).toBeNull();
    const dockEl = dock.component({ sessionId: 's1' });
    expect(dockEl.type).toBe(AstraDock);
    expect(dockEl.props).toEqual({ sessionId: 's1' });

    expect(settings.def).toMatchObject({ name: 'settings.section', id: 'astra-mode', order: 85 });
    expect(settings.def.label()).toBe('Astra 持久模式');
    expect(settings.def.inject()).toEqual({});
    const settingsEl = settings.component();
    expect(settingsEl.type).toBe(AstraSettings);

    const style = document.getElementById(STYLE_ID);
    expect(style).toBeTruthy();
    expect(style?.tagName).toBe('STYLE');
    expect(style?.textContent).toContain('.astra-pill');

    expect(cleanupFn).toBeTypeOf('function');
    cleanupFn!();
    expect(disposerCalls).toEqual(['astra-mode', 'astra-mode']);
    expect(document.getElementById(STYLE_ID)).toBeNull();
    expect(() => cleanupFn!()).not.toThrow();
  });

  it('reads the slots service through ctx.get when it is not a direct property', () => {
    const { slots, registrations } = makeSlots();
    const ctx = { get(key: string) { return key === 'slots' ? slots : undefined; } };
    expect(() => apply(ctx)).not.toThrow();
    expect(registrations).toHaveLength(2);
    expect(document.getElementById(STYLE_ID)).toBeTruthy();
  });

  it('does nothing when no slots service is available', () => {
    expect(() => apply({})).not.toThrow();
    expect(() => apply({ get: () => undefined })).not.toThrow();
    expect(document.getElementById(STYLE_ID)).toBeNull();
  });

  it('rolls back the stylesheet and earlier registrations when a later registration throws', () => {
    const { slots, disposerCalls } = makeSlots({ throwOnRegister: 2 });
    expect(() => apply({ slots })).toThrow('slot register failed');
    expect(disposerCalls).toEqual(['astra-mode']);
    expect(document.getElementById(STYLE_ID)).toBeNull();
  });

  it('keeps the stylesheet while another mount is still active', () => {
    const first = mountStyles();
    const second = mountStyles();
    expect(document.querySelectorAll(`#${STYLE_ID}`)).toHaveLength(1);
    first();
    first();
    expect(document.getElementById(STYLE_ID)).toBeTruthy();
    second();
    expect(document.getElementById(STYLE_ID)).toBeNull();
  });
});
