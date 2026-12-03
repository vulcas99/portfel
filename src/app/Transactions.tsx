import { useMemo, useState } from 'react';
import { useData } from './data';
import { Empty, Icon, Money, ScreenHead, useConfirm, useToast } from './ui';
import { CategorySelect, TxForm } from './TxForm';
import { catPath, txTitle, useLocalState } from './helpers';
import { addMonths, endOfMonth, formatDayHeader, monthKey, monthLabel, periodRange, todayISO, type PeriodKey } from '../lib/dates';
import { normalize } from '../lib/text';
import { emptyTrash, purgeTransaction, restoreTransaction } from '../lib/repo';
import { go } from './router';
import { BulkBar } from './BulkBar';
import { MonthNav, earliestMonth } from './MonthNav';
import type { Transaction } from '../types';

const PAGE = 80;

type KindFilter = 'all' | 'expense' | 'income' | 'transfer';

export function TxRow({ t, onClick, showAccount = true }: { t: Transaction; onClick?: () => void; showAccount?: boolean }) {
  const { accountById, catById, txs } = useData();
  const acc = accountById.get(t.accountId);
  const cat = t.categoryId ? catById.get(t.categoryId) : undefined;
  const isTransfer = t.kind === 'transfer';
  const other = isTransfer ? txs.find((x) => x.transferId === t.transferId && x.id !== t.id) : undefined;
  const catLabel = t.splits?.length
    ? `Podział: ${t.splits.map((s) => catById.get(s.categoryId)?.name ?? '?').join(', ')}`
    : isTransfer
      ? other
        ? `Transfer ${t.amount < 0 ? '→' : '←'} ${accountById.get(other.accountId)?.name ?? ''}`
        : 'Transfer – czeka na drugą stronę'
      : t.kind === 'adjustment'
        ? 'Korekta salda'
        : catPath(cat, catById);
  const icon = isTransfer ? '⇄' : t.kind === 'adjustment' ? '⚖️' : t.splits?.length ? '✂️' : (cat?.icon ?? (t.amount > 0 ? '💰' : '❔'));
  return (
    <button className={`item tx-cols ${t.deletedAt ? 'trashed' : ''}`} onClick={onClick}>
      <span className="avatar" aria-hidden="true">
        {icon}
      </span>
      <span style={{ minWidth: 0 }}>
        <div className="t">{txTitle(t)}</div>
        <div className="s s-mobile">
          {showAccount ? `${acc?.name ?? '?'} · ` : ''}
          {catLabel}
        </div>
        {t.description && t.counterparty ? <div className="s">{t.description}</div> : null}
      </span>
      <span className="col-acc">{acc?.name}</span>
      <span className="col-cat">{catLabel}</span>
      <span className="right">
        <Money
          value={t.amount}
          currency={t.currency}
          sign={!isTransfer}
          colored={!isTransfer && t.kind !== 'adjustment'}
        />
      </span>
    </button>
  );
}

export function Transactions({ query }: { query: Record<string, string> }) {
  const { txs, activeAccounts, accounts, categories, accountById, catById, ctx } = useData();
  const today = todayISO();
  const [form, setForm] = useState<{ tx?: Transaction; kind?: 'expense' | 'income' | 'transfer' } | null>(null);
  const [search, setSearch] = useState(query.q ?? '');
  const [period, setPeriod] = useLocalState<PeriodKey | 'all'>('txPeriod', 'month');
  const [from, setFrom] = useState(query.from ?? '');
  const [to, setTo] = useState(query.to ?? '');
  const [accountId, setAccountId] = useState(query.account ?? '');
  const [categoryId, setCategoryId] = useState(query.cat ?? '');
  const [kind, setKind] = useState<KindFilter>((query.kind as KindFilter) ?? 'all');
  const [monthSel, setMonthSel] = useState(monthKey(today));
  const [limit, setLimit] = useState(PAGE);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const hasQueryRange = !!(query.from || query.to);

  const range = useMemo(() => {
    if (hasQueryRange || period === 'custom') return { from: from || '0000-01-01', to: to || '9999-12-31' };
    if (period === 'all') return { from: '0000-01-01', to: '9999-12-31' };
    if (period === 'month') return { from: `${monthSel}-01`, to: endOfMonth(`${monthSel}-01`) };
    return periodRange(period, today);
  }, [period, from, to, today, hasQueryRange, monthSel]);

  const filtered = useMemo(() => {
    const q = normalize(search);
    const catSet = new Set<string>();
    if (categoryId && categoryId !== 'none') {
      catSet.add(categoryId);
      for (const c of categories) if (c.parentId === categoryId) catSet.add(c.id);
    }
    return txs
      .filter((t) => {
        if (t.date < range.from || t.date > range.to) return false;
        if (accountId && t.accountId !== accountId) return false;
        if (kind !== 'all' && t.kind !== kind) return false;
        if (categoryId === 'none') {
          if (!(t.kind === 'income' || t.kind === 'expense') || t.categoryId || t.splits?.length) return false;
        } else if (categoryId) {
          const hit = (t.categoryId && catSet.has(t.categoryId)) || t.splits?.some((s) => catSet.has(s.categoryId));
          if (!hit) return false;
        }
        if (q) {
          const hay = normalize(
            `${t.counterparty ?? ''} ${t.description} ${t.note ?? ''} ${t.originalDescription ?? ''} ${(t.amount / 100).toFixed(2)} ${(t.amount / 100).toFixed(2).replace('.', ',')}`,
          );
          if (!q.split(' ').every((w) => hay.includes(w))) return false;
        }
        return true;
      })
      .sort((a, b) => (a.date === b.date ? (a.createdAt < b.createdAt ? 1 : -1) : a.date < b.date ? 1 : -1));
  }, [txs, range, accountId, kind, categoryId, search, categories]);

  const totals = useMemo(() => {
    let income = 0;
    let expense = 0;
    let foreign = 0;
    for (const t of filtered) {
      if (t.kind !== 'income' && t.kind !== 'expense') continue;
      if (t.currency !== ctx.defaultCurrency) {
        const rate = ctx.rates[t.currency];
        if (!rate) {
          foreign++;
          continue;
        }
        const v = Math.round(t.amount * rate);
        if (v > 0) income += v;
        else expense += -v;
      } else if (t.amount > 0) income += t.amount;
      else expense += -t.amount;
    }
    return { income, expense, foreign };
  }, [filtered, ctx]);

  const shown = filtered.slice(0, limit);
  const groups = useMemo(() => {
    const g: { date: string; items: Transaction[] }[] = [];
    for (const t of shown) {
      const last = g[g.length - 1];
      if (last && last.date === t.date) last.items.push(t);
      else g.push({ date: t.date, items: [t] });
    }
    return g;
  }, [shown]);

  function quickPeriod(p: PeriodKey) {
    setPeriod(p);
    if (p === 'month') setMonthSel(monthKey(today));
    setFrom('');
    setTo('');
    if (hasQueryRange) go('transactions');
  }

  const filtersActive = !!(search || accountId || categoryId || kind !== 'all' || hasQueryRange);

  return (
    <>
      <ScreenHead
        title="Operacje"
        sub={`${filtered.length} ${filtered.length === 1 ? 'operacja' : 'operacji'}`}
        actions={
          <>
            <button
              className="btn small"
              aria-pressed={selecting}
              onClick={() => {
                setSelecting(!selecting);
                setSelected(new Set());
              }}
            >
              <Icon name="check" size={16} /> {selecting ? 'Gotowe' : 'Zaznacz'}
            </button>
            <button className="btn small" onClick={() => go('trash')}>
              <Icon name="trash" size={16} /> Kosz
            </button>
            <button className="btn primary small" onClick={() => setForm({ kind: 'expense' })}>
              <Icon name="plus" size={16} /> Dodaj
            </button>
          </>
        }
      />

      <div className="stack">
        <div className="chips" role="group" aria-label="Szybkie filtry">
          {(
            [
              { label: 'Dziś', on: from === today && to === today, set: () => { setPeriod('custom'); setFrom(today); setTo(today); }, off: () => { setFrom(''); setTo(''); setPeriod('month'); if (hasQueryRange) go('transactions'); } },
              { label: 'Tydzień', on: !hasQueryRange && period === 'week', set: () => quickPeriod('week'), off: () => quickPeriod('month') },
              { label: 'Miesiąc', on: !hasQueryRange && period === 'month', set: () => quickPeriod('month'), off: () => quickPeriod('month') },
              { label: 'Bez kategorii', on: categoryId === 'none', set: () => setCategoryId('none'), off: () => setCategoryId('') },
              { label: 'Transfery', on: kind === 'transfer', set: () => setKind('transfer'), off: () => setKind('all') },
            ] as { label: string; on: boolean; set: () => void; off: () => void }[]
          ).map((c) => (
            <button
              key={c.label}
              type="button"
              className="chip"
              aria-pressed={c.on}
              onClick={() => {
                (c.on ? c.off : c.set)();
                setLimit(PAGE);
              }}
            >
              {c.label}
            </button>
          ))}
        </div>

        {!hasQueryRange && period === 'month' ? (
          <MonthNav value={monthSel} today={today} earliest={earliestMonth(txs.map((t) => t.date))} onChange={(m) => { setMonthSel(m); setLimit(PAGE); }} />
        ) : null}

        <div className="row" style={{ position: 'relative' }}>
          <input
            type="search"
            placeholder="Szukaj: sklep, opis, kwota…"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setLimit(PAGE);
            }}
            aria-label="Szukaj operacji"
            style={{ paddingLeft: 40 }}
          />
          <span style={{ position: 'absolute', left: 12, color: 'var(--muted)', pointerEvents: 'none' }}>
            <Icon name="search" size={18} />
          </span>
        </div>

        <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>
          <select
            aria-label="Okres"
            value={hasQueryRange ? 'custom' : period}
            onChange={(e) => {
              setPeriod(e.target.value as PeriodKey | 'all');
              setFrom('');
              setTo('');
              if (hasQueryRange) go('transactions');
              setLimit(PAGE);
            }}
          >
            <option value="week">Ten tydzień</option>
            <option value="month">{monthSel === monthKey(today) ? 'Ten miesiąc' : 'Wybrany miesiąc'}</option>
            <option value="lastMonth">Poprzedni miesiąc</option>
            <option value="quarter">Ten kwartał</option>
            <option value="year">Ten rok</option>
            <option value="all">Cały czas</option>
            <option value="custom">Własny zakres</option>
          </select>
          <select aria-label="Rachunek" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
            <option value="">Wszystkie rachunki</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
          <CategorySelect
            value={categoryId}
            onChange={setCategoryId}
            categories={categories}
            emptyLabel="Wszystkie kategorie"
          />
          <select aria-label="Rodzaj" value={kind} onChange={(e) => setKind(e.target.value as KindFilter)}>
            <option value="all">Wszystkie rodzaje</option>
            <option value="expense">Wydatki</option>
            <option value="income">Przychody</option>
            <option value="transfer">Transfery</option>
          </select>
        </div>
        {categoryId === 'none' ? (
          <div className="banner info">
            <span>Pokazuję operacje bez kategorii.</span>
          </div>
        ) : null}
        {(period === 'custom' || hasQueryRange) && (
          <div className="grid two">
            <input type="date" aria-label="Od" value={from} onChange={(e) => setFrom(e.target.value)} />
            <input type="date" aria-label="Do" value={to} onChange={(e) => setTo(e.target.value)} />
          </div>
        )}
        {filtersActive ? (
          <button
            className="btn small ghost"
            style={{ alignSelf: 'flex-start' }}
            onClick={() => {
              setSearch('');
              setAccountId('');
              setCategoryId('');
              setKind('all');
              setFrom('');
              setTo('');
              if (hasQueryRange || Object.keys(query).length) go('transactions');
            }}
          >
            <Icon name="x" size={16} /> Wyczyść filtry
          </button>
        ) : null}

        <div className="card">
          <div className="row between wrap">
            <div>
              <div className="muted small">Przychody</div>
              <Money value={totals.income} currency={ctx.defaultCurrency} className="pos" />
            </div>
            <div>
              <div className="muted small">Wydatki</div>
              <Money value={-totals.expense} currency={ctx.defaultCurrency} className="neg" />
            </div>
            <div>
              <div className="muted small">Bilans</div>
              <Money value={totals.income - totals.expense} currency={ctx.defaultCurrency} sign colored />
            </div>
          </div>
          {totals.foreign ? (
            <div className="muted small" style={{ marginTop: 6 }}>
              {totals.foreign} operacji w innej walucie pominięto w sumach (brak kursu w Ustawieniach).
            </div>
          ) : null}
        </div>

        {filtered.length === 0 ? (
          <div className="card">
            <Empty icon="🔎" title={txs.length === 0 ? 'Nie ma jeszcze żadnych operacji' : 'Brak operacji dla tych filtrów'}>
              {txs.length === 0 ? (
                activeAccounts.length === 0 ? (
                  <button className="btn primary" onClick={() => go('accounts')}>
                    Dodaj pierwszy rachunek
                  </button>
                ) : (
                  <div className="row wrap" style={{ justifyContent: 'center' }}>
                    <button className="btn primary" onClick={() => setForm({ kind: 'expense' })}>
                      Dodaj operację
                    </button>
                    <button className="btn" onClick={() => go('import')}>
                      Importuj wyciąg
                    </button>
                  </div>
                )
              ) : (
                <p>Zmień okres lub wyczyść filtry.</p>
              )}
            </Empty>
          </div>
        ) : (
          <div className="card" style={{ padding: '4px 12px 12px' }}>
            {groups.map((g) => (
              <div className="daygroup" key={g.date}>
                <div className="dayhead">
                  <span>{formatDayHeader(g.date, today)}</span>
                  <span className="num">{g.date.split('-').reverse().join('.')}</span>
                </div>
                <div className="list">
                  {g.items.map((t) =>
                    selecting ? (
                      <label key={t.id} className={`selrow ${selected.has(t.id) ? 'on' : ''}`}>
                        <input
                          type="checkbox"
                          checked={selected.has(t.id)}
                          aria-label={`Zaznacz: ${txTitle(t)}`}
                          onChange={() => {
                            const next = new Set(selected);
                            if (next.has(t.id)) next.delete(t.id);
                            else next.add(t.id);
                            setSelected(next);
                          }}
                        />
                        <span className="grow" style={{ minWidth: 0 }}>
                          <TxRow t={t} onClick={() => undefined} />
                        </span>
                      </label>
                    ) : (
                      <TxRow key={t.id} t={t} onClick={() => setForm({ tx: t })} />
                    ),
                  )}
                </div>
              </div>
            ))}
            {filtered.length > shown.length ? (
              <button className="btn" style={{ width: '100%', marginTop: 14 }} onClick={() => setLimit(limit + PAGE)}>
                Pokaż więcej ({filtered.length - shown.length})
              </button>
            ) : null}
          </div>
        )}
      </div>

      {selecting ? (
        <BulkBar
          ids={[...selected]}
          visibleCount={filtered.length}
          onSelectAll={() => setSelected(new Set(filtered.map((t) => t.id)))}
          onClear={() => setSelected(new Set())}
          onDone={() => setSelected(new Set())}
        />
      ) : null}
      {form ? <TxForm initial={form.tx} defaultKind={form.kind} defaultAccountId={accountId || undefined} onClose={() => setForm(null)} /> : null}
      {void accountById}
      {void catById}
    </>
  );
}

export function Trash() {
  const { allTxs } = useData();
  const confirm = useConfirm();
  const toast = useToast();
  const trashed = useMemo(
    () => allTxs.filter((t) => t.deletedAt).sort((a, b) => ((b.deletedAt ?? '') > (a.deletedAt ?? '') ? 1 : -1)),
    [allTxs],
  );
  // transfer pokazujemy raz (po jednej stronie)
  const rows = useMemo(() => {
    const seen = new Set<string>();
    return trashed.filter((t) => {
      if (!t.transferId) return true;
      if (seen.has(t.transferId)) return false;
      seen.add(t.transferId);
      return true;
    });
  }, [trashed]);

  return (
    <>
      <ScreenHead
        title="Kosz"
        sub="Usunięte operacje można przywrócić"
        actions={
          rows.length ? (
            <button
              className="btn danger small"
              onClick={async () => {
                const ok = await confirm({
                  title: 'Opróżnić kosz?',
                  message: `Trwale usuniesz ${rows.length} operacji. Tej czynności nie można cofnąć.`,
                  confirmLabel: 'Opróżnij kosz',
                  danger: true,
                });
                if (ok) {
                  await emptyTrash();
                  toast('Kosz opróżniony');
                }
              }}
            >
              Opróżnij
            </button>
          ) : null
        }
      />
      <div className="card" style={{ padding: '4px 12px' }}>
        {rows.length === 0 ? (
          <Empty icon="🗑️" title="Kosz jest pusty" />
        ) : (
          <div className="list">
            {rows.map((t) => (
              <div key={t.id} className="row" style={{ borderBottom: '1px solid var(--line)' }}>
                <div className="grow">
                  <TxRow t={t} />
                </div>
                <button className="btn small" onClick={async () => { await restoreTransaction(t.id); toast('Przywrócono'); }}>
                  Przywróć
                </button>
                <button
                  className="iconbtn"
                  aria-label="Usuń trwale"
                  onClick={async () => {
                    const ok = await confirm({
                      title: 'Usunąć trwale?',
                      message: 'Tej operacji nie będzie można przywrócić.',
                      confirmLabel: 'Usuń trwale',
                      danger: true,
                    });
                    if (ok) await purgeTransaction(t.id);
                  }}
                >
                  <Icon name="x" size={18} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
