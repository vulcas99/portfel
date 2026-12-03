import { useSyncExternalStore } from 'react';
import { formatMoney } from '../lib/money';
import { Icon } from './ui';
import { lsGet, lsSet } from './helpers';

/**
 * Ukrywanie sald kont. Ustawienie jest tylko na tym urządzeniu (localStorage) – nie jest synchronizowane,
 * bo zależy od tego, kto patrzy na ekran, a nie od danych Portfela.
 */
const KEY_HIDDEN = 'balancesHidden';
const KEY_ON_START = 'hideBalancesOnStart';

let hidden: boolean = lsGet<boolean>(KEY_ON_START, false) ? true : lsGet<boolean>(KEY_HIDDEN, false);
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((l) => l());
}

export function setBalancesHidden(v: boolean): void {
  hidden = v;
  lsSet(KEY_HIDDEN, v);
  emit();
}

export function getHideOnStart(): boolean {
  return lsGet<boolean>(KEY_ON_START, false);
}

export function setHideOnStart(v: boolean): void {
  lsSet(KEY_ON_START, v);
  emit();
}

export function useBalancesHidden(): boolean {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => hidden,
  );
}

export const MASK = '••••';

/** Saldo rachunku lub sumy – ukrywane przyciskiem oka. */
export function Balance({ value, currency, className = '', sign = false }: { value: number; currency: string; className?: string; sign?: boolean }) {
  const hide = useBalancesHidden();
  if (hide) {
    return (
      <span className={`num ${className}`} role="img" aria-label="Kwota ukryta">
        {MASK}
      </span>
    );
  }
  return <span className={`num ${className}`}>{formatMoney(value, currency, sign ? { sign: true } : undefined)}</span>;
}

export function EyeButton({ className = '' }: { className?: string }) {
  const hide = useBalancesHidden();
  return (
    <button
      type="button"
      className={`eye-btn ${className}`}
      aria-pressed={hide}
      aria-label={hide ? 'Pokaż salda' : 'Ukryj salda'}
      title={hide ? 'Pokaż salda' : 'Ukryj salda'}
      onClick={() => setBalancesHidden(!hide)}
    >
      <Icon name={hide ? 'eyeoff' : 'eye'} size={20} />
    </button>
  );
}
