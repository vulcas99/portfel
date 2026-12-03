/**
 * Parsuje kwotę zapisaną po polsku lub angielsku do groszy (liczba całkowita).
 * Obsługuje: "1 234,56", "1.234,56", "1,234.56", "-12.50", "−12,50", "12,50 zł", "(12,50)", "12,50-".
 * Zwraca null, gdy tekstu nie da się jednoznacznie odczytać.
 */
export function parseAmount(input: string | number | null | undefined): number | null {
  if (input === null || input === undefined) return null;
  if (typeof input === 'number') return Number.isFinite(input) ? Math.round(input * 100) : null;

  let s = input.trim();
  if (!s) return null;
  s = s.replace(/[−–—]/g, '-');
  s = s.replace(/[\s  ]/g, '');
  s = s.replace(/(pln|zł|zl|eur|usd|gbp|chf|czk|€|\$|£)/gi, '');

  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  if (s.startsWith('-')) {
    negative = true;
    s = s.slice(1);
  } else if (s.startsWith('+')) {
    s = s.slice(1);
  }
  if (s.endsWith('-')) {
    negative = true;
    s = s.slice(0, -1);
  }
  if (!/^[\d.,]+$/.test(s) || !/\d/.test(s)) return null;

  const lastDot = s.lastIndexOf('.');
  const lastComma = s.lastIndexOf(',');
  let intPart: string;
  let frac = '';

  if (lastDot >= 0 && lastComma >= 0) {
    const dec = Math.max(lastDot, lastComma);
    intPart = s.slice(0, dec).replace(/[.,]/g, '');
    frac = s.slice(dec + 1);
  } else if (lastComma >= 0 || lastDot >= 0) {
    const sep = lastComma >= 0 ? ',' : '.';
    const parts = s.split(sep);
    if (parts.length > 2) {
      intPart = parts.join('');
    } else if (parts[1].length === 3 && parts[0] !== '0' && parts[0] !== '' && parts[0].length <= 3) {
      // "1.234" lub "1,234" – separator tysięcy
      intPart = parts.join('');
    } else {
      intPart = parts[0];
      frac = parts[1];
    }
  } else {
    intPart = s;
  }

  const f3 = (frac + '000').slice(0, 3);
  let cents = Number(f3.slice(0, 2));
  if (Number(f3[2]) >= 5) cents += 1;
  const whole = Number(intPart || '0');
  if (!Number.isFinite(whole)) return null;
  const total = whole * 100 + cents;
  return negative ? -total : total;
}

export function formatMoney(minor: number, currency = 'PLN', opts: { sign?: boolean } = {}): string {
  const value = minor / 100;
  let out: string;
  try {
    const options = { style: 'currency', currency, currencyDisplay: 'narrowSymbol', useGrouping: 'always' } as Intl.NumberFormatOptions;
    out = new Intl.NumberFormat('pl-PL', options).format(Math.abs(value));
  } catch {
    out = `${Math.abs(value).toFixed(2).replace('.', ',')} ${currency}`;
  }
  if (minor < 0) return `−${out}`;
  if (opts.sign && minor > 0) return `+${out}`;
  return out;
}

/** Wartość do pola tekstowego, np. 123456 -> "1234,56". */
export function toInputValue(minor: number): string {
  const abs = Math.abs(minor);
  const whole = Math.floor(abs / 100);
  const cents = String(abs % 100).padStart(2, '0');
  return `${minor < 0 ? '-' : ''}${whole},${cents}`;
}

export function convert(
  minor: number,
  currency: string,
  defaultCurrency: string,
  rates: Record<string, number>,
): number | null {
  if (currency === defaultCurrency) return minor;
  const rate = rates[currency];
  if (!rate || !(rate > 0)) return null;
  return Math.round(minor * rate);
}
