import { useMemo, useState } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { useData } from './data';
import { Empty, Icon, Money, ScreenHead, useToast } from './ui';
import { MonthNav, earliestMonth } from './MonthNav';
import { CategoryChart } from './CategoryChart';
import { TxForm, type FormKind } from './TxForm';
import { TxRow } from './Transactions';
import { useLocalState } from './helpers';
import { go } from './router';
import { Balance, EyeButton } from './privacy';
import { totalBalance } from '../lib/balances';
import { buildLines, byCategory, lastMonths, monthlySeries, summarize } from '../lib/reports';
import { formatMoney } from '../lib/money';
import {
  PERIOD_LABELS,
  endOfMonth,
  monthKey,
  monthLabel,
  periodRange,
  previousRange,
  todayISO,
  formatDatePL,
  type PeriodKey,
} from '../lib/dates';
import { loadDemoData } from '../lib/seed';
import { useSyncStatus } from '../sync/manager';
import { syncLine } from './SyncScreen';

/** Konta pokazywane od razu na pulpicie (pozostałe są pod rozwinięciem). */
const MAIN_ACC = /erste|alior|got[oó]wk|biuro/i;

const PERIODS: PeriodKey[] = ['week', 'month', 'quarter', 'year', 'custom'];

function Delta({ cur, prev, invert = false }: { cur: number; prev: number; invert?: boolean }) {
  if (prev === 0 && cur === 0) return <span className="d">bez zmian</span>;
  if (prev === 0) return <span className="d">brak danych z poprzedniego okresu</span>;
  const pct = Math.round(((cur - prev) / prev) * 100);
  const good = invert ? pct <= 0 : pct >= 0;
  return (
    <span className="d" style={{ color: pct === 0 ? undefined : good ? 'var(--income)' : 'var(--expense)' }}>
      {pct > 0 ? '▲' : pct < 0 ? '▼' : '•'} {Math.abs(pct)}% vs poprzedni okres
    </span>
  );
}

export function Dashboard() {
  const { settings, accounts, activeAccounts, txs, balances, categories, ctx } = useData();
  const toast = useToast();
  const syncStatus = useSyncStatus();
  const today = todayISO();
  const [search, setSearch] = useState('');
  const [period, setPeriod] = useLocalState<PeriodKey>('dashPeriod', 'month');
  const [custom, setCustom] = useLocalState('dashCustom', { from: today.slice(0, 8) + '01', to: today });
  const [form, setForm] = useState<FormKind | null>(null);

  const [monthSel, setMonthSel] = useState(monthKey(today));
  const range = useMemo(
    () => (period === 'month' ? { from: `${monthSel}-01`, to: endOfMonth(`${monthSel}-01`) } : periodRange(period, today, custom)),
    [period, today, custom, monthSel],
  );
  const prev = useMemo(() => previousRange(range, today), [range, today]);

  const { lines, missingRates } = useMemo(() => buildLines(txs, accounts, ctx, range), [txs, accounts, ctx, range]);
  const prevLines = useMemo(() => buildLines(txs, accounts, ctx, prev).lines, [txs, accounts, ctx, prev]);
  const sum = summarize(lines);
  const prevSum = summarize(prevLines);

  const total = useMemo(() => totalBalance(accounts, balances, ctx.defaultCurrency, ctx.rates), [accounts, balances, ctx]);
  const cats = useMemo(() => byCategory(lines, categories, 'expense'), [lines, categories]);
  const months = useMemo(() => {
    const r = lastMonths(today, 6);
    return monthlySeries(buildLines(txs, accounts, ctx, { from: `${r.from}-01` }).lines, r.from, r.to).map((m) => ({
      name: monthLabel(m.month, true),
      Przychody: m.income / 100,
      Wydatki: m.expense / 100,
    }));
  }, [txs, accounts, ctx, today]);

  const recent = useMemo(
    () =>
      [...txs]
        .sort((a, b) => (a.date === b.date ? (a.createdAt < b.createdAt ? 1 : -1) : a.date < b.date ? 1 : -1))
        .slice(0, 6),
    [txs],
  );
  const uncategorized = useMemo(
    () => txs.filter((t) => (t.kind === 'income' || t.kind === 'expense') && !t.categoryId && !t.splits?.length).length,
    [txs],
  );
  const lastBackup = settings.lastBackupAt;
  const backupStale = txs.length > 20 && (!lastBackup || Date.now() - new Date(lastBackup).getTime() > 30 * 86400000);

  if (activeAccounts.length === 0 && accounts.length === 0) {
    return (
      <>
        <ScreenHead title={settings.walletName} sub="Witaj! Zacznijmy od pierwszego rachunku." />
        <div className="card">
          <Empty icon="👛" title="Dodaj swój pierwszy rachunek">
            <p style={{ maxWidth: 420, margin: '0 auto 16px' }}>
              Rachunek to konto bankowe, karta lub gotówka. Potem możesz wpisywać wydatki ręcznie albo zaimportować wyciąg z banku (CSV).
            </p>
            <div className="row wrap" style={{ justifyContent: 'center' }}>
              <button className="btn primary" onClick={() => go('accounts', { new: '1' })}>
                <Icon name="plus" size={18} /> Dodaj rachunek
              </button>
              <button
                className="btn"
                onClick={async () => {
                  await loadDemoData(settings.userName);
                  toast('Załadowano dane przykładowe – usuniesz je w sekcji Kopie zapasowe');
                }}
              >
                Załaduj dane przykładowe
              </button>
            </div>
          </Empty>
        </div>
      </>
    );
  }

  const heroAccs = accounts.filter((a) => a.includeInTotal && !a.archived);
  // Konta w obcej walucie (np. „Gotówka GBP”) nie wchodzą na widok główny – są pod „Pokaż pozostałe konta”.
  const isMain = (a: { name: string; currency: string }) => MAIN_ACC.test(a.name) && a.currency === ctx.defaultCurrency && !/\b(gbp|eur|usd|chf)\b/i.test(a.name);
  const anyMain = heroAccs.some(isMain);
  const mainAccs = anyMain ? heroAccs.filter(isMain) : (heroAccs.some((a) => a.currency === ctx.defaultCurrency) ? heroAccs.filter((a) => a.currency === ctx.defaultCurrency) : heroAccs).slice(0, 4);
  const restAccs = heroAccs.filter((a) => !mainAccs.includes(a));
  const [accsOpen, setAccsOpen] = useLocalState('dashAccsOpen', false);
  const accButton = (a: (typeof heroAccs)[number]) => (
    <button
      type="button"
      key={a.id}
      aria-label={`Pokaż operacje rachunku ${a.name.replace(' (demo)', '')}`}
      onClick={() => go('transactions', { account: a.id, from: '0000-01-01' })}
    >
      {a.name.replace(' (demo)', '')}: <b><Balance value={balances.get(a.id) ?? 0} currency={a.currency} /></b>
    </button>
  );

  return (
    <>
      <ScreenHead
        title={settings.walletName}
        sub={
          <>
            <a href="#/sync" style={{ color: 'inherit' }}>{syncLine(syncStatus)}</a>
            {lastBackup ? <> · kopia: {new Date(lastBackup).toLocaleDateString('pl-PL')}</> : null}
          </>
        }
      />
      <div className="stack">
        {backupStale ? (
          <div className="banner">
            <Icon name="alert" size={18} />
            <span>
              {lastBackup ? 'Ostatnia kopia zapasowa jest starsza niż 30 dni.' : 'Nie masz jeszcze kopii zapasowej.'}{' '}
              Dane są tylko w tej przeglądarce. <button className="link" onClick={() => go('backup')}>Zrób kopię</button>
            </span>
          </div>
        ) : null}

        <form
          role="search"
          className="row"
          style={{ position: 'relative' }}
          onSubmit={(e) => {
            e.preventDefault();
            const q = search.trim();
            if (q) go('transactions', { q, from: '0000-01-01' });
          }}
        >
          <input
            type="search"
            aria-label="Szukaj operacji"
            placeholder="Szukaj operacji: sklep, opis, kwota…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ paddingLeft: 40 }}
          />
          <span style={{ position: 'absolute', left: 12, color: 'var(--muted)', pointerEvents: 'none' }}>
            <Icon name="search" size={18} />
          </span>
        </form>

        <section className="hero" aria-label="Konta i łączne saldo">
          <div className="lbl" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span>Konta</span>
            <EyeButton />
          </div>
          <div className="accs">{mainAccs.map(accButton)}</div>
          {restAccs.length ? (
            <>
              {accsOpen ? <div className="accs" style={{ marginTop: 8 }}>{restAccs.map(accButton)}</div> : null}
              <button type="button" className="accs-toggle" aria-expanded={accsOpen} onClick={() => setAccsOpen(!accsOpen)}>
                {accsOpen ? 'Zwiń pozostałe konta' : `Pokaż pozostałe konta (${restAccs.length})`}
              </button>
            </>
          ) : null}
          <div className="hero-total">
            <div className="lbl">Łączne saldo wszystkich kont</div>
            <div className="big">
              <Balance value={total.total} currency={ctx.defaultCurrency} />
            </div>
          </div>
          {total.missingRates.length ? (
            <div className="small" style={{ marginTop: 10, opacity: 0.9 }}>
              Nie wliczono sald w {total.missingRates.join(', ')} – ustaw kurs w Ustawieniach.
            </div>
          ) : null}
        </section>

        <div className="row wrap noprint">
          <button className="btn small" onClick={() => setForm('expense')}>
            <Icon name="plus" size={16} /> Wydatek
          </button>
          <button className="btn small" onClick={() => setForm('income')}>
            <Icon name="plus" size={16} /> Przychód
          </button>
          <button className="btn small" onClick={() => setForm('transfer')}>
            <Icon name="swap" size={16} /> Transfer
          </button>
          <button className="btn small" onClick={() => go('import')}>
            <Icon name="upload" size={16} /> Import
          </button>
        </div>

        <div className="chips" role="group" aria-label="Okres">
          {PERIODS.map((p) => (
            <button
              key={p}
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
        {period === 'month' ? <MonthNav value={monthSel} today={today} earliest={earliestMonth(txs.map((t) => t.date))} onChange={setMonthSel} /> : null}
        {period === 'custom' ? (
          <div className="grid two">
            <input type="date" aria-label="Od" value={custom.from} onChange={(e) => setCustom({ ...custom, from: e.target.value })} />
            <input type="date" aria-label="Do" value={custom.to} onChange={(e) => setCustom({ ...custom, to: e.target.value })} />
          </div>
        ) : null}
        <div className="muted small">
          {formatDatePL(range.from)} – {formatDatePL(range.to)} · porównanie z {formatDatePL(prev.from)} – {formatDatePL(prev.to)}
        </div>

        {missingRates.length ? (
          <div className="banner">
            <Icon name="alert" size={18} />
            <span>Operacje w {missingRates.join(', ')} nie weszły do podsumowania – brak kursu w Ustawieniach.</span>
          </div>
        ) : null}

        <div className="card">
          <div className="card-head">
            <h2>Wydatki według kategorii</h2>
            <button className="btn small ghost" onClick={() => go('reports')}>
              Raporty <Icon name="chevron" size={16} />
            </button>
          </div>
          {cats.length === 0 ? (
            <Empty icon="📊" title="Brak wydatków w tym okresie" />
          ) : (
            <CategoryChart
              rows={cats}
              currency={ctx.defaultCurrency}
              onPick={(r) => go('transactions', { cat: r.categoryId ?? 'none', from: range.from, to: range.to, kind: 'expense' })}
            />
          )}
        </div>

        <div className="grid cols-3">
          <button type="button" className="card stat tile-btn" aria-label="Pokaż przychody z tego okresu" onClick={() => go('transactions', { kind: 'income', from: range.from, to: range.to })}>
            <div className="muted small">Przychody</div>
            <div className="v pos num">{formatMoney(sum.income, ctx.defaultCurrency, { sign: true })}</div>
            <Delta cur={sum.income} prev={prevSum.income} />
          </button>
          <button type="button" className="card stat tile-btn" aria-label="Pokaż wydatki z tego okresu" onClick={() => go('transactions', { kind: 'expense', from: range.from, to: range.to })}>
            <div className="muted small">Wydatki</div>
            <div className="v neg num">{formatMoney(-sum.expense, ctx.defaultCurrency)}</div>
            <Delta cur={sum.expense} prev={prevSum.expense} invert />
          </button>
          <button type="button" className="card stat tile-btn" aria-label="Pokaż wszystkie operacje z tego okresu" onClick={() => go('transactions', { from: range.from, to: range.to })}>
            <div className="muted small">Bilans okresu</div>
            <div className={`v num ${sum.balance >= 0 ? 'pos' : 'neg'}`}>{formatMoney(sum.balance, ctx.defaultCurrency, { sign: true })}</div>
            <span className="d">przychody − wydatki (bez transferów)</span>
          </button>
        </div>

        {uncategorized > 0 ? (
          <div className="banner info">
            <Icon name="tag" size={18} />
            <span>
              {uncategorized} operacji bez kategorii.{' '}
              <button className="link" onClick={() => go('transactions', { cat: 'none', from: '0001-01-01', to: '9999-12-31' })}>
                Przejrzyj
              </button>
            </span>
          </div>
        ) : null}

        <div className="card">
          <div className="card-head">
            <h2>Ostatnie 6 miesięcy</h2>
          </div>
          <div className="chart-box" role="img" aria-label="Wykres słupkowy przychodów i wydatków miesięcznych">
            <ResponsiveContainer>
              <BarChart data={months} margin={{ left: -14, right: 4 }}>
                <CartesianGrid vertical={false} stroke="var(--line)" />
                <XAxis dataKey="name" tickLine={false} axisLine={false} fontSize={12} stroke="var(--muted)" />
                <YAxis tickLine={false} axisLine={false} fontSize={12} stroke="var(--muted)" tickFormatter={(v) => (v >= 1000 ? `${Math.round(v / 1000)} tys.` : String(v))} />
                <Tooltip formatter={(v) => formatMoney(Math.round(Number(v) * 100), ctx.defaultCurrency)} cursor={{ fill: 'var(--surface-2)' }} />
                <Bar dataKey="Przychody" fill="var(--income)" radius={[4, 4, 0, 0]} />
                <Bar dataKey="Wydatki" fill="var(--expense)" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <div className="row" style={{ justifyContent: 'center', gap: 18 }}>
            <span className="small">
              <span className="dot" style={{ background: 'var(--income)', display: 'inline-block', marginRight: 6 }} />
              Przychody
            </span>
            <span className="small">
              <span className="dot" style={{ background: 'var(--expense)', display: 'inline-block', marginRight: 6 }} />
              Wydatki
            </span>
          </div>
        </div>

        <div className="card" style={{ padding: '14px 12px 6px' }}>
          <div className="card-head" style={{ padding: '0 4px' }}>
            <h2>Ostatnie operacje</h2>
            <button className="btn small ghost" onClick={() => go('transactions', { from: '0001-01-01', to: '9999-12-31' })}>
              Wszystkie <Icon name="chevron" size={16} />
            </button>
          </div>
          {recent.length === 0 ? (
            <Empty icon="🧾" title="Brak operacji">
              <p>Dodaj pierwszą operację przyciskiem „+” albo zaimportuj wyciąg.</p>
            </Empty>
          ) : (
            <div className="list">
              {recent.map((t) => (
                <TxRow key={t.id} t={t} onClick={() => go('transactions', { q: t.counterparty || t.description, from: '0001-01-01', to: '9999-12-31' })} />
              ))}
            </div>
          )}
        </div>
      </div>
      {form ? <TxForm defaultKind={form} onClose={() => setForm(null)} /> : null}
    </>
  );
}
