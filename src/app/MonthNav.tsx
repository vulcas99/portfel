import { useMemo } from 'react';
import { addMonths, monthKey, monthLabel } from '../lib/dates';
import { Icon } from './ui';

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Wybór miesiąca: strzałki oraz lista rozwijana (działa tak samo na telefonie i komputerze),
 * dzięki czemu nie trzeba cofać się miesiąc po miesiącu.
 */
export function MonthNav({
  value,
  onChange,
  today,
  earliest,
}: {
  value: string;
  onChange: (m: string) => void;
  today: string;
  /** Najstarszy miesiąc z danymi (RRRR-MM); domyślnie 36 miesięcy wstecz. */
  earliest?: string;
}) {
  const cur = monthKey(today);
  const options = useMemo(() => {
    const floor = monthKey(addMonths(`${cur}-01`, -11)); // zawsze co najmniej 12 miesięcy wstecz
    const first = earliest && earliest < floor ? earliest : floor;
    const list: string[] = [];
    for (let m = cur; m >= first && list.length < 240; m = monthKey(addMonths(`${m}-01`, -1))) list.push(m);
    if (!list.includes(value)) list.push(value);
    return list.sort().reverse();
  }, [cur, earliest, value]);

  const step = (n: number) => onChange(monthKey(addMonths(`${value}-01`, n)));

  return (
    <div className="month-nav" role="group" aria-label="Wybór miesiąca">
      <button type="button" className="iconbtn" aria-label="Poprzedni miesiąc" onClick={() => step(-1)}>
        <span style={{ display: 'inline-flex', transform: 'rotate(180deg)' }}>
          <Icon name="chevron" size={20} />
        </span>
      </button>
      <select className="month-select" aria-label="Wybierz miesiąc" value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((m) => (
          <option key={m} value={m}>
            {cap(monthLabel(m))}
          </option>
        ))}
      </select>
      <button type="button" className="iconbtn" aria-label="Następny miesiąc" disabled={value >= cur} onClick={() => step(1)}>
        <Icon name="chevron" size={20} />
      </button>
    </div>
  );
}

/** Najstarszy miesiąc (RRRR-MM) z listy dat. */
export function earliestMonth(dates: Iterable<string>): string | undefined {
  let min: string | undefined;
  for (const d of dates) if (d && d.length >= 7 && (!min || d < min)) min = d;
  return min ? monthKey(min) : undefined;
}
