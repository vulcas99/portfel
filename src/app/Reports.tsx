import { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useData } from './data';
import { Empty, Icon, Money, ScreenHead } from './ui';
import { MonthNav, earliestMonth } from './MonthNav';
import { SWATCHES, useLocalState } from './helpers';
import { go } from './router';
import { formatMoney } from '../lib/money';
import { addMonths, endOfMonth, formatDatePL, monthKey, monthLabel, periodRange, previousRange, startOfMonth, todayISO, type PeriodKey } from '../lib/dates';
import { balanceHistory, buildLines, byCategory, byMerchant, monthlySeries, summarize, topExpenses } from '../lib/reports';
import { downloadText, transactionsToCsv } from '../lib/backup';
import { writeXlsx, type OutCell } from '../lib/xlsxwrite';

type RP = PeriodKey | 'last12';
type Tab = 'overview' | 'categories' | 'merchants' | 'top' | 'balances';

const PERIOD_OPTS: [RP, string][] = [
  ['month', 'Ten miesiąc'],
  ['lastMonth', 'Poprzedni miesiąc'],
  ['quarter', 'Kwartał'],
  ['year', 'Ten rok'],
  ['last12', 'Ostatnie 12 miesięcy'],
  ['custom', 'Własny zakres'],
];

const axisMoney = (v: number) => (Math.abs(v) >= 1000 ? `${Math.round(v / 1000)} tys.` : String(v));

export function Reports() {
  const { accounts, txs, categories, ctx, accountById } = useData();
  const today = todayISO();
  const [period, setPeriod] = useLocalState<RP>('repPeriod', 'year');
  const [custom, setCustom] = useLocalState('repCustom', { from: `${today.slice(0, 4)}-01-01`, to: today });
  const [tab, setTab] = useState<Tab>('overview');
  const [monthSel, setMonthSel] = useState(monthKey(today));
  const [accIds, setAccIds] = useState<string[]>([]);
  const [catKind, setCatKind] = useState<'expense' | 'income'>('expense');

  const range = useMemo(() => {
    if (period === 'last12') return { from: addMonths(startOfMonth(today), -11), to: today };
    if (period === 'month') return { from: `${monthSel}-01`, to: endOfMonth(`${monthSel}-01`) };
    return periodRange(period, today, custom);
  }, [period, custom, today, monthSel]);
  const prevRange = useMemo(() => previousRange(range, today), [range, today]);

  const filter = useMemo(() => ({ ...range, accountIds: accIds }), [range, accIds]);
  const { lines, missingRates } = useMemo(() => buildLines(txs, accounts, ctx, filter), [txs, accounts, ctx, filter]);
  const prevLines = useMemo(() => buildLines(txs, accounts, ctx, { ...prevRange, accountIds: accIds }).lines, [txs, accounts, ctx, prevRange, accIds]);
  const sum = summarize(lines);
  const prevSum = summarize(prevLines);

  const months = useMemo(() => {
    let from = monthKey(range.from);
    const to = monthKey(range.to > today ? today : range.to);
    // przy krótkich okresach pokazujemy 6 ostatnich miesięcy, żeby wykres miał sens
    const span = (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5)) - Number(from.slice(5));
    const trendFrom = span < 2 ? monthKey(addMonths(`${to}-01`, -5)) : from;
    from = trendFrom;
    const all = buildLines(txs, accounts, ctx, { from: `${from}-01`, to: range.to, accountIds: accIds }).lines;
    return monthlySeries(all, from, to);
  }, [range, txs, accounts, ctx, accIds, today]);

  const cats = useMemo(() => byCategory(lines, categories, catKind), [lines, categories, catKind]);
  const merchants = useMemo(() => byMerchant(lines).slice(0, 15), [lines]);
  const top = useMemo(() => topExpenses(lines, 15), [lines]);
  const histRange = useMemo(() => {
    const to = monthKey(today);
    return { from: monthKey(addMonths(startOfMonth(today), -11)), to };
  }, [today]);
  const history = useMemo(() => {
    const shown = accounts.filter((a) => (accIds.length ? accIds.includes(a.id) : a.includeInTotal));
    const series = shown.map((a) => ({ a, pts: balanceHistory(a, txs, histRange.from, histRange.to, today) }));
    const rows = series[0]?.pts.map((p, i) => {
      const row: Record<string, number | string> = { name: monthLabel(p.month, true), asOf: p.asOf, isToday: p.asOf === today ? 1 : 0 };
      for (const s of series) row[s.a.name] = s.pts[i].balance / 100;
      return row;
    });
    return { series, rows: rows ?? [] };
  }, [accounts, txs, accIds, histRange]);

  const diff = (cur: number, prev: number) => (prev === 0 ? null : Math.round(((cur - prev) / prev) * 100));
  const tabs: [Tab, string][] = [
    ['overview', 'Przegląd'],
    ['categories', 'Kategorie'],
    ['merchants', 'Sklepy'],
    ['top', 'Największe'],
    ['balances', 'Salda kont'],
  ];

  function exportCsv() {
    const ids = new Set(accIds.length ? accIds : accounts.map((a) => a.id));
    const rows = txs.filter((t) => t.date >= range.from && t.date <= range.to && ids.has(t.accountId));
    downloadText(`portfel-operacje-${range.from}_${range.to}.csv`, transactionsToCsv(rows, accounts, categories), 'text/csv;charset=utf-8');
  }

  function exportXlsx() {
    const ids = new Set(accIds.length ? accIds : accounts.map((a) => a.id));
    const accName = new Map(accounts.map((a) => [a.id, a.name]));
    const catName = new Map(categories.map((c) => [c.id, c.name]));
    const kinds: Record<string, string> = { income: 'Przychód', expense: 'Wydatek', transfer: 'Transfer', adjustment: 'Korekta' };
    const money = (v: number): OutCell => ({ money: v / 100 });
    const h = (t: string): OutCell => ({ text: t, bold: true });
    const expCats = byCategory(lines, categories, 'expense');
    const incCats = byCategory(lines, categories, 'income');
    const rows = txs
      .filter((t) => !t.deletedAt && t.date >= range.from && t.date <= range.to && ids.has(t.accountId))
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    const sheets = [
      {
        name: 'Podsumowanie',
        widths: [30, 18, 18],
        rows: [
          [h('Raport okresu'), `${formatDatePL(range.from)} – ${formatDatePL(range.to)}`],
          [h('Waluta raportu'), ctx.defaultCurrency],
          [],
          [h(''), h('Ten okres'), h('Poprzedni okres')],
          ['Przychody', money(sum.income), money(prevSum.income)],
          ['Wydatki', money(sum.expense), money(prevSum.expense)],
          ['Bilans (bez transferów)', money(sum.balance), money(prevSum.balance)],
        ] as OutCell[][],
      },
      {
        name: 'Wydatki wg kategorii',
        widths: [32, 16, 10],
        rows: [[h('Kategoria'), h('Kwota'), h('Udział')], ...expCats.map((c): OutCell[] => [`${c.name}`, money(c.amount), `${Math.round(c.share * 100)}%`])] as OutCell[][],
      },
      {
        name: 'Przychody wg kategorii',
        widths: [32, 16, 10],
        rows: [[h('Kategoria'), h('Kwota'), h('Udział')], ...incCats.map((c): OutCell[] => [`${c.name}`, money(c.amount), `${Math.round(c.share * 100)}%`])] as OutCell[][],
      },
      {
        name: 'Operacje',
        widths: [12, 22, 12, 14, 8, 26, 24, 40, 30],
        rows: [
          ['Data', 'Rachunek', 'Rodzaj', 'Kwota', 'Waluta', 'Kategoria', 'Kontrahent', 'Opis', 'Notatka'].map(h),
          ...rows.map((t): OutCell[] => [
            t.date,
            accName.get(t.accountId) ?? '',
            kinds[t.kind] ?? t.kind,
            money(t.amount),
            t.currency,
            t.splits?.length ? t.splits.map((x) => catName.get(x.categoryId) ?? '?').join(' + ') : t.categoryId ? (catName.get(t.categoryId) ?? '') : '',
            t.counterparty ?? '',
            t.description,
            t.note ?? '',
          ]),
        ] as OutCell[][],
      },
    ];
    const bytes = writeXlsx(sheets);
    const blob = new Blob([bytes as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `portfel-raport-${range.from}_${range.to}.xlsx`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  return (
    <>
      <ScreenHead
        title="Raporty"
        sub={`${formatDatePL(range.from)} – ${formatDatePL(range.to)}`}
        actions={
          <>
            <button className="btn small" onClick={exportXlsx}>
              <Icon name="download" size={16} /> Excel
            </button>
            <button className="btn small" onClick={exportCsv}>
              <Icon name="download" size={16} /> CSV
            </button>
            <button className="btn small" onClick={() => window.print()}>
              <Icon name="print" size={16} /> PDF
            </button>
          </>
        }
      />
      <div className="stack">
        <div className="card noprint">
          <div className="grid two">
            <select aria-label="Okres raportu" value={period} onChange={(e) => {
                if (e.target.value === 'month') setMonthSel(monthKey(today));
                setPeriod(e.target.value as RP);
              }}>
              {PERIOD_OPTS.map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </select>
            <div className="chips" style={{ alignItems: 'center' }} role="group" aria-label="Rachunki">
              <button className="chip" aria-pressed={accIds.length === 0} onClick={() => setAccIds([])}>
                Wszystkie
              </button>
              {accounts.map((a) => (
                <button
                  key={a.id}
                  className="chip"
                  aria-pressed={accIds.includes(a.id)}
                  onClick={() => setAccIds(accIds.includes(a.id) ? accIds.filter((x) => x !== a.id) : [...accIds, a.id])}
                >
                  {a.name.replace(' (demo)', '')}
                </button>
              ))}
            </div>
          </div>
          {period === 'month' ? (
            <div style={{ marginTop: 10 }}>
              <MonthNav value={monthSel} today={today} earliest={earliestMonth(txs.map((t) => t.date))} onChange={setMonthSel} />
            </div>
          ) : null}
          {period === 'custom' ? (
            <div className="grid two" style={{ marginTop: 10 }}>
              <input type="date" aria-label="Od" value={custom.from} onChange={(e) => setCustom({ ...custom, from: e.target.value })} />
              <input type="date" aria-label="Do" value={custom.to} onChange={(e) => setCustom({ ...custom, to: e.target.value })} />
            </div>
          ) : null}
        </div>

        {missingRates.length ? (
          <div className="banner">
            <Icon name="alert" size={18} />
            <span>Operacje w {missingRates.join(', ')} pominięto – ustaw kurs w Ustawieniach.</span>
          </div>
        ) : null}

        <div className="chips noprint" role="tablist" aria-label="Rodzaj raportu">
          {tabs.map(([k, l]) => (
            <button key={k} className="chip" role="tab" aria-pressed={tab === k} onClick={() => setTab(k)}>
              {l}
            </button>
          ))}
        </div>

        {tab === 'overview' && (
          <>
            <div className="grid cols-3">
              {[
                { l: 'Przychody', v: sum.income, p: prevSum.income, cls: 'pos', inv: false },
                { l: 'Wydatki', v: -sum.expense, p: prevSum.expense, cls: 'neg', inv: true },
                { l: 'Bilans', v: sum.balance, p: prevSum.balance, cls: sum.balance >= 0 ? 'pos' : 'neg', inv: false },
              ].map((s) => {
                const d = diff(Math.abs(s.v), Math.abs(s.p));
                return (
                  <div className="card stat" key={s.l}>
                    <div className="muted small">{s.l}</div>
                    <div className={`v num ${s.cls}`}>{formatMoney(s.v, ctx.defaultCurrency)}</div>
                    <span className="d">
                      {d === null ? 'brak porównania' : `${d > 0 ? '▲' : d < 0 ? '▼' : '•'} ${Math.abs(d)}% vs ${formatDatePL(prevRange.from)} – ${formatDatePL(prevRange.to)}`}
                    </span>
                  </div>
                );
              })}
            </div>
            <div className="card">
              <h2>Przychody i wydatki miesięcznie</h2>
              <div className="chart-box" style={{ height: 260 }} role="img" aria-label="Wykres słupkowy miesięcznych przychodów i wydatków">
                <ResponsiveContainer>
                  <BarChart data={months.map((m) => ({ name: monthLabel(m.month, true), Przychody: m.income / 100, Wydatki: m.expense / 100 }))} margin={{ left: -10, right: 4 }}>
                    <CartesianGrid vertical={false} stroke="var(--line)" />
                    <XAxis dataKey="name" tickLine={false} axisLine={false} fontSize={12} stroke="var(--muted)" />
                    <YAxis tickLine={false} axisLine={false} fontSize={12} stroke="var(--muted)" tickFormatter={axisMoney} />
                    <Tooltip formatter={(v) => formatMoney(Math.round(Number(v) * 100), ctx.defaultCurrency)} cursor={{ fill: 'var(--surface-2)' }} />
                    <Legend />
                    <Bar dataKey="Przychody" fill="var(--income)" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="Wydatki" fill="var(--expense)" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
            <div className="table-wrap">
              <table className="t">
                <thead>
                  <tr>
                    <th>Miesiąc</th>
                    <th className="right">Przychody</th>
                    <th className="right">Wydatki</th>
                    <th className="right">Bilans</th>
                  </tr>
                </thead>
                <tbody>
                  {months.map((m) => (
                    <tr key={m.month}>
                      <td style={{ textTransform: 'capitalize' }}>{monthLabel(m.month)}</td>
                      <td className="right pos num">{formatMoney(m.income, ctx.defaultCurrency)}</td>
                      <td className="right neg num">{formatMoney(-m.expense, ctx.defaultCurrency)}</td>
                      <td className={`right num ${m.balance >= 0 ? 'pos' : 'neg'}`}>{formatMoney(m.balance, ctx.defaultCurrency, { sign: true })}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="muted small">Transfery między własnymi rachunkami i korekty sald nie są wliczane do przychodów ani wydatków.</p>
          </>
        )}

        {tab === 'categories' && (
          <>
            <div className="seg noprint" style={{ maxWidth: 320 }}>
              <button className="exp" aria-pressed={catKind === 'expense'} onClick={() => setCatKind('expense')}>
                Wydatki
              </button>
              <button className="inc" aria-pressed={catKind === 'income'} onClick={() => setCatKind('income')}>
                Przychody
              </button>
            </div>
            {cats.length === 0 ? (
              <div className="card">
                <Empty icon="📊" title="Brak danych w tym okresie" />
              </div>
            ) : (
              <div className="grid main-side">
                <div className="card">
                  <div className="chart-box" style={{ height: 260 }} role="img" aria-label="Wykres kołowy kategorii">
                    <ResponsiveContainer>
                      <PieChart>
                        <Pie isAnimationActive={false} data={cats.map((c) => ({ name: c.name, value: c.amount / 100, color: c.color }))} dataKey="value" nameKey="name" innerRadius="55%" outerRadius="92%" paddingAngle={2} stroke="none">
                          {cats.map((c, i) => (
                            <Cell key={i} fill={c.color} />
                          ))}
                        </Pie>
                        <Tooltip formatter={(v) => formatMoney(Math.round(Number(v) * 100), ctx.defaultCurrency)} />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                  <div className="center muted small" style={{ textAlign: 'center' }}>
                    Razem: <b className="num">{formatMoney(cats.reduce((s, c) => s + c.amount, 0), ctx.defaultCurrency)}</b>
                  </div>
                </div>
                <div className="card" style={{ padding: '10px 14px' }}>
                  <div className="legend">
                    {cats.map((c) => (
                      <div key={c.categoryId ?? 'none'}>
                        <button
                          className="li"
                          onClick={() => go('transactions', { cat: c.categoryId ?? 'none', from: range.from, to: range.to, kind: catKind })}
                        >
                          <span className="dot" style={{ background: c.color }} />
                          <span className="grow">
                            {c.icon} {c.name}
                          </span>
                          <span className="muted small">{Math.round(c.share * 100)}%</span>
                          <span className="num" style={{ minWidth: 96, textAlign: 'right' }}>
                            {formatMoney(c.amount, ctx.defaultCurrency)}
                          </span>
                        </button>
                        {c.children.map((ch) => (
                          <div key={ch.categoryId} className="row small muted" style={{ padding: '2px 0 2px 28px' }}>
                            <span className="grow">{ch.name}</span>
                            <span className="num">{formatMoney(ch.amount, ctx.defaultCurrency)}</span>
                          </div>
                        ))}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </>
        )}

        {tab === 'merchants' && (
          <div className="card" style={{ padding: '10px 14px' }}>
            <h2>Wydatki według sklepów i odbiorców</h2>
            {merchants.length === 0 ? (
              <Empty icon="🏪" title="Brak wydatków w tym okresie" />
            ) : (
              <div className="stack" style={{ marginTop: 8 }}>
                {merchants.map((m) => (
                  <div key={m.name}>
                    <div className="row between">
                      <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.name}</span>
                      <span className="num">{formatMoney(m.amount, ctx.defaultCurrency)}</span>
                    </div>
                    <div className="bar" style={{ margin: '4px 0' }}>
                      <i style={{ width: `${Math.max(2, (m.amount / merchants[0].amount) * 100)}%` }} />
                    </div>
                    <div className="muted small">
                      {m.count} {m.count === 1 ? 'transakcja' : 'transakcji'}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {tab === 'top' && (
          <div className="card" style={{ padding: '10px 14px' }}>
            <h2>Największe pojedyncze wydatki</h2>
            {top.length === 0 ? (
              <Empty icon="💸" title="Brak wydatków w tym okresie" />
            ) : (
              <div className="list">
                {top.map((l, i) => (
                  <div className="item" key={l.txId + i} style={{ cursor: 'default' }}>
                    <span className="avatar" aria-hidden="true">
                      {i + 1}
                    </span>
                    <span className="grow" style={{ minWidth: 0 }}>
                      <div className="t">{l.counterparty || l.description || 'Wydatek'}</div>
                      <div className="s">
                        {formatDatePL(l.date)} · {accountById.get(l.accountId)?.name}
                      </div>
                    </span>
                    <Money value={-l.amount} currency={ctx.defaultCurrency} className="neg" />
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {tab === 'balances' && (
          <div className="card">
            <h2>Historia sald rachunków (12 miesięcy)</h2>
            {history.series.length === 0 ? (
              <Empty icon="🏦" title="Brak rachunków" />
            ) : (
              <>
                <div className="chart-box" style={{ height: 280 }} role="img" aria-label="Wykres sald rachunków w czasie">
                  <ResponsiveContainer>
                    <LineChart data={history.rows} margin={{ left: -6, right: 8 }}>
                      <CartesianGrid vertical={false} stroke="var(--line)" />
                      <XAxis dataKey="name" tickLine={false} axisLine={false} fontSize={11} stroke="var(--muted)" />
                      <YAxis tickLine={false} axisLine={false} fontSize={11} stroke="var(--muted)" width={56} tickFormatter={axisMoney} />
                      <Tooltip
                        formatter={(v) => formatMoney(Math.round(Number(v) * 100), ctx.defaultCurrency)}
                        labelFormatter={(_l, pl) => {
                          const p = pl?.[0]?.payload as { asOf?: string; isToday?: number } | undefined;
                          return p?.asOf ? `Saldo na ${p.isToday ? 'dziś, ' : 'koniec dnia '}${formatDatePL(p.asOf)}` : '';
                        }}
                      />
                      <Legend />
                      {history.series.map((s, i) => (
                        <Line key={s.a.id} type="monotone" dataKey={s.a.name} stroke={SWATCHES[(i * 3) % SWATCHES.length]} strokeWidth={2.4} dot={false} />
                      ))}
                    </LineChart>
                  </ResponsiveContainer>
                </div>
                <p className="muted small" style={{ marginTop: 8 }}>
                  Salda w walutach rachunków; wykres nie przelicza walut.
                </p>
              </>
            )}
          </div>
        )}
      </div>
    </>
  );
}
