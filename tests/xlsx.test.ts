import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { db } from '../src/lib/db';
import { ensureSeed } from '../src/lib/seed';
import { wipeAllData, createAccount } from '../src/lib/repo';
import { undoImport } from '../src/lib/importer';
import { excelSerialToISO, readXlsx } from '../src/lib/xlsxread';
import { buildOps, commitXlsx, looksLikeExpenseWorkbook, parseExpenseWorkbook, suggestPlan, EXTERNAL } from '../src/lib/xlsximport';

// Syntetyczny plik w układzie eksportu (bez prawdziwych danych).
const serial = (iso: string) => Math.round((Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) - Date.UTC(1899, 11, 30)) / 86400000);
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

function makeXlsx(sheets: Record<string, Array<Array<string | number | null>>>, opts: { inline?: boolean } = {}): ArrayBuffer {
  const shared: string[] = [];
  const si = (s: string) => {
    let i = shared.indexOf(s);
    if (i < 0) i = shared.push(s) - 1;
    return i;
  };
  const files: Record<string, Uint8Array> = {};
  const names = Object.keys(sheets);
  names.forEach((name, n) => {
    const rowsXml = sheets[name]
      .map((row, r) => {
        const cells = row
          .map((v, c) => {
            if (v === null) return '';
            const ref = `${String.fromCharCode(65 + c)}${r + 1}`;
            if (typeof v === 'number') return `<c r="${ref}"><v>${v}</v></c>`;
            if (/^D:\d{4}-\d{2}-\d{2}$/.test(v)) return `<c r="${ref}" s="1"><v>${serial(v.slice(2))}</v></c>`;
            if (opts.inline) return `<c r="${ref}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`;
            return `<c r="${ref}" t="s"><v>${si(v)}</v></c>`;
          })
          .join('');
        return `<row r="${r + 1}">${cells}</row>`;
      })
      .join('');
    files[`xl/worksheets/sheet${n + 1}.xml`] = strToU8(`<worksheet><sheetData>${rowsXml}</sheetData></worksheet>`);
  });
  files['xl/workbook.xml'] = strToU8(`<workbook><sheets>${names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`);
  files['xl/_rels/workbook.xml.rels'] = strToU8(
    `<Relationships>${names.map((_n, i) => `<Relationship Id="rId${i + 1}" Type="x" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`,
  );
  files['xl/styles.xml'] = strToU8('<styleSheet><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/></cellXfs></styleSheet>');
  files['xl/sharedStrings.xml'] = strToU8(`<sst>${shared.map((s) => `<si><t>${esc(s)}</t></si>`).join('')}</sst>`);
  const z = zipSync(files);
  return z.buffer.slice(z.byteOffset, z.byteOffset + z.byteLength) as ArrayBuffer;
}

const H_TX = ['Data i godzina', 'Kategoria', 'Konto', 'Kwota w walucie domyślnej', 'Waluta domyślna', 'Kwota w walucie konta', 'Waluta konta', 'Kwota transakcji w walucie transakcji', 'Waluta transakcji', 'Etykietki', 'Komentarz'];
const H_TR = ['Data i godzina', 'Wychodzące', 'Przychodzące', 'Kwota w walucie wychodzącej', 'Waluta wychodząca', 'Waluta w kwocie przychodzącej', 'Waluta przychodząca', 'Komentarz'];
const title = (t: string) => [t];

function sample() {
  return makeXlsx({
    Wydatki: [
      title('lista wydatki'),
      H_TX,
      ['D:2026-03-02', 'Artykuły spożywcze', 'Alior', 59.99, 'PLN', 59.99, 'PLN', '', '', '', 'Zakupy & co'],
      ['D:2026-03-02', 'Artykuły spożywcze', 'Alior', 59.99, 'PLN', 59.99, 'PLN', '', '', '', 'Zakupy & co'],
      ['D:2026-03-03', 'Londyn', 'Revolut GBP', 14.89, 'PLN', 3, 'GBP', '', '', 'podróż', ''],
      ['D:2026-03-04', 'Inne', 'Inne', 10, 'PLN', 10, 'PLN', '', '', '', ''],
    ],
    Dochody: [title('lista dochody'), H_TX, ['D:2026-03-05', 'Wypłata', 'Alior', 5000, 'PLN', 5000, 'PLN', '', '', '', 'Pensja']],
    Przelewy: [
      title('lista przelewy'),
      H_TR,
      ['D:2026-03-06', 'Alior', 'Gotówka', 200, 'PLN', '', '', ''],
      ['D:2026-03-07', 'Alior', 'Revolut GBP', 100, 'PLN', 20, 'GBP', 'Wymiana'],
      ['D:2026-03-08', 'Alior', 'Inne', 50, 'PLN', '', '', 'Do kogoś'],
    ],
  });
}

describe('czytnik xlsx', () => {
  it('konwertuje numery seryjne dat', () => {
    expect(excelSerialToISO(46023)).toBe('2026-01-01');
    expect(excelSerialToISO(serial('2026-12-31'))).toBe('2026-12-31');
  });
  it('czyta teksty (współdzielone i inline), liczby i daty', () => {
    for (const inline of [false, true]) {
      const sheets = readXlsx(makeXlsx({ A: [['x', 'D:2026-03-02', 5.5, null, 'a & b']] }, { inline }));
      expect(sheets[0].name).toBe('A');
      expect(sheets[0].rows[0]).toEqual(['x', '2026-03-02', 5.5, null, 'a & b']);
    }
  });
  it('odrzuca plik, który nie jest xlsx', () => {
    expect(() => readXlsx(new TextEncoder().encode('to nie zip').buffer as ArrayBuffer)).toThrow(/xlsx/);
  });
});

describe('parseExpenseWorkbook', () => {
  it('rozpoznaje arkusze, kwoty w walucie konta i przelewy', () => {
    const sheets = readXlsx(sample());
    expect(looksLikeExpenseWorkbook(sheets)).toBe(true);
    const p = parseExpenseWorkbook(sheets);
    expect(p.sheetCounts).toEqual({ expense: 4, income: 1, transfer: 3 });
    const gbp = p.entries.find((e) => e.account === 'Revolut GBP')!;
    expect(gbp.amount).toBe(300);
    expect(gbp.currency).toBe('GBP');
    expect(gbp.tag).toBe('podróż');
    const t = p.entries.find((e) => e.comment === 'Wymiana')!;
    expect(t).toMatchObject({ kind: 'transfer', amount: 10000, amountIn: 2000, currency: 'PLN', currencyIn: 'GBP', toAccount: 'Revolut GBP' });
    expect(p.entries.find((e) => e.toAccount === 'Gotówka')!.amountIn).toBe(20000);
    expect(p.from).toBe('2026-03-02');
    expect(p.to).toBe('2026-03-08');
  });
  it('nie rozpoznaje obcego arkusza', () => {
    expect(looksLikeExpenseWorkbook(readXlsx(makeXlsx({ Cokolwiek: [['a', 'b'], [1, 2]] })))).toBe(false);
  });
});

describe('import do bazy', () => {
  beforeEach(async () => {
    await wipeAllData();
    await ensureSeed();
    await db.accounts.clear();
    await db.transactions.clear();
  });

  it('tworzy rachunki, kategorie, przelewy i pozwala cofnąć', async () => {
    const parsed = parseExpenseWorkbook(readXlsx(sample()));
    const cats = await db.categories.toArray();
    const plan = suggestPlan(parsed, [], cats);
    expect(plan.categoryMap['expense|Artykuły spożywcze']).toBe('c-food');
    expect(plan.categoryMap['income|Wypłata']).toBe('i-salary');
    expect(plan.categoryMap['expense|Londyn']).toBe('new');
    plan.accountMap['Inne'] = EXTERNAL;
    const res = await commitXlsx('t.xlsx', parsed, plan);
    // 4 wydatki − 1 na koncie zewnętrznym + 1 przychód + 3 przelewy = 7 pozycji
    expect(res.importedCount).toBe(7);
    expect(res.createdAccounts).toBe(3); // Alior, Revolut GBP, Gotówka
    const accs = await db.accounts.toArray();
    expect(accs.find((a) => a.name === 'Revolut GBP')!.currency).toBe('GBP');
    expect(accs.find((a) => a.name === 'Gotówka')!.type).toBe('gotowka');
    const tx = await db.transactions.toArray();
    const alior = accs.find((a) => a.name === 'Alior')!;
    const gotowka = accs.find((a) => a.name === 'Gotówka')!;
    const rev = accs.find((a) => a.name === 'Revolut GBP')!;
    // dwa takie same zakupy tego samego dnia są zachowane
    expect(tx.filter((t) => t.description === 'Zakupy & co')).toHaveLength(2);
    expect(tx.find((t) => t.description === 'Zakupy & co')!.categoryId).toBe('c-food');
    // przelew własny = dwie nogi z tym samym transferId
    const legs = tx.filter((t) => t.kind === 'transfer' && t.accountId === gotowka.id);
    expect(legs).toHaveLength(1);
    const pair = tx.filter((t) => t.transferId === legs[0].transferId);
    expect(pair.map((t) => t.amount).sort((a, b) => a - b)).toEqual([-20000, 20000]);
    // przelew między walutami zachowuje obie kwoty
    const fx = tx.filter((t) => t.description === 'Wymiana');
    expect(fx.map((t) => `${t.accountId === alior.id ? 'A' : 'R'}${t.amount}${t.currency}`).sort()).toEqual(['A-10000PLN', 'R2000GBP']);
    expect(fx.find((t) => t.accountId === rev.id)!.kind).toBe('transfer');
    // przelew do konta zewnętrznego → wydatek bez kategorii
    const ext = tx.find((t) => t.description === 'Do kogoś')!;
    expect(ext).toMatchObject({ kind: 'expense', amount: -5000, accountId: alior.id });
    expect(ext.categoryId).toBeUndefined();
    expect(tx.every((t) => t.importId === res.id)).toBe(true);

    // ponowny import tego samego pliku niczego nie dubluje
    const again = buildOps(parsed, { ...plan, accountMap: Object.fromEntries(Object.entries(plan.accountMap).map(([k, v]) => [k, v === 'new' ? accs.find((a) => a.name === k)!.id : v])) }, tx);
    expect(again.toImport).toBe(0);
    expect(again.duplicates).toBe(7);

    const u = await undoImport(res.id);
    expect(u.removed).toBe(tx.length);
    expect(await db.transactions.count()).toBe(0);
  });

  it('łączy z istniejącym rachunkiem o tej samej nazwie i może zapisać przelew zewnętrzny jako pojedynczy przelew', async () => {
    const a = await createAccount({ name: 'Alior', type: 'osobisty', currency: 'PLN', openingBalance: 0, startDate: '2026-01-01', includeInTotal: true });
    const parsed = parseExpenseWorkbook(readXlsx(sample()));
    const plan = suggestPlan(parsed, [a], await db.categories.toArray());
    expect(plan.accountMap['Alior']).toBe(a.id);
    plan.accountMap['Inne'] = EXTERNAL;
    plan.externalTransfers = 'single';
    const res = await commitXlsx('t.xlsx', parsed, plan);
    expect(res.createdAccounts).toBe(2);
    const ext = (await db.transactions.toArray()).find((t) => t.description === 'Do kogoś')!;
    expect(ext.kind).toBe('transfer');
    expect(ext.transferId).toBeTruthy();
  });
});
