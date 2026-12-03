export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export type Data = Record<string, unknown>;

function isPlain(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Usuwa undefined i sortuje klucze – dwa równe rekordy dają ten sam napis. */
export function canon(v: unknown): string {
  return JSON.stringify(norm(v));
}

function norm(v: unknown): unknown {
  if (Array.isArray(v)) return v.map((x) => (x === undefined ? null : norm(x)));
  if (isPlain(v)) {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v).sort()) {
      if (v[k] !== undefined) out[k] = norm(v[k]);
    }
    return out;
  }
  return v;
}

export function sameData(a: unknown, b: unknown): boolean {
  return canon(a) === canon(b);
}

/** Kopia przez JSON – to samo, co zobaczy serwer (bez undefined). */
export function plain<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

export interface MergeResult {
  merged: Data;
  /** Pola, które zmieniono po obu stronach na różne wartości. */
  conflicts: string[];
}

/**
 * Scalanie trójstronne: base = ostatnio zsynchronizowana wersja, local = moja, remote = cudza.
 * Pole zmienione tylko po jednej stronie – bierzemy tę zmianę. Zmienione po obu – wygrywa nowsza
 * (wg pola updatedAt), a przy remisie wersja z serwera. Zagnieżdżone obiekty scalamy pole po polu.
 */
export function merge3(base: Data, local: Data, remote: Data): MergeResult {
  const conflicts: string[] = [];
  const localNewer =
    typeof local.updatedAt === 'string' && typeof remote.updatedAt === 'string' && local.updatedAt > remote.updatedAt;

  const walk = (b: Data, l: Data, r: Data, path: string): Data => {
    const out: Data = {};
    const keys = new Set([...Object.keys(b), ...Object.keys(l), ...Object.keys(r)]);
    for (const k of keys) {
      const bv = b[k];
      const lv = l[k];
      const rv = r[k];
      const at = path ? `${path}.${k}` : k;
      let pick: unknown;
      if (sameData(lv, rv)) pick = lv;
      else if (sameData(bv, lv)) pick = rv;
      else if (sameData(bv, rv)) pick = lv;
      else if (isPlain(lv) && isPlain(rv)) pick = walk(isPlain(bv) ? bv : {}, lv, rv, at);
      else {
        if (at !== 'updatedAt' && at !== 'updatedBy') conflicts.push(at);
        pick = localNewer ? lv : rv;
      }
      if (pick !== undefined) out[k] = pick;
    }
    return out;
  };

  return { merged: walk(base, local, remote, ''), conflicts };
}
