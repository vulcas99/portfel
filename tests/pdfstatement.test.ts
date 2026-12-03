import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { parseStatement, parsePdfDate, type PdfItem, type PdfPage } from '../src/lib/pdfstatement';
import { buildPreview, detectMapping, normalizeRows, type ParsedFile } from '../src/lib/importer';
import type { Account } from '../src/types';

const it_ = (str: string, x: number, y: number, w = str.length * 4.5): PdfItem => ({ str, x, y, w });

/** Układ jak w eksporcie z aplikacji bankowej: Data | Operacja | Kwota | Saldo, kwoty zawijane, „Data księgowania” w osobnym wierszu. */
function bankA(): PdfPage {
  const items: PdfItem[] = [
    it_('Konto', 184, 793), it_(' ', 212, 793), it_('91 1090 1607 0000 0001 1226 9584', 221, 793),
    it_('Lista transakcji', 37, 745),
    it_('Data operacji', 40, 721, 60), it_('Operacja', 144, 721, 40), it_('Kwota', 437, 721, 25), it_('Saldo', 523, 721, 25),
  ];
  const rec = (y: number, date: string, text: string, amount: string, bal: string, wrapped = false) => {
    items.push(it_(date, 40, y), it_(text, 144, y), it_(amount, wrapped ? 395 : 406, y, 50), it_(bal, wrapped ? 480 : 489, y, 50));
    items.push(it_('Data księgowania', 40, y - 14), it_(date, 40, y - 27));
    if (wrapped) items.push(it_('PLN', 440, y - 14, 15), it_('PLN', 520, y - 14, 15));
  };
  rec(702, '16 lis 2026', 'Przelew na telefon', '100,00 PLN', '350,00 PLN');
  rec(656, '15 lis 2026', 'Wypłata z celu', '250,00 PLN', '250,00 PLN');
  rec(610, '15 lis 2026', 'Zakupy', '-500,00 PLN', '0,00 PLN');
  rec(564, '10 lis 2026', 'Wpłata na cel', '-1 970,23', '500,00', true);
  items.push(it_('Dokument jest wydrukiem komputerowym', 100, 440), it_('Strona 1 z 1', 500, 400));
  return { items };
}

/** Układ jak w historii transakcji z bankowości internetowej: dwie daty, opis z etykietami, dwie kolumny kwot. */
function bankB(): PdfPage {
  const items: PdfItem[] = [
    it_('Produkty: 89249000050000400029614285, 11249000050000400054432557, 557506******1523,', 65, 657),
    it_('DANE TRANSAKCJI', 65, 565),
    it_('Data', 65, 553), it_('transakcji', 65, 543), it_('Data', 120, 553), it_('księgowania', 120, 543),
    it_('Szczegóły transakcji', 175, 553), it_('Kwota', 425, 553), it_('Kwota w walucie', 495, 553), it_('rachunku', 495, 543),
  ];
  const lines = (y: number, d1: string, d2: string, text: string[], amt: string) => {
    items.push(it_(d1, 65, y), it_(d2, 120, y), it_(amt, 425, y, 50), it_(amt, 495, y, 50));
    text.forEach((t, i) => items.push(it_(t, 175, y - i * 10)));
  };
  lines(526, '17-11-2026', '17-11-2026', ['Nadawca: Jan Kowalski', 'Numer rachunku nadawcy: 11 2490 0005 0000 4000 5443', '2557', 'Odbiorca: PayU', 'Opis transakcji: Płatność BLIK'], '- 374,00 PLN');
  lines(473, '17-11-2026', '17-11-2026', ['Nadawca: Anna Nowak', 'Numer rachunku nadawcy: 45 1090 1607 0000 0001 4423', '6859', 'Odbiorca: Jan Kowalski', 'Opis transakcji: Przelew'], '120,00 PLN');
  lines(390, '14-11-2026', '16-11-2026', ['Transakcja kartą debetową', 'Opis transakcji: JMP S.A. BIEDRONKA 312 WOLSZTYN PL'], '- 27,99 PLN');
  return { items };
}

describe('parsePdfDate', () => {
  it('rozpoznaje daty słowne i numeryczne', () => {
    expect(parsePdfDate('16 lis 2026')).toBe('2026-11-16');
    expect(parsePdfDate('5 paź 2026')).toBe('2026-10-05');
    expect(parsePdfDate('15-11-2026')).toBe('2026-11-15');
    expect(parsePdfDate('Data księgowania')).toBeNull();
  });
});

describe('parseStatement – wyciąg w układzie A', () => {
  const r = parseStatement([bankA()]);
  it('czyta wszystkie operacje z kwotami i znakami, także zawinięte', () => {
    expect(r.rows.map((x) => [x[0], x[2], x[4]])).toEqual([
      ['2026-11-16', 'Przelew na telefon', '100,00'],
      ['2026-11-15', 'Wypłata z celu', '250,00'],
      ['2026-11-15', 'Zakupy', '-500,00'],
      ['2026-11-10', 'Wpłata na cel', '-1970,23'],
    ]);
  });
  it('bierze datę księgowania, numer rachunku i nie dokleja stopki do opisu', () => {
    expect(r.rows[0][1]).toBe('2026-11-16');
    expect(r.accountNumbers).toEqual(['91109016070000000112269584']);
    expect(r.rows[3][2]).not.toMatch(/Dokument|Strona/);
  });
  it('kontroluje salda co do grosza', () => {
    expect(r.balanceCheck).toEqual({ checked: 3, mismatches: 0 });
  });
  it('wykrywa błąd odczytu, gdy salda się nie zgadzają', () => {
    const page = bankA();
    const bad = page.items.find((i) => i.str === '250,00 PLN' && i.x === 489)!;
    bad.str = '999,00 PLN';
    expect(parseStatement([page]).balanceCheck!.mismatches).toBeGreaterThan(0);
  });
});

describe('parseStatement – wyciąg w układzie B', () => {
  const r = parseStatement([bankB()]);
  it('rozdziela kontrahenta, numer jego rachunku i opis', () => {
    expect(r.rows[0]).toEqual(['2026-11-17', '2026-11-17', 'Płatność BLIK', 'PayU', '-374,00', 'PLN']);
    expect(r.rows[1][3]).toBe('Anna Nowak · 45 1090 1607 0000 0001 4423 6859');
    expect(r.rows[1][4]).toBe('120,00');
  });
  it('dla płatności kartą bierze opis sprzedawcy', () => {
    expect(r.rows[2][2]).toBe('JMP S.A. BIEDRONKA 312 WOLSZTYN PL');
    expect(r.rows[2][0]).toBe('2026-11-14');
    expect(r.rows[2][1]).toBe('2026-11-16');
  });
  it('zbiera numery rachunków z listy „Produkty”', () => {
    expect(r.accountNumbers).toEqual(['89249000050000400029614285', '11249000050000400054432557']);
    expect(r.balanceCheck).toBeUndefined();
  });
});

describe('PDF bez tabeli', () => {
  it('zgłasza zrozumiały błąd dla pustego PDF (skan) i dla obcego dokumentu', () => {
    expect(() => parseStatement([{ items: [] }])).toThrow(/skan|tekstu/);
    expect(() => parseStatement([{ items: [it_('Zwykły dokument', 50, 700)] }])).toThrow(/CSV/);
  });
});

describe('PDF → podgląd importu: przelewy między własnymi kontami', () => {
  const acc = (id: string, name: string, accountNumber?: string): Account => ({
    id, name, type: 'osobisty', currency: 'PLN', openingBalance: 0, startDate: '2026-01-01', accountNumber,
    archived: false, includeInTotal: true, order: 0, createdAt: 'x',
  });
  const toParsed = (r: ReturnType<typeof parseStatement>): ParsedFile => ({ delimiter: 'PDF', headerRowIndex: 0, headers: r.headers, rows: r.rows, preamble: [] });

  it('mapowanie kolumn działa automatycznie', () => {
    const p = toParsed(parseStatement([bankB()]));
    const m = detectMapping(p.headers);
    expect(m).toMatchObject({ date: 'Data transakcji', bookingDate: 'Data księgowania', amount: 'Kwota', description: 'Opis', counterparty: 'Kontrahent', currency: 'Waluta' });
    const n = normalizeRows(p, m);
    expect(n.map((x) => x.amount)).toEqual([-37400, 12000, -2799]);
    expect(n.every((x) => x.errors.length === 0)).toBe(true);
  });

  it('wpłata/wypłata z celu oszczędnościowego jest transferem własnym, nie wydatkiem – i można to wyłączyć', () => {
    const p = toParsed(parseStatement([bankA()]));
    const n = normalizeRows(p, detectMapping(p.headers));
    const a = acc('a1', 'Konto Erste');
    const prev = buildPreview({ rows: n, account: a, accounts: [a], existing: [], rules: [], decisions: new Map() });
    const goal = prev.filter((x) => /cel/i.test(x.row.description));
    expect(goal).toHaveLength(2);
    expect(goal.every((x) => x.lonelyTransfer)).toBe(true);
    expect(prev.find((x) => x.row.description === 'Zakupy')!.lonelyTransfer).toBeUndefined();
  });

  it('przelew z jednego konta na drugie jest łączony po numerze rachunku i kwocie', () => {
    const rB = parseStatement([bankB()]);
    const pB = toParsed(rB);
    const mB = detectMapping(pB.headers);
    const alior = acc('alior', 'Alior', '11 2490 0005 0000 4000 5443 2557');
    const erste = acc('erste', 'Erste', '45 1090 1607 0000 0001 4423 6859');
    // na koncie Erste jest już wyjście 120 zł tego samego dnia
    const existing = [
      { id: 'e1', accountId: 'erste', date: '2026-11-17', amount: -12000, currency: 'PLN', kind: 'expense' as const, description: 'Przelew do Jana', source: 'import' as const, createdAt: 'x', updatedAt: 'x', updatedBy: 'x' },
    ];
    const prev = buildPreview({ rows: normalizeRows(pB, mB), account: alior, accounts: [alior, erste], existing, rules: [], decisions: new Map() });
    const inflow = prev.find((x) => x.row.amount === 12000)!;
    expect(inflow.transfer?.txId).toBe('e1');
    expect(inflow.transfer?.level).toBe('strong');
    expect(inflow.linkTransfer).toBe(true);
  });
});
