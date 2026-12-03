import { useMemo, useState } from 'react';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { useData } from './data';
import { CategoryChart } from './CategoryChart';
import { MonthNav, earliestMonth } from './MonthNav';
import { useLocalState } from './helpers';
import { Empty, Field, Icon, Money, ScreenHead, Sheet, useConfirm, useToast } from './ui';
import { COMMON_CURRENCIES } from './helpers';
import { createAccount, reconcileAccount, updateAccount } from '../lib/repo';
import { formatMoney, parseAmount, toInputValue } from '../lib/money';
import { PERIOD_LABELS, endOfMonth, formatDatePL, isValidISO, monthKey, monthLabel, periodRange, todayISO, type PeriodKey } from '../lib/dates';
import { balanceHistory, buildLines, byCategory, lastMonths } from '../lib/reports';
import { ACCOUNT_TYPE_LABELS, type Account, type AccountType, type Transaction } from '../types';
import { TxRow } from './Transactions';
import { TxForm } from './TxForm';
import { go } from './router';
import { Balance } from './privacy';

function AccountForm({ account, onClose }: { account?: Account; onClose: () => void }) {
  const toast = useToast();
  const { accounts } = useData();
  const [name, setName] = useState(account?.name ?? '');
  const [type, setType] = useState<AccountType>(account?.type ?? 'osobisty');
  const [currency, setCurrency] = useState(account?.currency ?? 'PLN');
  const [opening, setOpening] = useState(account ? toInputValue(account.openingBalance) : '0,00');
  const [startDate, setStartDate] = useState(account?.startDate ?? `${new Date().getFullYear()}-01-01`);
  const [number, setNumber] = useState(account?.accountNumber ?? '');
  const [include, setInclude] = useState(account?.includeInTotal ?? true);
  const [parentId, setParentId] = useState(account?.parentId ?? '');
  const [goal, setGoal] = useState(account?.goalAmount ? toInputValue(account.goalAmount) : '');
  const hasChildren = !!account && accounts.some((a) => a.parentId === account.id);
  const parents = accounts.filter((a) => !a.parentId && a.id !== account?.id && !a.archived);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setError(null);
    const bal = parseAmount(opening);
    if (!name.trim()) return setError('Podaj nazwę rachunku');
    if (accounts.some((a) => a.id !== account?.id && a.name.trim().toLowerCase() === name.trim().toLowerCase())) {
      return setError('Rachunek o takiej nazwie już istnieje');
    }
    if (bal === null) return setError('Nieprawidłowe saldo początkowe');
    if (!isValidISO(startDate)) return setError('Podaj poprawną datę rozpoczęcia ewidencji');
    if (!/^[A-Z]{3}$/.test(currency)) return setError('Waluta to trzyliterowy kod, np. PLN');
    const goalParsed = goal.trim() ? parseAmount(goal) : null;
    if (goal.trim() && (goalParsed === null || goalParsed <= 0)) return setError('Kwota celu musi być większa od zera');
    const parent = parentId ? accounts.find((a) => a.id === parentId) : undefined;
    if (parent && parent.currency !== currency) return setError(`Skarbonka musi być w tej samej walucie co rachunek „${parent.name}” (${parent.currency})`);
    const data = {
      name: name.trim(),
      type: parent ? ('skarbonka' as AccountType) : type,
      parentId: parentId || undefined,
      goalAmount: parent && goalParsed ? goalParsed : undefined,
      currency,
      openingBalance: bal,
      startDate,
      accountNumber: number.trim() || undefined,
      includeInTotal: include,
    };
    if (account) await updateAccount(account.id, data);
    else await createAccount(data);
    toast(account ? 'Zapisano rachunek' : 'Dodano rachunek');
    onClose();
  }

  return (
    <Sheet
      title={account ? 'Edytuj rachunek' : 'Nowy rachunek'}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Anuluj
          </button>
          <button className="btn primary" onClick={save}>
            Zapisz
          </button>
        </>
      }
    >
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Field label="Nazwa" htmlFor="a-name">
          <input id="a-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="np. PKO – konto osobiste" autoFocus />
        </Field>
        {hasChildren ? (
          <p className="muted small">Ten rachunek ma skarbonki, więc sam nie może być skarbonką.</p>
        ) : (
          <Field label="Skarbonka pod rachunkiem" htmlFor="a-parent" hint="Wybierz rachunek główny (np. Erste), jeśli to jego skarbonka lub cel. Środki skarbonki nie liczą się do salda rachunku głównego.">
            <select
              id="a-parent"
              value={parentId}
              onChange={(e) => {
                setParentId(e.target.value);
                const p = accounts.find((a) => a.id === e.target.value);
                if (p) setCurrency(p.currency);
              }}
            >
              <option value="">Nie – to samodzielny rachunek</option>
              {parents.map((p) => (
                <option key={p.id} value={p.id}>
                  Tak – skarbonka rachunku: {p.name}
                </option>
              ))}
            </select>
          </Field>
        )}
        {parentId ? (
          <Field label="Cel (kwota docelowa, opcjonalnie)" htmlFor="a-goal" hint="Do paska postępu, np. 5000,00">
            <input id="a-goal" inputMode="decimal" value={goal} onChange={(e) => setGoal(e.target.value)} placeholder="np. 5000,00" />
          </Field>
        ) : null}
        <div className="grid two">
          <Field label="Rodzaj" htmlFor="a-type">
            <select id="a-type" value={type} onChange={(e) => setType(e.target.value as AccountType)}>
              {(Object.keys(ACCOUNT_TYPE_LABELS) as AccountType[]).map((t) => (
                <option key={t} value={t}>
                  {ACCOUNT_TYPE_LABELS[t]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Waluta" htmlFor="a-cur" hint={account ? 'Zmiana waluty nie przelicza operacji' : undefined}>
            <input id="a-cur" list="cur-list" value={currency} maxLength={3} onChange={(e) => setCurrency(e.target.value.toUpperCase())} />
            <datalist id="cur-list">
              {COMMON_CURRENCIES.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
          </Field>
        </div>
        <div className="grid two">
          <Field label="Saldo początkowe" htmlFor="a-open" hint="Saldo na początek dnia rozpoczęcia ewidencji">
            <input id="a-open" inputMode="decimal" value={opening} onChange={(e) => setOpening(e.target.value)} />
          </Field>
          <Field label="Początek ewidencji" htmlFor="a-start" hint="Operacje sprzed tej daty nie wpływają na saldo">
            <input id="a-start" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
          </Field>
        </div>
        <Field label="Numer rachunku (opcjonalnie)" htmlFor="a-num" hint="Pomaga rozpoznawać przelewy między własnymi rachunkami przy imporcie">
          <input id="a-num" value={number} onChange={(e) => setNumber(e.target.value)} placeholder="np. 11 1111 1111 1111 1111 1111 1111" />
        </Field>
        <label className="check">
          <input type="checkbox" checked={include} onChange={(e) => setInclude(e.target.checked)} />
          Wliczaj do łącznego salda i podsumowań
        </label>
        {error ? (
          <div className="banner bad" role="alert">
            <Icon name="alert" size={18} />
            <span>{error}</span>
          </div>
        ) : null}
        <button type="submit" hidden />
      </form>
    </Sheet>
  );
}

function ReconcileSheet({ account, onClose }: { account: Account; onClose: () => void }) {
  const { balances } = useData();
  const toast = useToast();
  const current = balances.get(account.id) ?? 0;
  const [actual, setActual] = useState(toInputValue(current));
  const [date, setDate] = useState(todayISO());
  const parsed = parseAmount(actual);
  const diff = parsed === null ? null : parsed - current;

  return (
    <Sheet
      title="Uzgodnij saldo z bankiem"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Anuluj
          </button>
          <button
            className="btn primary"
            disabled={diff === null || diff === 0}
            onClick={async () => {
              if (parsed === null) return;
              await reconcileAccount(account.id, parsed, current, date);
              toast('Dodano korektę salda');
              onClose();
            }}
          >
            Zapisz korektę
          </button>
        </>
      }
    >
      <div className="form">
        <div className="card">
          <div className="muted small">Saldo obliczone w Portfelu</div>
          <Money value={current} currency={account.currency} className="amount" />
        </div>
        <Field label="Rzeczywiste saldo w banku" htmlFor="r-actual">
          <input id="r-actual" className="amount-input" inputMode="decimal" value={actual} onChange={(e) => setActual(e.target.value)} autoFocus />
        </Field>
        <Field label="Data korekty" htmlFor="r-date">
          <input id="r-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        {diff !== null && diff !== 0 ? (
          <div className="banner">
            <Icon name="info" size={18} />
            <span>
              Różnica: <b className="num">{formatMoney(diff, account.currency, { sign: true })}</b>. Zapiszemy ją jako osobną korektę techniczną –{' '}
              <b>nie będzie to przychód ani wydatek</b>. Jeśli różnica wynika z brakującej operacji, lepiej ją dodać lub zaimportować.
            </span>
          </div>
        ) : diff === 0 ? (
          <div className="banner info">
            <Icon name="check" size={18} />
            <span>Salda są zgodne – nic do korygowania.</span>
          </div>
        ) : null}
      </div>
    </Sheet>
  );
}

function GoalBar({ value, goal, color = 'var(--primary)' }: { value: number; goal?: number; color?: string }) {
  if (!goal) return null;
  const pct = Math.max(0, Math.min(100, Math.round((value / goal) * 100)));
  return (
    <span className="goalbar" role="img" aria-label={`Postęp celu: ${pct}%`}>
      <span style={{ width: `${pct}%`, background: color }} />
    </span>
  );
}

function AccountDetail({ account, onClose, onEdit, onOpen }: { account: Account; onClose: () => void; onEdit: () => void; onOpen?: (id: string) => void }) {
  const { txs, balances, accountById, accounts, categories, ctx } = useData();
  const [transferForm, setTransferForm] = useState<{ from: string; to: string } | null>(null);
  const children = useMemo(() => accounts.filter((a) => a.parentId === account.id && !a.archived), [accounts, account.id]);
  const parent = account.parentId ? accountById.get(account.parentId) : undefined;
  const childSum = children.reduce((s, c) => s + (balances.get(c.id) ?? 0), 0);
  const confirm = useConfirm();
  const toast = useToast();
  const [reconcile, setReconcile] = useState(false);
  const balance = balances.get(account.id) ?? 0;
  const today = todayISO();
  const [period, setPeriod] = useLocalState<PeriodKey>('accPeriod', 'month');
  const [monthSel, setMonthSel] = useState(monthKey(today));
  const [custom, setCustom] = useState({ from: today.slice(0, 8) + '01', to: today });
  const range = useMemo(
    () => (period === 'month' ? { from: `${monthSel}-01`, to: endOfMonth(`${monthSel}-01`) } : periodRange(period, today, custom)),
    [period, monthSel, today, custom],
  );
  const accTxs = useMemo(() => txs.filter((t) => t.accountId === account.id), [txs, account.id]);
  const cats = useMemo(() => byCategory(buildLines(accTxs, accounts, ctx, range).lines, categories, 'expense'), [accTxs, accounts, ctx, categories, range]);
  const toGoals = useMemo(() => {
    const kids = new Set(children.map((c) => c.id));
    const legs = new Map<string, Transaction[]>();
    for (const t of txs) if (t.kind === 'transfer' && t.transferId) legs.set(t.transferId, [...(legs.get(t.transferId) ?? []), t]);
    let out = 0;
    let back = 0;
    for (const t of accTxs) {
      if (t.kind !== 'transfer' || !t.transferId || t.date < range.from || t.date > range.to) continue;
      const other = (legs.get(t.transferId) ?? []).find((l) => l.id !== t.id);
      if (!other || !kids.has(other.accountId)) continue;
      if (t.amount < 0) out += t.amount;
      else back += t.amount;
    }
    return { out, back };
  }, [txs, accTxs, children, range]);
  const history = useMemo(() => {
    const r = lastMonths(today, 12);
    return balanceHistory(account, txs, r.from, r.to, today).map((p, i, arr) => ({
      name: monthLabel(p.month, true),
      Saldo: p.balance / 100,
      asOf: p.asOf,
      isToday: i === arr.length - 1 && p.asOf === today,
    }));
  }, [account, txs, today]);
  const recent = useMemo(
    () =>
      txs
        .filter((t) => t.accountId === account.id)
        .sort((a, b) => (a.date < b.date ? 1 : -1))
        .slice(0, 5),
    [txs, account.id],
  );
  const adjustments = txs.filter((t) => t.accountId === account.id && t.kind === 'adjustment').sort((a, b) => (a.date < b.date ? 1 : -1));
  void accountById;

  return (
    <Sheet title={account.name} onClose={onClose} wide>
      <div className="stack">
        <div className="card">
          <div className="muted small">
            {ACCOUNT_TYPE_LABELS[account.type]} · {account.currency} · ewidencja od {formatDatePL(account.startDate)}
            {account.archived ? ' · archiwum' : ''}
          </div>
          <div style={{ fontSize: '1.9rem', fontWeight: 700 }}>
            <Balance value={balance} currency={account.currency} />
          </div>
          <div className="row wrap" style={{ marginTop: 10 }}>
            <button className="btn small" onClick={() => setReconcile(true)}>
              Uzgodnij saldo
            </button>
            <button className="btn small" onClick={onEdit}>
              <Icon name="edit" size={16} /> Edytuj
            </button>
            <button
              className="btn small"
              onClick={() => {
                onClose();
                go('transactions', { account: account.id, from: '0001-01-01', to: '9999-12-31' });
              }}
            >
              Operacje
            </button>
            <button
              className="btn small"
              onClick={async () => {
                if (!account.archived && balance !== 0) {
                  const ok = await confirm({
                    title: 'Zarchiwizować rachunek z saldem?',
                    message: 'Rachunek ma niezerowe saldo. Zarchiwizowany rachunek nie pojawi się przy dodawaniu operacji, ale jego saldo nadal wlicza się do sumy.',
                    confirmLabel: 'Archiwizuj',
                  });
                  if (!ok) return;
                }
                await updateAccount(account.id, { archived: !account.archived });
                toast(account.archived ? 'Przywrócono rachunek' : 'Zarchiwizowano rachunek');
                onClose();
              }}
            >
              {account.archived ? 'Przywróć z archiwum' : 'Archiwizuj'}
            </button>
          </div>
        </div>

        {children.length ? (
          <div className="card">
            <h2>Skarbonki tego rachunku</h2>
            <div className="muted small" style={{ marginBottom: 6 }}>
              Środki w skarbonkach nie są częścią salda rachunku „{account.name}”, ale są w tym samym banku.
            </div>
            <div className="list">
              {children.map((c) => {
                const bal = balances.get(c.id) ?? 0;
                return (
                  <div key={c.id} className="item" style={{ cursor: 'default', flexWrap: 'wrap' }}>
                    <button type="button" className="grow linkish" style={{ textAlign: 'left', minWidth: 0 }} onClick={() => onOpen?.(c.id)} aria-label={`Otwórz skarbonkę ${c.name}`}>
                      <div className="t">🐖 {c.name}</div>
                      <div className="s">
                        {c.goalAmount ? <>cel {formatMoney(c.goalAmount, c.currency)} · {Math.round((bal / c.goalAmount) * 100)}%</> : 'bez celu'}
                      </div>
                    </button>
                    <Balance value={bal} currency={c.currency} />
                    <div style={{ flexBasis: '100%' }}><GoalBar value={bal} goal={c.goalAmount} /></div>
                    <div className="row wrap" style={{ flexBasis: '100%', marginTop: 6 }}>
                      <button className="btn small" onClick={() => setTransferForm({ from: account.id, to: c.id })}>Wpłać</button>
                      <button className="btn small" onClick={() => setTransferForm({ from: c.id, to: account.id })}>Wypłać</button>
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="row" style={{ justifyContent: 'space-between', marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--line)' }}>
              <span className="muted small">Razem w banku (rachunek + skarbonki)</span>
              <b><Balance value={balance + childSum} currency={account.currency} /></b>
            </div>
          </div>
        ) : null}
        {parent ? (
          <div className="card">
            <div className="muted small">Skarbonka rachunku „{parent.name}”</div>
            {account.goalAmount ? (
              <>
                <div style={{ margin: '6px 0' }}>
                  <b><Balance value={balance} currency={account.currency} /></b> <span className="muted">z {formatMoney(account.goalAmount, account.currency)} ({Math.round((balance / account.goalAmount) * 100)}%)</span>
                </div>
                <GoalBar value={balance} goal={account.goalAmount} />
                <div className="muted small" style={{ marginTop: 4 }}>
                  {balance >= account.goalAmount ? 'Cel osiągnięty.' : `Brakuje ${formatMoney(account.goalAmount - balance, account.currency)}.`}
                </div>
              </>
            ) : null}
            <div className="row wrap" style={{ marginTop: 10 }}>
              <button className="btn small primary" onClick={() => setTransferForm({ from: parent.id, to: account.id })}>Wpłać z „{parent.name}”</button>
              <button className="btn small" onClick={() => setTransferForm({ from: account.id, to: parent.id })}>Wypłać do „{parent.name}”</button>
            </div>
          </div>
        ) : null}

        <div className="card">
          <h2>Wydatki według kategorii</h2>
          <div className="chips" role="group" aria-label="Okres wykresu">
            {(['week', 'month', 'quarter', 'year', 'custom'] as PeriodKey[]).map((p) => (
              <button
                key={p}
                type="button"
                className="chip"
                aria-pressed={period === p}
                onClick={() => {
                  if (p === 'month') setMonthSel(monthKey(today));
                  setPeriod(p);
                }}
              >
                {PERIOD_LABELS[p]}
              </button>
            ))}
          </div>
          {period === 'month' ? <MonthNav value={monthSel} today={today} earliest={earliestMonth(accTxs.map((t) => t.date))} onChange={setMonthSel} /> : null}
          {period === 'custom' ? (
            <div className="grid two" style={{ marginTop: 8 }}>
              <input type="date" aria-label="Od" value={custom.from} onChange={(e) => setCustom({ ...custom, from: e.target.value })} />
              <input type="date" aria-label="Do" value={custom.to} onChange={(e) => setCustom({ ...custom, to: e.target.value })} />
            </div>
          ) : null}
          <div className="muted small" style={{ margin: '8px 0' }}>
            {formatDatePL(range.from)} – {formatDatePL(range.to)}
          </div>
          {children.length ? (
            <div className="muted small" style={{ marginBottom: 8 }}>
              Przekazano do skarbonek: <b className="num">{formatMoney(-toGoals.out, account.currency)}</b>
              {toGoals.back ? <> · wypłacono ze skarbonek: <b className="num">{formatMoney(toGoals.back, account.currency, { sign: true })}</b></> : null}
              {' '}
              <button className="link" onClick={() => { onClose(); go('transactions', { account: account.id, kind: 'transfer', from: range.from, to: range.to }); }}>pokaż</button>
              <div>Wpłaty do skarbonek to transfery – nie są wydatkami, więc nie ma ich na wykresie.</div>
            </div>
          ) : null}
          {cats.length === 0 ? (
            <Empty icon="📊" title="Brak wydatków na tym koncie w wybranym okresie" />
          ) : (
            <CategoryChart
              rows={cats}
              currency={ctx.defaultCurrency}
              onPick={(r) => {
                onClose();
                go('transactions', { account: account.id, cat: r.categoryId ?? 'none', kind: 'expense', from: range.from, to: range.to });
              }}
            />
          )}
        </div>

        <div className="card">
          <h2>Saldo na koniec miesiąca</h2>
          <div className="chart-box" role="img" aria-label="Wykres salda rachunku w czasie">
            <ResponsiveContainer>
              <LineChart data={history} margin={{ left: -10, right: 8 }}>
                <CartesianGrid vertical={false} stroke="var(--line)" />
                <XAxis dataKey="name" tickLine={false} axisLine={false} fontSize={11} stroke="var(--muted)" />
                <YAxis tickLine={false} axisLine={false} fontSize={11} stroke="var(--muted)" width={56} tickFormatter={(v) => (Math.abs(v) >= 1000 ? `${Math.round(v / 1000)} tys.` : String(v))} />
                <Tooltip
                  formatter={(v) => formatMoney(Math.round(Number(v) * 100), account.currency)}
                  labelFormatter={(_l, pl) => {
                    const p = pl?.[0]?.payload as { asOf?: string; isToday?: boolean } | undefined;
                    return p?.asOf ? `Saldo na ${p.isToday ? 'dziś, ' : 'koniec dnia '}${formatDatePL(p.asOf)}` : '';
                  }}
                />
                <Line type="monotone" dataKey="Saldo" stroke="var(--primary)" strokeWidth={2.5} dot={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <table className="monthtable" aria-label="Saldo na koniec każdego miesiąca">
            <thead>
              <tr>
                <th>Miesiąc</th>
                <th>Saldo na koniec</th>
                <th>Zmiana</th>
              </tr>
            </thead>
            <tbody>
              {[...history].reverse().map((p, i, arr) => {
                const prev = arr[i + 1];
                const delta = prev ? Math.round((p.Saldo - prev.Saldo) * 100) : null;
                return (
                  <tr key={p.asOf}>
                    <td>
                      {p.name}
                      {p.isToday ? <span className="muted small"> (dziś)</span> : null}
                    </td>
                    <td className="num">
                      <Balance value={Math.round(p.Saldo * 100)} currency={account.currency} />
                    </td>
                    <td className="num muted">{delta === null ? '–' : <Balance value={delta} currency={account.currency} sign />}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {adjustments.length ? (
          <div className="card" style={{ padding: '14px 12px 6px' }}>
            <h2 style={{ padding: '0 4px' }}>Korekty salda</h2>
            <div className="list">
              {adjustments.slice(0, 5).map((t) => (
                <TxRow key={t.id} t={t} showAccount={false} />
              ))}
            </div>
          </div>
        ) : null}

        <div className="card" style={{ padding: '14px 12px 6px' }}>
          <h2 style={{ padding: '0 4px' }}>Ostatnie operacje</h2>
          {recent.length ? (
            <div className="list">
              {recent.map((t) => (
                <TxRow key={t.id} t={t} showAccount={false} />
              ))}
            </div>
          ) : (
            <p className="muted" style={{ padding: 8 }}>
              Brak operacji na tym rachunku.
            </p>
          )}
        </div>
      </div>
      {reconcile ? <ReconcileSheet account={account} onClose={() => setReconcile(false)} /> : null}
    {transferForm ? <TxForm defaultKind="transfer" defaultAccountId={transferForm.from} defaultToAccountId={transferForm.to} onClose={() => setTransferForm(null)} /> : null}
    </Sheet>
  );
}

export function Accounts({ query }: { query: Record<string, string> }) {
  const { accounts, balances, ctx } = useData();
  const [editing, setEditing] = useState<Account | 'new' | null>(query.new ? 'new' : null);
  const [detail, setDetail] = useState<string | null>(null);
  const detailAcc = accounts.find((a) => a.id === detail);
  const active = accounts.filter((a) => !a.archived);
  const archived = accounts.filter((a) => a.archived);

  const row = (a: Account, child = false) => {
    const bal = balances.get(a.id) ?? 0;
    const kids = accounts.filter((c) => c.parentId === a.id && !c.archived);
    const kidsSum = kids.reduce((s, c) => s + (balances.get(c.id) ?? 0), 0);
    return (
      <div key={a.id} className={child ? 'subaccount' : undefined}>
        <button className="item" style={{ width: '100%' }} onClick={() => setDetail(a.id)}>
          <span className="avatar" aria-hidden="true">
            {a.type === 'gotowka' ? '💵' : a.type === 'oszczednosciowy' ? '🏦' : a.type === 'skarbonka' ? '🐖' : a.type === 'walutowy' ? '💱' : '🏦'}
          </span>
          <span className="grow" style={{ minWidth: 0 }}>
            <div className="t">{a.name}</div>
            <div className="s">
              {child ? 'Skarbonka' : ACCOUNT_TYPE_LABELS[a.type]} · {a.currency}
              {a.includeInTotal ? '' : ' · poza sumą'}
              {a.goalAmount ? ` · cel ${formatMoney(a.goalAmount, a.currency)} (${Math.round((bal / a.goalAmount) * 100)}%)` : ''}
              {kids.length ? (
                <>
                  {' · razem ze skarbonkami '}
                  <Balance value={bal + kidsSum} currency={a.currency} />
                </>
              ) : null}
            </div>
            {a.goalAmount ? <GoalBar value={bal} goal={a.goalAmount} /> : null}
          </span>
          <Balance value={bal} currency={a.currency} />
        </button>
        {kids.map((c) => row(c, true))}
      </div>
    );
  };
  const isTop = (a: Account) => !a.parentId || !accounts.some((p) => p.id === a.parentId && !p.archived);

  return (
    <>
      <ScreenHead
        title="Rachunki"
        sub={`Waluta domyślna: ${ctx.defaultCurrency}`}
        actions={
          <button className="btn primary small" onClick={() => setEditing('new')}>
            <Icon name="plus" size={16} /> Dodaj
          </button>
        }
      />
      <div className="stack">
        {accounts.length === 0 ? (
          <div className="card">
            <Empty icon="🏦" title="Nie masz jeszcze rachunków">
              <button className="btn primary" onClick={() => setEditing('new')}>
                Dodaj rachunek
              </button>
            </Empty>
          </div>
        ) : (
          <div className="card" style={{ padding: '4px 12px' }}>
            <div className="list">{active.filter(isTop).map((a) => row(a))}</div>
          </div>
        )}
        {archived.length ? (
          <>
            <h3 className="muted">Archiwum</h3>
            <div className="card" style={{ padding: '4px 12px' }}>
              <div className="list">{archived.map((a) => row(a))}</div>
            </div>
          </>
        ) : null}
        <div className="banner info">
          <Icon name="info" size={18} />
          <span>
            Saldo rachunku liczy się z salda początkowego i operacji. Zmiana salda nigdy nie tworzy fikcyjnego przychodu ani wydatku – różnice z bankiem zapisujemy jako korekty techniczne.
          </span>
        </div>
      </div>
      {editing ? <AccountForm account={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} /> : null}
      {detailAcc && !editing ? (
        <AccountDetail account={detailAcc} onClose={() => setDetail(null)} onEdit={() => setEditing(detailAcc)} onOpen={setDetail} />
      ) : null}
    </>
  );
}
