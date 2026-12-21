import React from 'react';
import { detectLocale, translate } from '../shared/i18n.ts';
import { mountStyles } from './styles.ts';
import { AstraDock } from './AstraDock.tsx';
import { AstraSettings } from './AstraSettings.tsx';

export const name = 'astra-mode-client';
export const inject = ['slots'] as const;

function DockSlot(props: { sessionId?: unknown }) {
  const sessionId = typeof props?.sessionId === 'string' ? props.sessionId : undefined;
  if (!sessionId) return null;
  return <AstraDock sessionId={sessionId} />;
}

function SettingsSlot() {
  return <AstraSettings />;
}

function settingsLabel(): string {
  return translate(detectLocale(), 'settings.title');
}

export function apply(ctx: any) {
  const slots = ctx.slots ?? (typeof ctx.get === 'function' ? ctx.get('slots') : undefined);
  if (!slots?.inject || !slots?.register) return;

  const disposeStyles = mountStyles();
  const disposers: Array<() => void> = [];

  const track = (result: unknown) => {
    if (typeof result === 'function') disposers.push(result as () => void);
  };

  try {
    track(slots.inject('conversation.input.left', () =>
      slots.register(
        {
          name: 'conversation.input.left',
          id: 'astra-mode',
          order: 10,
          inject: (sessionId: string) => ({ sessionId }),
        },
        DockSlot,
      ),
    ));
    track(slots.inject('settings.section', () =>
      slots.register(
        {
          name: 'settings.section',
          id: 'astra-mode',
          order: 85,
          label: settingsLabel,
          inject: () => ({}),
        },
        SettingsSlot,
      ),
    ));
  } catch (err) {
    // A failed second registration must not leave the first one (and its stylesheet) behind.
    for (const dispose of disposers.splice(0).reverse()) {
      try {
        dispose();
      } catch {
        // best-effort rollback
      }
    }
    disposeStyles();
    throw err;
  }

  const cleanup = () => {
    for (const dispose of disposers.splice(0).reverse()) {
      try {
        dispose();
      } catch {
        // best-effort teardown
      }
    }
    disposeStyles();
  };

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => cleanup);
  }
}
