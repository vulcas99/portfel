import { unzipSync, strFromU8 } from 'fflate';

/**
 * Minimalny czytnik plików .xlsx (bez zewnętrznych bibliotek do arkuszy).
 * Zwraca wartości komórek: tekst, liczby, daty jako 'RRRR-MM-DD' (gdy komórka ma format daty), albo null.
 */
export type Cell = string | number | null;
export interface Sheet {
  name: string;
  rows: Cell[][];
}

const MAX_UNPACKED = 80 * 1024 * 1024;

function unescapeXml(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    }
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[e] ?? '';
  });
}

function attr(tag: string, name: string): string | undefined {
  const m = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag);
  return m ? unescapeXml(m[1]) : undefined;
}

function textOf(xml: string): string {
  // pomijamy fonetyczne dopiski (rPh) i składamy wszystkie <t>
  const clean = xml.replace(/<rPh[\s\S]*?<\/rPh>/g, '');
  let out = '';
  const re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(clean))) out += m[1];
  return unescapeXml(out);
}

function parseSharedStrings(xml: string): string[] {
  const out: string[] = [];
  const re = /<si(?:\s[^>]*)?>([\s\S]*?)<\/si>|<si\s*\/>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) out.push(m[1] ? textOf(m[1]) : '');
  return out;
}

const BUILTIN_DATE_FMT = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

function isDateFormatCode(code: string): boolean {
  const c = code.replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, '').replace(/\\./g, '');
  return /[dmyh]/i.test(c) && !/^(General|0|#)/i.test(c.trim());
}

/** Zwraca dla każdego indeksu stylu (xf), czy komórka jest formatowana jako data. */
function parseDateStyles(xml: string): boolean[] {
  const custom = new Map<number, string>();
  const nf = /<numFmt\s[^>]*>/g;
  let m: RegExpExecArray | null;
  while ((m = nf.exec(xml))) {
    const id = Number(attr(m[0], 'numFmtId'));
    const code = attr(m[0], 'formatCode');
    if (Number.isFinite(id) && code) custom.set(id, code);
  }
  const block = /<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml);
  const out: boolean[] = [];
  if (!block) return out;
  const xf = /<xf\s[^>]*?(?:\/>|>)/g;
  while ((m = xf.exec(block[1]))) {
    const id = Number(attr(m[0], 'numFmtId') ?? 0);
    const code = custom.get(id);
    out.push(code ? isDateFormatCode(code) : BUILTIN_DATE_FMT.has(id));
  }
  return out;
}

/** Numer seryjny Excela (system 1900, z błędem roku 1900) → RRRR-MM-DD. */
export function excelSerialToISO(serial: number, date1904 = false): string | null {
  if (!Number.isFinite(serial)) return null;
  const days = Math.floor(serial);
  const base = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const d = new Date(base + days * 86_400_000);
  const y = d.getUTCFullYear();
  if (y < 1900 || y > 2200) return null;
  return `${y}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

function colIndex(ref: string): number {
  const letters = /^[A-Z]+/i.exec(ref)?.[0].toUpperCase() ?? 'A';
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function parseSheet(xml: string, shared: string[], dateStyles: boolean[], date1904: boolean): Cell[][] {
  const rows: Cell[][] = [];
  const rowRe = /<row(\s[^>]*)?(?:\/>|>([\s\S]*?)<\/row>)/g;
  let rm: RegExpExecArray | null;
  let auto = 0;
  while ((rm = rowRe.exec(xml))) {
    const rIdx = rm[1] ? Number(attr(rm[1], 'r')) : NaN;
    const rowNo = Number.isFinite(rIdx) && rIdx > 0 ? rIdx - 1 : auto;
    auto = rowNo + 1;
    if (rowNo > 200_000) continue;
    const body = rm[2] ?? '';
    const row: Cell[] = [];
    const cellRe = /<c(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cm: RegExpExecArray | null;
    let col = 0;
    while ((cm = cellRe.exec(body))) {
      const tag = cm[1] ?? '';
      const ref = attr(tag, 'r');
      if (ref) col = colIndex(ref);
      const t = attr(tag, 't');
      const s = Number(attr(tag, 's') ?? 0);
      const inner = cm[2] ?? '';
      let value: Cell = null;
      if (t === 'inlineStr') {
        value = textOf(inner);
      } else {
        const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
        if (v !== undefined) {
          if (t === 's') value = shared[Number(v)] ?? '';
          else if (t === 'str' || t === 'e') value = unescapeXml(v);
          else if (t === 'b') value = v === '1' ? 1 : 0;
          else {
            const num = Number(v);
            if (Number.isFinite(num)) value = dateStyles[s] ? (excelSerialToISO(num, date1904) ?? num) : num;
          }
        }
      }
      if (col < 200) row[col] = value;
      col++;
    }
    for (let i = 0; i < row.length; i++) if (row[i] === undefined) row[i] = null;
    rows[rowNo] = row;
  }
  for (let i = 0; i < rows.length; i++) if (!rows[i]) rows[i] = [];
  return rows;
}

function resolvePath(base: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const parts = base.split('/').slice(0, -1);
  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg && seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}

export function isXlsx(buf: ArrayBuffer): boolean {
  const b = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
  return b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;
}

export function readXlsx(buf: ArrayBuffer): Sheet[] {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(new Uint8Array(buf), {
      filter: (f) => /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|styles\.xml|worksheets\/[^/]+\.xml)$/.test(f.name) && f.originalSize < MAX_UNPACKED,
    });
  } catch {
    throw new Error('Nie udało się otworzyć pliku – to nie wygląda na poprawny plik .xlsx.');
  }
  const text = (p: string) => (files[p] ? strFromU8(files[p]) : '');
  const wb = text('xl/workbook.xml');
  if (!wb) throw new Error('W pliku brakuje skoroszytu – to nie wygląda na plik Excela (.xlsx).');
  const rels = new Map<string, string>();
  for (const m of text('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\s[^>]*>/g)) {
    const id = attr(m[0], 'Id');
    const target = attr(m[0], 'Target');
    if (id && target) rels.set(id, resolvePath('xl/workbook.xml', target));
  }
  const shared = parseSharedStrings(text('xl/sharedStrings.xml'));
  const dateStyles = parseDateStyles(text('xl/styles.xml'));
  const date1904 = /<workbookPr[^>]*date1904="(1|true)"/.test(wb);
  const sheets: Sheet[] = [];
  for (const m of wb.matchAll(/<sheet\s[^>]*>/g)) {
    const name = attr(m[0], 'name');
    const rid = attr(m[0], 'r:id');
    const path = rid ? rels.get(rid) : undefined;
    if (!name || !path || !files[path]) continue;
    sheets.push({ name, rows: parseSheet(strFromU8(files[path]), shared, dateStyles, date1904) });
  }
  if (!sheets.length) throw new Error('W pliku nie znaleziono żadnych arkuszy.');
  return sheets;
}
