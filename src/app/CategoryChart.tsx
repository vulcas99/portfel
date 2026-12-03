import { useMemo, useState } from 'react';
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts';
import { formatMoney } from '../lib/money';
import type { CategoryRow } from '../lib/reports';

const MAX_SLICES = 7;

/**
 * Wykres struktury wydatków: pierścień z sumą w środku oraz ranking kategorii
 * (pasek proporcjonalny do największej kategorii, procent i kwota). Dotknięcie wiersza lub wycinka
 * otwiera operacje tej kategorii.
 */
export function CategoryChart({
  rows,
  currency,
  centerLabel = 'Wydatki',
  onPick,
}: {
  rows: CategoryRow[];
  currency: string;
  centerLabel?: string;
  onPick?: (row: CategoryRow) => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const total = rows.reduce((s, r) => s + r.amount, 0);
  const slices = useMemo(() => {
    const top = rows.slice(0, MAX_SLICES).map((r) => ({ name: r.name, value: r.amount / 100, color: r.color, row: r as CategoryRow | null }));
    const rest = rows.slice(MAX_SLICES).reduce((s, r) => s + r.amount, 0);
    if (rest > 0) top.push({ name: 'Pozostałe', value: rest / 100, color: '#9aa7a4', row: null });
    return top;
  }, [rows]);
  const max = rows[0]?.amount || 1;
  const shown = showAll ? rows : rows.slice(0, 8);

  return (
    <div className="catchart">
      <div className="catchart-donut" role="img" aria-label={`Wykres kołowy: ${centerLabel.toLowerCase()} według kategorii`}>
        <ResponsiveContainer>
          <PieChart>
            <Pie
              isAnimationActive={false}
              data={slices}
              dataKey="value"
              nameKey="name"
              innerRadius="62%"
              outerRadius="96%"
              paddingAngle={slices.length > 1 ? 2 : 0}
              stroke="none"
              style={{ cursor: onPick ? 'pointer' : undefined }}
              onClick={(_d, i) => {
                const r = slices[i]?.row;
                if (r && onPick) onPick(r);
              }}
            >
              {slices.map((s, i) => (
                <Cell key={i} fill={s.color} />
              ))}
            </Pie>
            <Tooltip formatter={(v) => formatMoney(Math.round(Number(v) * 100), currency)} />
          </PieChart>
        </ResponsiveContainer>
        <div className="catchart-center" aria-hidden="true">
          <span className="muted small">{centerLabel}</span>
          <b className="num">{formatMoney(total, currency)}</b>
        </div>
      </div>
      <ol className="catchart-list">
        {shown.map((r) => (
          <li key={r.categoryId ?? 'none'}>
            <button type="button" onClick={() => onPick?.(r)} disabled={!onPick}>
              <span className="top">
                <span className="dot" style={{ background: r.color }} />
                <span className="grow">
                  {r.icon} {r.name}
                </span>
                <span className="muted small">{Math.round(r.share * 100)}%</span>
                <span className="num amt">{formatMoney(r.amount, currency)}</span>
              </span>
              <span className="bar" aria-hidden="true">
                <span style={{ width: `${Math.max(3, Math.round((r.amount / max) * 100))}%`, background: r.color }} />
              </span>
            </button>
          </li>
        ))}
      </ol>
      {rows.length > 8 ? (
        <button type="button" className="btn small ghost" onClick={() => setShowAll((v) => !v)}>
          {showAll ? 'Pokaż mniej' : `Pokaż wszystkie (${rows.length})`}
        </button>
      ) : null}
    </div>
  );
}
