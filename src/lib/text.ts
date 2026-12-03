/** Małe litery, bez polskich znaków diakrytycznych, tylko litery/cyfry rozdzielone spacją. */
export function normalize(input: string | undefined | null): string {
  if (!input) return '';
  return input
    .toLowerCase()
    .replace(/ł/g, 'l')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function digitsOnly(input: string | undefined | null): string {
  return (input ?? '').replace(/\D+/g, '');
}

function tokens(s: string): string[] {
  return normalize(s)
    .split(' ')
    .filter((t) => t.length > 1 || /\d/.test(t));
}

/** Podobieństwo opisów 0..1 (maksimum ze współczynnika Dice'a i zawierania mniejszego zbioru słów w większym). */
export function similarity(a: string, b: string): number {
  const ta = new Set(tokens(a));
  const tb = new Set(tokens(b));
  if (ta.size === 0 && tb.size === 0) return 0.6;
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  const dice = (2 * inter) / (ta.size + tb.size);
  const contain = inter / Math.min(ta.size, tb.size);
  return Math.max(dice, contain);
}
