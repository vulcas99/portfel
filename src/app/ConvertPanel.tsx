import { useMemo, useState } from 'react';
import { useData } from './data';
import { Field, Icon, Money, useToast } from './ui';
import { convertToTransfer, convertTransferToTx } from '../lib/repo';
import { parseAmount } from '../lib/money';
import { diffDays, formatDatePL } from '../lib/dates';
import type { Transaction } from '../types';

/** Zamiana wydatku/przychodu na transfer oraz transferu na zwykłą operację. */
export function ConvertPanel({ tx, onDone }: { tx: Transaction; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  if (tx.kind === 'adjustment') return null;
  const isTransfer = tx.kind === 'transfer';
  return (
    <div className="card" style={{ padding: 12 }}>
      <button type="button" className="btn small" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="swap" size={16} /> {isTransfer ? 'Zamień na wydatek / przychód' : 'Zamień na transfer'}
      </button>
      {open ? isTransfer ? <ToPlain tx={tx} onDone={onDone} /> : <ToTransfer tx={tx} onDone={onDone} /> : null}
    </div>
  );
}

function ToTransfer({ tx, onDone }: { tx: Transaction; onDone: () => void }) {
  const { accounts, activeAccounts, accountById, allTxs } = useData();
  const toast = useToast();
  const candidates = useMemo(
    () =>
      allTxs
        .filter(
          (t) =>
            t.id !== tx.id &&
            !t.deletedAt &&
            (t.kind === 'income' || t.kind === 'expense') &&
            t.accountId !== tx.accountId &&
            Math.sign(t.amount) === -Math.sign(tx.amount) &&
            Math.abs(diffDays(t.date, tx.date)) <= 5,
        )
        .sort((a, b) => Math.abs(diffDays(a.date, tx.date)) - Math.abs(diffDays(b.date, tx.date)) || Math.abs(Math.abs(a.amount) - Math.abs(tx.amount)) - Math.abs(Math.abs(b.amount) - Math.abs(tx.amount)))
        .slice(0, 8),
    [allTxs, tx],
  );
  const others = (activeAccounts.length ? activeAccounts : accounts).filter((a) => a.id !== tx.accountId);
  const [mode, setMode] = useState<'link' | 'new'>(candidates.length ? 'link' : 'new');
  const [linkId, setLinkId] = useState(candidates[0]?.id ?? '');
  const [toId, setToId] = useState(others[0]?.id ?? '');
  const [amountStr, setAmountStr] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const toAcc = accountById.get(toId);
  const cross = mode === 'new' && !!toAcc && toAcc.currency !== tx.currency;
  const out = tx.amount < 0;

  async function apply() {
    setError(null);
    setBusy(true);
    try {
      if (mode === 'link') {
        if (!linkId) throw new Error('Wybierz operację po drugiej stronie');
        await convertToTransfer(tx.id, { linkTxId: linkId });
      } else {
        if (!toId) throw new Error('Wybierz rachunek');
        let otherAmount: number | undefined;
        if (cross) {
          const v = parseAmount(amountStr);
          if (v === null || v === 0) throw new Error(`Podaj kwotę w ${toAcc?.currency} po drugiej stronie`);
          otherAmount = Math.abs(v);
        }
        await convertToTransfer(tx.id, { toAccountId: toId, otherAmount });
      }
      toast('Zamieniono na transfer');
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack" style={{ marginTop: 12 }}>
      <p className="muted small">
        Transfer przenosi pieniądze między Twoimi rachunkami i nie liczy się do wydatków ani przychodów. Kategoria tej operacji zostanie usunięta.
      </p>
      {candidates.length ? (
        <label className="check">
          <input type="radio" name="cv-mode" checked={mode === 'link'} onChange={() => setMode('link')} />
          Połącz z operacją, która już jest na drugim rachunku
        </label>
      ) : null}
      {mode === 'link' && candidates.length ? (
        <div className="list">
          {candidates.map((c) => (
            <label key={c.id} className="item" style={{ cursor: 'pointer' }}>
              <input type="radio" name="cv-link" checked={linkId === c.id} onChange={() => setLinkId(c.id)} />
              <span className="grow" style={{ minWidth: 0 }}>
                <div className="t">{accountById.get(c.accountId)?.name}</div>
                <div className="s">
                  {formatDatePL(c.date)} · {c.description}
                </div>
              </span>
              <Money value={c.amount} currency={c.currency} sign colored />
            </label>
          ))}
        </div>
      ) : null}
      <label className="check">
        <input type="radio" name="cv-mode" checked={mode === 'new'} onChange={() => setMode('new')} />
        {out ? 'Utwórz wpływ na rachunku docelowym' : 'Utwórz wypływ z rachunku źródłowego'}
      </label>
      {mode === 'new' ? (
        <>
          <Field label={out ? 'Na rachunek' : 'Z rachunku'} htmlFor="cv-to">
            <select id="cv-to" value={toId} onChange={(e) => setToId(e.target.value)}>
              {others.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} ({a.currency})
                </option>
              ))}
            </select>
          </Field>
          {cross ? (
            <Field label={`Kwota po drugiej stronie (${toAcc?.currency})`} htmlFor="cv-amt" hint="Rachunki w różnych walutach – wpisz kwotę, która faktycznie przeszła.">
              <input id="cv-amt" inputMode="decimal" value={amountStr} onChange={(e) => setAmountStr(e.target.value)} placeholder="0,00" />
            </Field>
          ) : null}
        </>
      ) : null}
      {error ? (
        <div className="banner bad" role="alert">
          <Icon name="alert" size={18} />
          <span>{error}</span>
        </div>
      ) : null}
      <button type="button" className="btn primary" disabled={busy || (mode === 'new' && !toId)} onClick={() => void apply()}>
        Zamień na transfer
      </button>
    </div>
  );
}

function ToPlain({ tx, onDone }: { tx: Transaction; onDone: () => void }) {
  const toast = useToast();
  const { allTxs } = useData();
  const hasOther = tx.transferId ? allTxs.some((t) => t.transferId === tx.transferId && t.id !== tx.id && !t.deletedAt) : false;
  const [other, setOther] = useState<'convert' | 'trash'>(hasOther ? 'trash' : 'convert');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const word = tx.amount < 0 ? 'wydatek' : 'przychód';

  async function apply() {
    setBusy(true);
    setError(null);
    try {
      await convertTransferToTx(tx.id, other);
      toast(`Zamieniono na ${word} – ustaw teraz kategorię w edycji operacji`);
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack" style={{ marginTop: 12 }}>
      <p className="muted small">Ta strona transferu stanie się zwykłym zdarzeniem: {word} (według znaku kwoty). Zacznie wchodzić do raportów.</p>
      {hasOther ? (
        <>
          <label className="check">
            <input type="radio" name="cv-other" checked={other === 'trash'} onChange={() => setOther('trash')} />
            Drugą stronę przenieś do kosza (np. pieniądze wyszły poza Twoje rachunki)
          </label>
          <label className="check">
            <input type="radio" name="cv-other" checked={other === 'convert'} onChange={() => setOther('convert')} />
            Drugą stronę też zamień na zwykłą operację (powstanie wydatek i przychód)
          </label>
        </>
      ) : null}
      {error ? (
        <div className="banner bad" role="alert">
          <Icon name="alert" size={18} />
          <span>{error}</span>
        </div>
      ) : null}
      <button type="button" className="btn primary" disabled={busy} onClick={() => void apply()}>
        Zamień na {word}
      </button>
    </div>
  );
}
