import { useMemo, useState } from 'react';
import { db } from '../lib/db';
import { useData } from './data';
import { Icon, Money, useConfirm, useToast } from './ui';
import { go } from './router';
import { plural } from './helpers';
import { formatDatePL } from '../lib/dates';
import { undoImport } from '../lib/importer';
import {
  EXTERNAL,
  NEW,
  NONE,
  buildOps,
  commitXlsx,
  suggestPlan,
  type ExternalTransferMode,
  type XlsxParsed,
  type XlsxPlan,
} from '../lib/xlsximport';
import type { ImportBatch } from '../types';
import { useLiveQuery } from 'dexie-react-hooks';

interface Props {
  fileName: string;
  parsed: XlsxParsed;
  onCancel: () => void;
}

export function XlsxImport({ fileName, parsed, onCancel }: Props) {
  const { activeAccounts, categories } = useData();
  const toast = useToast();
  const confirm = useConfirm();
  const [plan, setPlan] = useState<XlsxPlan>(() => suggestPlan(parsed, activeAccounts, categories));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<(ImportBatch & { createdAccounts: number; createdCategories: number }) | null>(null);
  const existing = useLiveQuery(() => db.transactions.filter((t) => !t.deletedAt).toArray(), []);

  const summary = useMemo(() => (existing ? buildOps(parsed, plan, existing) : null), [parsed, plan, existing]);
  const hasExternal = Object.values(plan.accountMap).includes(EXTERNAL);

  const setAcc = (name: string, v: string) => setPlan((p) => ({ ...p, accountMap: { ...p.accountMap, [name]: v } }));
  const setCat = (key: string, v: string) => setPlan((p) => ({ ...p, categoryMap: { ...p.categoryMap, [key]: v } }));

  async function run() {
    setError(null);
    setBusy(true);
    try {
      setResult(await commitXlsx(fileName, parsed, plan));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Nie udało się zaimportować pliku.');
    } finally {
      setBusy(false);
    }
  }

  async function undo(b: ImportBatch) {
    const ok = await confirm({
      title: 'Cofnąć ten import?',
      message: 'Usunę operacje dodane z tego pliku. Rachunki i kategorie utworzone podczas importu zostaną (możesz je usunąć w ustawieniach).',
      confirmLabel: 'Cofnij import',
      danger: true,
    });
    if (!ok) return;
    const r = await undoImport(b.id);
    toast(`Cofnięto import: usunięto ${r.removed} operacji`);
    onCancel();
  }

  if (result) {
    return (
      <div className="card">
        <div style={{ textAlign: 'center', padding: '12px 0' }}>
          <div style={{ fontSize: '2rem' }} aria-hidden="true">
            ✅
          </div>
          <h2>Import zakończony</h2>
          <p>
            Dodano <b>{result.importedCount}</b> {plural(result.importedCount, 'operację', 'operacje', 'operacji')}
            {result.transferCount ? `, w tym ${result.transferCount} przelewów` : ''}. Pominięto {result.duplicateCount} duplikatów.
            {result.createdAccounts ? ` Utworzono rachunków: ${result.createdAccounts}.` : ''}
            {result.createdCategories ? ` Utworzono kategorii: ${result.createdCategories}.` : ''}
          </p>
          {result.createdAccounts ? (
            <div className="banner info" style={{ textAlign: 'left', margin: '12px 0' }}>
              <Icon name="info" size={18} />
              <span>
                Nowe rachunki mają saldo początkowe 0. Aby salda zgadzały się z bankiem, wejdź w rachunek i użyj „Uzgodnij saldo”.
              </span>
            </div>
          ) : null}
          <div className="row wrap" style={{ justifyContent: 'center', marginTop: 12 }}>
            <button className="btn primary" onClick={() => go('transactions', { from: '0001-01-01', to: '9999-12-31' })}>
              Zobacz operacje
            </button>
            <button className="btn" onClick={() => go('accounts')}>
              Rachunki
            </button>
            <button className="btn danger" onClick={() => void undo(result)}>
              Cofnij ten import
            </button>
          </div>
        </div>
      </div>
    );
  }

  const accOptions = (
    <>
      <option value={NEW}>➕ Utwórz nowy rachunek</option>
      <option value={EXTERNAL}>🚫 Nie importuj (konto zewnętrzne)</option>
      {activeAccounts.map((a) => (
        <option key={a.id} value={a.id}>
          {a.name} ({a.currency})
        </option>
      ))}
    </>
  );

  return (
    <div className="stack">
      <div className="banner info">
        <Icon name="info" size={18} />
        <span>
          Wczytano plik <b>{fileName}</b>: {parsed.sheetCounts.expense} wydatków, {parsed.sheetCounts.income} przychodów, {parsed.sheetCounts.transfer} przelewów
          {parsed.from && parsed.to ? ` (${formatDatePL(parsed.from)} – ${formatDatePL(parsed.to)})` : ''}. Przetwarzane tylko na tym urządzeniu.
        </span>
      </div>
      {parsed.problems.length ? (
        <div className="banner warn" role="status">
          <Icon name="alert" size={18} />
          <span>{parsed.problems.join(' ')}</span>
        </div>
      ) : null}
      {error ? (
        <div className="banner bad" role="alert">
          <Icon name="alert" size={18} />
          <span>{error}</span>
        </div>
      ) : null}

      <div className="card">
        <h2 style={{ marginBottom: 4 }}>1. Rachunki</h2>
        <p className="muted small" style={{ marginBottom: 10 }}>
          Wskaż, któremu rachunkowi w aplikacji odpowiada każde konto z pliku. Dopasowałem te o takich samych nazwach.
        </p>
        <div className="list">
          {parsed.accounts.map((a) => {
            const v = plan.accountMap[a.name] ?? NEW;
            const target = activeAccounts.find((x) => x.id === v);
            const mismatch = target && a.currencies.some((c) => c !== target.currency);
            return (
              <div className="item" key={a.name} style={{ cursor: 'default', flexWrap: 'wrap' }}>
                <span className="grow" style={{ minWidth: 150 }}>
                  <div className="t">{a.name}</div>
                  <div className="s">
                    {a.count} {plural(a.count, 'pozycja', 'pozycje', 'pozycji')} · {a.currencies.join(', ')}
                  </div>
                </span>
                <select aria-label={`Rachunek dla: ${a.name}`} value={v} onChange={(e) => setAcc(a.name, e.target.value)} style={{ maxWidth: 260 }}>
                  {accOptions}
                </select>
                {mismatch ? (
                  <div className="s" style={{ flexBasis: '100%', color: 'var(--warn)' }}>
                    Uwaga: plik ma waluty {a.currencies.join(', ')}, a rachunek „{target.name}” jest w {target.currency}.
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
        {hasExternal ? (
          <div style={{ marginTop: 12 }}>
            <label className="muted small" htmlFor="xl-ext">
              Przelewy z/do konta zewnętrznego zapisz jako
            </label>
            <select id="xl-ext" value={plan.externalTransfers} onChange={(e) => setPlan((p) => ({ ...p, externalTransfers: e.target.value as ExternalTransferMode }))}>
              <option value="category">wydatek / przychód (bez kategorii)</option>
              <option value="single">pojedynczy przelew własny (nie liczy się do wydatków)</option>
              <option value="skip">pomiń</option>
            </select>
          </div>
        ) : null}
      </div>

      <div className="card">
        <h2 style={{ marginBottom: 4 }}>2. Kategorie</h2>
        <p className="muted small" style={{ marginBottom: 10 }}>
          Kategorie z pliku możesz przypisać do istniejących albo utworzyć jako nowe. Pasujące nazwy dobrałem automatycznie.
        </p>
        <div className="list">
          {parsed.categories.map((c) => (
            <div className="item" key={c.key} style={{ cursor: 'default', flexWrap: 'wrap' }}>
              <span className="grow" style={{ minWidth: 150 }}>
                <div className="t">{c.name}</div>
                <div className="s">
                  {c.kind === 'expense' ? 'wydatek' : 'przychód'} · {c.count}
                </div>
              </span>
              <select aria-label={`Kategoria dla: ${c.name}`} value={plan.categoryMap[c.key] ?? NEW} onChange={(e) => setCat(c.key, e.target.value)} style={{ maxWidth: 260 }}>
                <option value={NEW}>➕ Utwórz nową kategorię</option>
                <option value={NONE}>Bez kategorii</option>
                {categories
                  .filter((x) => x.kind === c.kind)
                  .map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.parentId ? '— ' : ''}
                      {x.name}
                    </option>
                  ))}
              </select>
            </div>
          ))}
        </div>
      </div>

      <div className="card">
        <h2 style={{ marginBottom: 8 }}>3. Podsumowanie</h2>
        {summary ? (
          <>
            <ul className="muted" style={{ paddingLeft: 18, marginBottom: 12 }}>
              <li>
                Do zaimportowania: <b>{summary.toImport}</b> {plural(summary.toImport, 'pozycja', 'pozycje', 'pozycji')} (w tym przelewów: {summary.transfers})
              </li>
              <li>Duplikaty (już są w aplikacji): {summary.duplicates}</li>
              <li>Pominięte (konto zewnętrzne lub ten sam rachunek): {summary.skipped}</li>
              {summary.newAccounts.length ? <li>Nowe rachunki: {summary.newAccounts.join(', ')}</li> : null}
              {summary.newCategories.length ? <li>Nowe kategorie: {summary.newCategories.length}</li> : null}
            </ul>
            <Totals ops={summary.ops} />
          </>
        ) : (
          <p className="muted">Liczę…</p>
        )}
        <div className="row wrap" style={{ marginTop: 14 }}>
          <button className="btn primary" disabled={busy || !summary || summary.toImport === 0} onClick={() => void run()}>
            {busy ? 'Importuję…' : `Zaimportuj ${summary?.toImport ?? 0} pozycji`}
          </button>
          <button className="btn" onClick={onCancel} disabled={busy}>
            Anuluj
          </button>
        </div>
        <p className="muted small" style={{ marginTop: 8 }}>
          Import można później cofnąć z listy „Historia importów”. Ponowne wczytanie tego samego pliku nie zdubluje operacji.
        </p>
      </div>
    </div>
  );
}

function Totals({ ops }: { ops: ReturnType<typeof buildOps>['ops'] }) {
  const sums = useMemo(() => {
    const m = new Map<string, { exp: number; inc: number }>();
    for (const o of ops) {
      if (o.duplicate) continue;
      for (const l of o.legs) {
        if (l.kind === 'transfer') continue;
        const s = m.get(l.currency) ?? { exp: 0, inc: 0 };
        if (l.amount < 0) s.exp += -l.amount;
        else s.inc += l.amount;
        m.set(l.currency, s);
      }
    }
    return [...m.entries()];
  }, [ops]);
  if (!sums.length) return null;
  return (
    <div className="muted small">
      {sums.map(([cur, s]) => (
        <div key={cur}>
          {cur}: wydatki <Money value={-s.exp} currency={cur} /> · przychody <Money value={s.inc} currency={cur} />
        </div>
      ))}
    </div>
  );
}
