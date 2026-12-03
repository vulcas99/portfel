/** Kolory kategorii – wystarczająco dużo, by wycinki wykresu się nie powtarzały. */
export const PALETTE_COLORS = [
  '#3f9d6b', '#6b7fd7', '#d9a441', '#4a90b8', '#d9655b', '#b86bb5', '#5aa6a0', '#e0834a', '#8a7bc4', '#3cb4c4',
  '#2f9e74', '#c2547d', '#7a9a2e', '#b8793b', '#4f6bd1', '#d4c13c', '#a4537d', '#2a8fa6', '#cf6a3a', '#6aa84f',
  '#9b59b6', '#e05d8c', '#1f7a8c', '#a3a847', '#c0392b', '#5b6c8f', '#e5a823', '#16a085', '#8e6a4b', '#8b949e',
];

/** Daje każdemu elementowi unikalny kolor: powtórzone (lub puste) zastępuje pierwszym wolnym z palety. */
export function distinctColors<T extends { color: string }>(rows: T[], reserved: string[] = []): T[] {
  const used = new Set<string>(reserved.map((c) => c.toLowerCase()));
  const taken = new Set<string>();
  for (const r of rows) used.add(r.color.toLowerCase());
  const spare = PALETTE_COLORS.filter((c) => !used.has(c.toLowerCase()));
  let i = 0;
  return rows.map((r) => {
    const key = r.color.toLowerCase();
    if (!taken.has(key)) {
      taken.add(key);
      return r;
    }
    const next = spare[i++] ?? PALETTE_COLORS[(i++ + 3) % PALETTE_COLORS.length];
    taken.add(next.toLowerCase());
    return { ...r, color: next };
  });
}
