import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/lib/db';
import { ensureSeed } from '../src/lib/seed';
import {
  createAccount,
  createTransaction,
  createTransfer,
  reconcileAccount,
  restoreTransaction,
  trashTransaction,
  unlinkTransfer,
  updateTransaction,
  applyRules,
  wipeAllData,
} from '../src/lib/repo';
import {
  buildPreview,
  commitImport,
  decodeBytes,
  detectMapping,
  loadPreviewContext,
  normalizeRows,
  parseCsvText,
  previewCounts,
  undoImport,
} from '../src/lib/importer';
import { balanceMap, totalBalance } from '../src/lib/balances';
import { buildLines, byCategory, summarize } from '../src/lib/reports';
import { backupIssues, checkIntegrity, exportBackup, parseBackup, restoreBackup } from '../src/lib/backup';
import type { Account, ColumnMapping } from '../src/types';

const PKO_CSV = `"Data operacji","Data waluty","Typ transakcji","Kwota","Waluta","Saldo po transakcji","Opis transakcji","","",""
"2026-11-03","2026-11-03","Płatność kartą","-135,47","PLN","10 000,00","Tytuł: ","Lokalizacja: Adres: JMP S.A. BIEDRONKA 1234","Miasto: WARSZAWA","Data i czas operacji: 2026-11-03"
"2026-11-04","2026-11-04","Płatność kartą","-12,00","PLN","9 988,00","Tytuł: ","Lokalizacja: Adres: KAWIARNIA RYNEK","Miasto: KRAKOW","Data i czas operacji: 2026-11-04"
"2026-11-04","2026-11-04","Płatność kartą","-12,00","PLN","9 976,00","Tytuł: ","Lokalizacja: Adres: KAWIARNIA RYNEK","Miasto: KRAKOW","Data i czas operacji: 2026-11-04"
"2026-11-10","2026-11-10","Przelew przychodzący","6 500,00","PLN","16 476,00","Tytuł: Wynagrodzenie za listopad","Rachunek nadawcy: 11 1111 1111 1111 1111 1111 1111","Nazwa nadawcy: PRACODAWCA SP Z O O",""
"2026-11-12","2026-11-12","Przelew własny","-500,00","PLN","15 976,00","Tytuł: Przelew na Revolut","Rachunek odbiorcy: 22 2222 2222 2222 2222 2222 2222","Nazwa odbiorcy: Jan Kowalski",""
`;

const REVOLUT_CSV = `Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance
TOPUP,Current,2026-11-12 10:15:00,2026-11-12 10:15:02,Top-up by *1234,500.00,0.00,PLN,COMPLETED,820.00
CARD_PAYMENT,Current,2026-11-13 08:00:00,2026-11-13 08:00:05,Cinema City,-64.50,0.00,PLN,COMPLETED,755.50
CARD_PAYMENT,Current,2026-11-14 08:00:00,,Uber,-30.00,0.00,PLN,PENDING,755.50
EXCHANGE,Current,2026-11-15 08:00:00,2026-11-15 08:00:05,Opłata,-10.00,1.50,PLN,COMPLETED,744.00
`;

async function makeAccounts() {
  const base = {
    type: 'osobisty' as const,
    currency: 'PLN',
    openingBalance: 1_000_000,
    startDate: '2026-01-01',
    includeInTotal: true,
  };
  const pko = await createAccount({ ...base, name: 'PKO' });
  const rev = await createAccount({ ...base, name: 'Revolut', openingBalance: 100_000 });
  return { pko, rev };
}

async function doImport(csv: string, account: Account, mapping?: ColumnMapping) {
  const parsed = parseCsvText(csv);
  const m = mapping ?? detectMapping(parsed.headers);
  const rows = normalizeRows(parsed, m);
  const ctx = await loadPreviewContext(account.id);
  const preview = buildPreview({ rows, ...ctx });
  const batch = await commitImport({ fileName: 'test.csv', accountId: account.id, rows: preview });
  return { preview, batch };
}

async function allTx() {
  return db.transactions.toArray();
}

beforeEach(async () => {
  await wipeAllData();
  await db.settings.clear();
  await ensureSeed();
});

describe('odczyt CSV', () => {
  it('rozpoznaje kolumny PKO (kolumny opisu bez nagłówków)', () => {
    const parsed = parseCsvText(PKO_CSV);
    const m = detectMapping(parsed.headers);
    expect(m.date).toBe('Data operacji');
    expect(m.amount).toBe('Kwota');
    expect(m.description).toBe('Opis transakcji');
    const rows = normalizeRows(parsed, m);
    expect(rows).toHaveLength(5);
    expect(rows[0].amount).toBe(-13547);
    expect(rows[0].description).toContain('BIEDRONKA');
    expect(rows[0].description.startsWith('JMP S.A. BIEDRONKA')).toBe(true);
    expect(rows[0].description).not.toMatch(/Tytuł: ·/);
    expect(rows[3].amount).toBe(650000);
  });

  it('rozpoznaje Revolut i pomija operacje niezrealizowane, odejmując prowizję', () => {
    const parsed = parseCsvText(REVOLUT_CSV);
    const m = detectMapping(parsed.headers);
    expect(m.date).toBe('Started Date');
    expect(m.bookingDate).toBe('Completed Date');
    const rows = normalizeRows(parsed, m);
    expect(rows[2].skippedReason).toBeTruthy();
    expect(rows[3].amount).toBe(-1150);
    expect(rows[0].amount).toBe(50000);
  });

  it('obsługuje mBank: wiersze przed nagłówkiem, średniki, kwoty z walutą', () => {
    const mbank = `mBank S.A. Bankowość Detaliczna;;;;;;;
Lista operacji;;;;;;;

#Data księgowania;#Data operacji;#Opis operacji;#Tytuł;#Nadawca/Odbiorca;#Numer konta;#Kwota;#Saldo po operacji;
2026-11-03;2026-11-02;ZAKUP PRZY UŻYCIU KARTY;BIEDRONKA 123;;;-135,47 PLN;1 000,00 PLN;
2026-11-05;2026-11-05;PRZELEW PRZYCHODZĄCY;Wynagrodzenie;PRACODAWCA;11111111111111111111111111;6 500,00 PLN;7 500,00 PLN;
`;
    const parsed = parseCsvText(mbank);
    expect(parsed.delimiter).toBe(';');
    const m = detectMapping(parsed.headers);
    expect(m.date).toBe('Data operacji');
    expect(m.bookingDate).toBe('Data księgowania');
    expect(m.amount).toBe('Kwota');
    const rows = normalizeRows(parsed, m);
    expect(rows).toHaveLength(2);
    expect(rows[0].date).toBe('2026-11-02');
    expect(rows[0].bookingDate).toBe('2026-11-03');
    expect(rows[0].amount).toBe(-13547);
  });

  it('dekoduje Windows-1250', () => {
    const bytes = new Uint8Array([0x5a, 0xb3, 0x6f, 0x74, 0xfd]); // "Złotý" w cp1250: ł=0xB3, ý=0xFD
    const { text, encoding } = decodeBytes(bytes.buffer);
    expect(encoding).toBe('Windows-1250');
    expect(text.startsWith('Zło')).toBe(true);
  });
});

describe('duplikaty', () => {
  it('import tego samego pliku dwa razy nie powoduje podwójnego księgowania', async () => {
    const { pko } = await makeAccounts();
    const first = await doImport(PKO_CSV, pko);
    expect(first.batch.importedCount).toBe(5);
    const before = (await allTx()).length;
    const second = await doImport(PKO_CSV, pko);
    expect(second.batch.importedCount).toBe(0);
    expect(previewCounts(second.preview).duplicates).toBe(5);
    expect((await allTx()).length).toBe(before);
  });

  it('dwa prawdziwe zakupy za tę samą kwotę tego samego dnia nie są duplikatami', async () => {
    const { pko } = await makeAccounts();
    const { batch } = await doImport(PKO_CSV, pko);
    expect(batch.importedCount).toBe(5);
    const coffee = (await allTx()).filter((t) => t.amount === -1200);
    expect(coffee).toHaveLength(2);
  });

  it('częściowo pokrywające się wyciągi zachowują wszystkie prawdziwe operacje', async () => {
    const { pko } = await makeAccounts();
    const lines = PKO_CSV.trim().split('\n');
    const header = lines[0];
    const a = [header, ...lines.slice(1, 4)].join('\n'); // wiersze 1-3
    const b = [header, ...lines.slice(3, 6)].join('\n'); // wiersze 3-5 (nakładanie na wierszu 3)
    await doImport(a, pko);
    const r = await doImport(b, pko);
    expect(r.batch.importedCount).toBe(2);
    expect((await allTx()).length).toBe(5);
  });

  it('podejrzany duplikat zachowuje kategorię z reguł, jeśli użytkownik go zaimportuje', async () => {
    const { pko } = await makeAccounts();
    await createTransaction({ accountId: pko.id, date: '2026-11-03', amount: -13547, currency: 'PLN', description: 'zakupy' });
    const parsed = parseCsvText(PKO_CSV);
    const rows = normalizeRows(parsed, detectMapping(parsed.headers));
    const preview = buildPreview({ rows, ...(await loadPreviewContext(pko.id)) });
    expect(preview[0].status).toBe('suspected');
    expect(preview[0].categoryId).toBe('c-food');
  });

  it('wykrywa potencjalny duplikat względem operacji wpisanej ręcznie (podejrzany, nie pewny)', async () => {
    const { pko } = await makeAccounts();
    await createTransaction({
      accountId: pko.id,
      date: '2026-11-03',
      amount: -13547,
      currency: 'PLN',
      description: 'zakupy spożywcze',
    });
    const parsed = parseCsvText(PKO_CSV);
    const rows = normalizeRows(parsed, detectMapping(parsed.headers));
    const preview = buildPreview({ rows, ...(await loadPreviewContext(pko.id)) });
    expect(preview[0].status).toBe('suspected');
    expect(preview[0].decision).toBe('import');
  });

  it('identyfikator bankowy rozstrzyga: różne ID = różne operacje, to samo ID = duplikat', async () => {
    const { pko } = await makeAccounts();
    const csv = (id: string) => `Data;Kwota;Opis;Numer transakcji\n2026-11-03;-10,00;Sklep;${id}\n`;
    await doImport(csv('A1'), pko);
    const diff = await doImport(csv('B2'), pko);
    expect(diff.batch.importedCount).toBe(1);
    const same = await doImport(csv('A1'), pko);
    expect(same.batch.importedCount).toBe(0);
  });

  it('ponowny import po cofnięciu przywraca operacje', async () => {
    const { pko } = await makeAccounts();
    const first = await doImport(PKO_CSV, pko);
    const undone = await undoImport(first.batch.id);
    expect(undone.removed).toBe(5);
    expect((await allTx()).length).toBe(0);
    const again = await doImport(PKO_CSV, pko);
    expect(again.batch.importedCount).toBe(5);
  });
});

describe('transfery', () => {
  it('ręczny transfer nie zmienia przychodów ani wydatków, a salda się zgadzają', async () => {
    const { pko, rev } = await makeAccounts();
    await createTransfer({ fromAccountId: pko.id, toAccountId: rev.id, date: '2026-11-05', amountOut: 100_000 });
    const txs = await allTx();
    const accounts = await db.accounts.toArray();
    const bal = balanceMap(accounts, txs);
    expect(bal.get(pko.id)).toBe(1_000_000 - 100_000);
    expect(bal.get(rev.id)).toBe(100_000 + 100_000);
    const { lines } = buildLines(txs, accounts, { defaultCurrency: 'PLN', rates: {} });
    expect(summarize(lines)).toEqual({ income: 0, expense: 0, balance: 0 });
    expect(totalBalance(accounts, bal, 'PLN', {}).total).toBe(1_100_000);
  });

  it('prowizja transferu jest zwykłym wydatkiem', async () => {
    const { pko, rev } = await makeAccounts();
    await createTransfer({ fromAccountId: pko.id, toAccountId: rev.id, date: '2026-11-05', amountOut: 100_000, fee: 500 });
    const txs = await allTx();
    const accounts = await db.accounts.toArray();
    const { lines } = buildLines(txs, accounts, { defaultCurrency: 'PLN', rates: {} });
    expect(summarize(lines).expense).toBe(500);
  });

  it('transfer między walutami wymaga kwoty po obu stronach', async () => {
    const pko = await createAccount({ name: 'PLN', type: 'osobisty', currency: 'PLN', openingBalance: 0, startDate: '2026-01-01', includeInTotal: true });
    const eur = await createAccount({ name: 'EUR', type: 'walutowy', currency: 'EUR', openingBalance: 0, startDate: '2026-01-01', includeInTotal: true });
    await expect(createTransfer({ fromAccountId: pko.id, toAccountId: eur.id, date: '2026-11-05', amountOut: 43_000 })).rejects.toThrow();
    await createTransfer({ fromAccountId: pko.id, toAccountId: eur.id, date: '2026-11-05', amountOut: 43_000, amountIn: 10_000 });
    const bal = balanceMap(await db.accounts.toArray(), await allTx());
    expect(bal.get(pko.id)).toBe(-43_000);
    expect(bal.get(eur.id)).toBe(10_000);
  });

  it('import łączy dwie strony tego samego przelewu w jeden transfer', async () => {
    const { pko, rev } = await makeAccounts();
    await doImport(PKO_CSV, pko);
    const before = await allTx();
    const outLeg = before.find((t) => t.amount === -50000)!;
    expect(outLeg.kind).toBe('expense'); // bez drugiej strony jeszcze zwykły wydatek

    const { preview, batch } = await doImport(REVOLUT_CSV, rev);
    expect(batch.transferCount).toBe(1);
    const topup = preview.find((p) => p.row.amount === 50000)!;
    expect(topup.transfer?.level).toBe('strong');

    const txs = await allTx();
    const accounts = await db.accounts.toArray();
    const transfers = txs.filter((t) => t.kind === 'transfer');
    expect(transfers).toHaveLength(2);
    expect(new Set(transfers.map((t) => t.transferId)).size).toBe(1);
    const { lines } = buildLines(txs, accounts, { defaultCurrency: 'PLN', rates: {} });
    // przelew 500 zł nie jest wydatkiem ani przychodem
    expect(lines.some((l) => l.amount === 50000)).toBe(false);
    expect(checkIntegrity({ accounts, transactions: txs, categories: await db.categories.toArray() }).filter((i) => i.level === 'error')).toEqual([]);

    // cofnięcie importu Revolut przywraca stronę PKO jako zwykły wydatek
    await undoImport(batch.id);
    const restored = (await allTx()).find((t) => t.id === outLeg.id)!;
    expect(restored.kind).toBe('expense');
    expect(restored.transferId).toBeUndefined();
  });

  it('niepewne dopasowanie transferu wymaga potwierdzenia (domyślnie niepołączone)', async () => {
    const { pko, rev } = await makeAccounts();
    await createTransaction({ accountId: pko.id, date: '2026-11-12', amount: -50000, currency: 'PLN', description: 'Coś zupełnie innego' });
    const csv = `Data;Kwota;Opis\n2026-11-12;500,00;Wpłata gotówkowa\n`;
    const parsed = parseCsvText(csv);
    const rows = normalizeRows(parsed, detectMapping(parsed.headers));
    const preview = buildPreview({ rows, ...(await loadPreviewContext(rev.id)) });
    expect(preview[0].transfer?.level).toBe('suggested');
    expect(preview[0].linkTransfer).toBe(false);
  });

  it('kosz usuwa i przywraca obie strony transferu', async () => {
    const { pko, rev } = await makeAccounts();
    await createTransfer({ fromAccountId: pko.id, toAccountId: rev.id, date: '2026-11-05', amountOut: 100_000 });
    const leg = (await allTx()).find((t) => t.kind === 'transfer')!;
    await trashTransaction(leg.id);
    expect((await allTx()).every((t) => t.deletedAt)).toBe(true);
    let bal = balanceMap(await db.accounts.toArray(), await allTx());
    expect(bal.get(pko.id)).toBe(1_000_000);
    await restoreTransaction(leg.id);
    bal = balanceMap(await db.accounts.toArray(), await allTx());
    expect(bal.get(pko.id)).toBe(900_000);
  });

  it('rozłączenie transferu zamienia go w zwykłe operacje', async () => {
    const { pko, rev } = await makeAccounts();
    await createTransfer({ fromAccountId: pko.id, toAccountId: rev.id, date: '2026-11-05', amountOut: 100_000 });
    const leg = (await allTx()).find((t) => t.kind === 'transfer')!;
    await unlinkTransfer(leg.transferId!);
    const kinds = (await allTx()).map((t) => t.kind).sort();
    expect(kinds).toEqual(['expense', 'income']);
  });
});

describe('salda i korekty', () => {
  it('korekta salda to operacja techniczna, nie przychód ani wydatek', async () => {
    const { pko } = await makeAccounts();
    await createTransaction({ accountId: pko.id, date: '2026-11-05', amount: -10_000, currency: 'PLN', description: 'x' });
    const accounts = await db.accounts.toArray();
    const current = balanceMap(accounts, await allTx()).get(pko.id)!;
    expect(current).toBe(990_000);
    await reconcileAccount(pko.id, 985_000, current, '2026-11-06');
    const txs = await allTx();
    expect(balanceMap(accounts, txs).get(pko.id)).toBe(985_000);
    const { lines } = buildLines(txs, accounts, { defaultCurrency: 'PLN', rates: {} });
    expect(summarize(lines).expense).toBe(10_000);
    expect(txs.some((t) => t.kind === 'adjustment' && t.amount === -5_000)).toBe(true);
  });

  it('operacje sprzed daty rozpoczęcia ewidencji nie wchodzą do salda', async () => {
    const { pko } = await makeAccounts();
    await createTransaction({ accountId: pko.id, date: '2025-12-31', amount: -10_000, currency: 'PLN', description: 'stare' });
    expect(balanceMap(await db.accounts.toArray(), await allTx()).get(pko.id)).toBe(1_000_000);
  });

  it('suma sald pomija konta wyłączone i zgłasza brak kursu waluty', async () => {
    const pln = await createAccount({ name: 'PLN', type: 'osobisty', currency: 'PLN', openingBalance: 100_00, startDate: '2026-01-01', includeInTotal: true });
    await createAccount({ name: 'Ukryte', type: 'osobisty', currency: 'PLN', openingBalance: 999_00, startDate: '2026-01-01', includeInTotal: false });
    await createAccount({ name: 'EUR', type: 'walutowy', currency: 'EUR', openingBalance: 10_00, startDate: '2026-01-01', includeInTotal: true });
    void pln;
    const accounts = await db.accounts.toArray();
    const bal = balanceMap(accounts, []);
    const noRate = totalBalance(accounts, bal, 'PLN', {});
    expect(noRate.total).toBe(100_00);
    expect(noRate.missingRates).toEqual(['EUR']);
    const withRate = totalBalance(accounts, bal, 'PLN', { EUR: 4.3 });
    expect(withRate.total).toBe(100_00 + 43_00);
  });
});

describe('kategorie, podział, reguły', () => {
  it('podział zakupu na kategorie trafia do raportu i musi sumować się do kwoty', async () => {
    const { pko } = await makeAccounts();
    await expect(
      createTransaction({
        accountId: pko.id,
        date: '2026-11-05',
        amount: -10_000,
        currency: 'PLN',
        description: 'Zakupy',
        splits: [
          { categoryId: 'c-food', amount: 6_000 },
          { categoryId: 'c-home', amount: 3_000 },
        ],
      }),
    ).rejects.toThrow(/Suma/);
    await createTransaction({
      accountId: pko.id,
      date: '2026-11-05',
      amount: -10_000,
      currency: 'PLN',
      description: 'Zakupy',
      splits: [
        { categoryId: 'c-food', amount: 6_000 },
        { categoryId: 'c-home', amount: 4_000 },
      ],
    });
    const { lines } = buildLines(await allTx(), await db.accounts.toArray(), { defaultCurrency: 'PLN', rates: {} });
    const rows = byCategory(lines, await db.categories.toArray());
    expect(rows.find((r) => r.categoryId === 'c-food')?.amount).toBe(6_000);
    expect(rows.find((r) => r.categoryId === 'c-home')?.amount).toBe(4_000);
    expect(summarize(lines).expense).toBe(10_000);
  });

  it('import kategoryzuje według reguł, a ręczna zmiana nie jest nadpisywana', async () => {
    const { pko } = await makeAccounts();
    await doImport(PKO_CSV, pko);
    const biedronka = (await allTx()).find((t) => t.amount === -13547)!;
    expect(biedronka.categoryId).toBe('c-food');
    expect(biedronka.ruleId).toBeTruthy();
    await updateTransaction(biedronka.id, { categoryId: 'c-home' });
    const n = await applyRules('rules');
    expect(n).toBeGreaterThanOrEqual(0);
    const after = (await allTx()).find((t) => t.id === biedronka.id)!;
    expect(after.categoryId).toBe('c-home');
    expect(after.ruleId).toBeUndefined();
  });

  it('podkategorie są zsumowane w kategorii nadrzędnej', async () => {
    const { pko } = await makeAccounts();
    await createTransaction({ accountId: pko.id, date: '2026-11-05', amount: -5_000, currency: 'PLN', description: 'Paliwo', categoryId: 'c-fuel' });
    await createTransaction({ accountId: pko.id, date: '2026-11-06', amount: -2_000, currency: 'PLN', description: 'Bilet', categoryId: 'c-public' });
    const { lines } = buildLines(await allTx(), await db.accounts.toArray(), { defaultCurrency: 'PLN', rates: {} });
    const rows = byCategory(lines, await db.categories.toArray());
    const transport = rows.find((r) => r.categoryId === 'c-transport')!;
    expect(transport.amount).toBe(7_000);
    expect(transport.children).toHaveLength(2);
  });
});

describe('kosz, historia, kopia zapasowa', () => {
  it('usunięta operacja trafia do kosza i znika z sald oraz raportów, ale można ją przywrócić', async () => {
    const { pko } = await makeAccounts();
    const tx = await createTransaction({ accountId: pko.id, date: '2026-11-05', amount: -10_000, currency: 'PLN', description: 'x' });
    await trashTransaction(tx.id);
    const accounts = await db.accounts.toArray();
    expect(balanceMap(accounts, await allTx()).get(pko.id)).toBe(1_000_000);
    expect(summarize(buildLines(await allTx(), accounts, { defaultCurrency: 'PLN', rates: {} }).lines).expense).toBe(0);
    await restoreTransaction(tx.id);
    expect(balanceMap(accounts, await allTx()).get(pko.id)).toBe(990_000);
  });

  it('historia zmian zapisuje kto i co zmienił', async () => {
    const { pko } = await makeAccounts();
    await db.settings.put({ ...(await db.settings.get('main'))!, userName: 'Anna' });
    await createTransaction({ accountId: pko.id, date: '2026-11-05', amount: -10_000, currency: 'PLN', description: 'x' });
    const log = await db.audit.toArray();
    expect(log.some((e) => e.user === 'Anna' && e.entity === 'transaction')).toBe(true);
    expect((await allTx())[0].updatedBy).toBe('Anna');
  });

  it('kopię zapasową można odtworzyć w pustej bazie i dane są identyczne', async () => {
    const { pko, rev } = await makeAccounts();
    await doImport(PKO_CSV, pko);
    await doImport(REVOLUT_CSV, rev);
    const before = await exportBackup();
    const json = JSON.stringify(before);
    await wipeAllData();
    expect(await db.transactions.count()).toBe(0);

    const parsed = parseBackup(json);
    expect(backupIssues(parsed).filter((i) => i.level === 'error')).toEqual([]);
    const res = await restoreBackup(parsed);
    expect(res.transactions).toBe(before.tables.transactions.length);

    const after = await exportBackup();
    const norm = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x) => x));
    const sortById = (arr: unknown[]) => [...arr].sort((a, b) => String((a as { id: string }).id).localeCompare(String((b as { id: string }).id)));
    for (const k of ['accounts', 'transactions', 'categories', 'rules', 'imports'] as const) {
      expect(norm(sortById(after.tables[k]))).toEqual(norm(sortById(before.tables[k])));
    }
  });

  it('odrzuca uszkodzone lub obce pliki kopii', async () => {
    expect(() => parseBackup('nie json')).toThrow();
    expect(() => parseBackup('{"foo":1}')).toThrow(/nie jest plik/i);
    const { pko } = await makeAccounts();
    await createTransaction({ accountId: pko.id, date: '2026-11-05', amount: -10_000, currency: 'PLN', description: 'x' });
    const b = await exportBackup();
    (b.tables.transactions[0] as { accountId: string }).accountId = 'nie-ma-takiego';
    await expect(restoreBackup(parseBackup(JSON.stringify(b)))).rejects.toThrow(/uszkodzona/);
    // po odrzuceniu dane pozostają nietknięte
    expect(await db.transactions.count()).toBe(1);
  });
});
