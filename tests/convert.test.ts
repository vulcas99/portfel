import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/lib/db';
import { buildPreview, commitImport, detectMapping, loadPreviewContext, normalizeRows, parseCsvText, undoImport } from '../src/lib/importer';
import { ensureSeed } from '../src/lib/seed';
import { bulkConvertToTransfer, bulkConvertTransfersToPlain, bulkSetCategory, bulkTrash, convertToTransfer, convertTransferToTx, createAccount, createTransaction, createTransfer, updateTransfer, wipeAllData } from '../src/lib/repo';

async function setup() {
  await wipeAllData();
  await ensureSeed();
  await db.accounts.clear();
  await db.transactions.clear();
  const a = await createAccount({ name: 'A', type: 'osobisty', currency: 'PLN', openingBalance: 0, startDate: '2026-01-01', includeInTotal: true });
  const b = await createAccount({ name: 'B', type: 'oszczednosciowy', currency: 'PLN', openingBalance: 0, startDate: '2026-01-01', includeInTotal: true });
  const g = await createAccount({ name: 'G', type: 'walutowy', currency: 'GBP', openingBalance: 0, startDate: '2026-01-01', includeInTotal: true });
  return { a, b, g };
}

describe('zamiana na transfer i z powrotem', () => {
  beforeEach(async () => {
    await setup();
  });

  it('wydatek → transfer z utworzeniem drugiej strony', async () => {
    const [a, b] = (await db.accounts.toArray()).sort((x, y) => x.name.localeCompare(y.name));
    const t = await createTransaction({ accountId: a.id, currency: 'PLN', date: '2026-03-01', amount: -5000, description: 'Na cel', categoryId: 'c-food' });
    await convertToTransfer(t.id, { toAccountId: b.id });
    const all = await db.transactions.toArray();
    expect(all).toHaveLength(2);
    const mine = all.find((x) => x.id === t.id)!;
    expect(mine).toMatchObject({ kind: 'transfer', amount: -5000 });
    expect(mine.categoryId).toBeUndefined();
    const other = all.find((x) => x.id !== t.id)!;
    expect(other).toMatchObject({ accountId: b.id, amount: 5000, kind: 'transfer', transferId: mine.transferId });
  });

  it('przychód → transfer: druga strona to wypływ', async () => {
    const [a, b] = (await db.accounts.toArray()).sort((x, y) => x.name.localeCompare(y.name));
    const t = await createTransaction({ accountId: b.id, currency: 'PLN', date: '2026-03-01', amount: 7000, description: 'x' });
    await convertToTransfer(t.id, { toAccountId: a.id });
    const other = (await db.transactions.toArray()).find((x) => x.id !== t.id)!;
    expect(other).toMatchObject({ accountId: a.id, amount: -7000 });
  });

  it('inna waluta wymaga kwoty po drugiej stronie', async () => {
    const accs = (await db.accounts.toArray()).sort((x, y) => x.name.localeCompare(y.name));
    const g = accs.find((x) => x.currency === 'GBP')!;
    const t = await createTransaction({ accountId: accs[0].id, currency: 'PLN', date: '2026-03-01', amount: -10000, description: 'x' });
    await expect(convertToTransfer(t.id, { toAccountId: g.id })).rejects.toThrow(/GBP/);
    await convertToTransfer(t.id, { toAccountId: g.id, otherAmount: 2000 });
    const other = (await db.transactions.toArray()).find((x) => x.id !== t.id)!;
    expect(other).toMatchObject({ amount: 2000, currency: 'GBP' });
  });

  it('łączy wydatek z istniejącym przychodem na drugim rachunku', async () => {
    const [a, b] = (await db.accounts.toArray()).sort((x, y) => x.name.localeCompare(y.name));
    const out = await createTransaction({ accountId: a.id, currency: 'PLN', date: '2026-03-01', amount: -3000, description: 'o', categoryId: 'c-food' });
    const inn = await createTransaction({ accountId: b.id, currency: 'PLN', date: '2026-03-02', amount: 3000, description: 'i' });
    await convertToTransfer(out.id, { linkTxId: inn.id });
    const [x, y] = await Promise.all([db.transactions.get(out.id), db.transactions.get(inn.id)]);
    expect(x!.kind).toBe('transfer');
    expect(y!.kind).toBe('transfer');
    expect(x!.transferId).toBe(y!.transferId);
    expect(await db.transactions.count()).toBe(2);
  });

  it('odrzuca połączenie dwóch wydatków lub tego samego rachunku', async () => {
    const [a, b] = (await db.accounts.toArray()).sort((x, y) => x.name.localeCompare(y.name));
    const t1 = await createTransaction({ accountId: a.id, currency: 'PLN', date: '2026-03-01', amount: -3000, description: 'o' });
    const t2 = await createTransaction({ accountId: b.id, currency: 'PLN', date: '2026-03-01', amount: -3000, description: 'p' });
    const t3 = await createTransaction({ accountId: a.id, currency: 'PLN', date: '2026-03-01', amount: 3000, description: 'q' });
    await expect(convertToTransfer(t1.id, { linkTxId: t2.id })).rejects.toThrow();
    await expect(convertToTransfer(t1.id, { linkTxId: t3.id })).rejects.toThrow();
    await expect(convertToTransfer(t1.id, { toAccountId: a.id })).rejects.toThrow();
  });

  it('transfer → wydatek, druga strona do kosza', async () => {
    const [a, b] = (await db.accounts.toArray()).sort((x, y) => x.name.localeCompare(y.name));
    await createTransfer({ fromAccountId: a.id, toAccountId: b.id, date: '2026-03-01', amountOut: 4000 });
    const out = (await db.transactions.toArray()).find((x) => x.amount < 0)!;
    await convertTransferToTx(out.id, 'trash');
    const all = await db.transactions.toArray();
    const o = all.find((x) => x.id === out.id)!;
    expect(o).toMatchObject({ kind: 'expense', amount: -4000 });
    expect(o.transferId).toBeUndefined();
    expect(o.source).toBe('manual');
    const other = all.find((x) => x.id !== out.id)!;
    expect(other.deletedAt).toBeTruthy();
    expect(other.transferId).toBeUndefined();
  });

  it('transfer → obie strony zwykłymi operacjami', async () => {
    const [a, b] = (await db.accounts.toArray()).sort((x, y) => x.name.localeCompare(y.name));
    await createTransfer({ fromAccountId: a.id, toAccountId: b.id, date: '2026-03-01', amountOut: 4000 });
    const inn = (await db.transactions.toArray()).find((x) => x.amount > 0)!;
    await convertTransferToTx(inn.id, 'convert');
    const kinds = (await db.transactions.toArray()).map((x) => x.kind).sort();
    expect(kinds).toEqual(['expense', 'income']);
  });
});

describe('edycja rachunków transferu', () => {
  beforeEach(async () => {
    await setup();
  });
  const sorted = async () => (await db.accounts.toArray()).sort((x, y) => x.name.localeCompare(y.name));

  it('zmienia rachunek źródłowy i docelowy istniejącego transferu', async () => {
    const [a, b, g] = await sorted();
    await createTransfer({ fromAccountId: a.id, toAccountId: b.id, date: '2026-03-01', amountOut: 4000 });
    const tid = (await db.transactions.toArray())[0].transferId!;
    await updateTransfer(tid, { fromAccountId: b.id, toAccountId: a.id });
    const legs = await db.transactions.toArray();
    expect(legs.find((x) => x.amount < 0)!.accountId).toBe(b.id);
    expect(legs.find((x) => x.amount > 0)!.accountId).toBe(a.id);
    await updateTransfer(tid, { toAccountId: g.id, amountIn: 900 });
    const after = (await db.transactions.toArray()).find((x) => x.amount > 0)!;
    expect(after).toMatchObject({ accountId: g.id, currency: 'GBP', amount: 900 });
    await expect(updateTransfer(tid, { toAccountId: b.id })).rejects.toThrow(/różne/);
  });

  it('uzupełnia brakującą stronę transferu z jedną stroną', async () => {
    const [a, b] = await sorted();
    const t = await createTransaction({ accountId: a.id, currency: 'PLN', date: '2026-03-01', amount: -2500, description: 'Wpłata na cel' });
    await convertToTransfer(t.id, { toAccountId: b.id });
    // usuń drugą stronę, zostaje transfer „samotny”
    const all = await db.transactions.toArray();
    const other = all.find((x) => x.id !== t.id)!;
    await db.transactions.delete(other.id);
    const tid = all[0].transferId!;
    await updateTransfer(tid, { toAccountId: b.id });
    const legs = await db.transactions.toArray();
    expect(legs).toHaveLength(2);
    expect(legs.find((x) => x.amount > 0)).toMatchObject({ accountId: b.id, amount: 2500 });
  });
});

describe('akcje zbiorcze', () => {
  beforeEach(async () => {
    await setup();
  });
  it('zmienia kategorię wielu operacji i pomija transfery', async () => {
    const [a, b] = (await db.accounts.toArray()).sort((x, y) => x.name.localeCompare(y.name));
    const t1 = await createTransaction({ accountId: a.id, currency: 'PLN', date: '2026-03-01', amount: -100, description: 'a' });
    const t2 = await createTransaction({ accountId: a.id, currency: 'PLN', date: '2026-03-01', amount: -200, description: 'b' });
    await createTransfer({ fromAccountId: a.id, toAccountId: b.id, date: '2026-03-01', amountOut: 300 });
    const trf = (await db.transactions.toArray()).find((x) => x.kind === 'transfer')!;
    const n = await bulkSetCategory([t1.id, t2.id, trf.id], 'c-food');
    expect(n).toBe(2);
    expect((await db.transactions.get(t1.id))!.categoryId).toBe('c-food');
    expect((await db.transactions.get(trf.id))!.categoryId).toBeUndefined();
  });
  it('zbiorczo zamienia na transfery i do kosza', async () => {
    const [a, b, g] = (await db.accounts.toArray()).sort((x, y) => x.name.localeCompare(y.name));
    const t1 = await createTransaction({ accountId: a.id, currency: 'PLN', date: '2026-03-01', amount: -100, description: 'a' });
    const t2 = await createTransaction({ accountId: a.id, currency: 'PLN', date: '2026-03-02', amount: -200, description: 'b' });
    const r = await bulkConvertToTransfer([t1.id, t2.id], b.id);
    expect(r).toEqual({ done: 2, skipped: 0 });
    expect(await db.transactions.count()).toBe(4);
    // inna waluta rachunku → pomijane
    const t3 = await createTransaction({ accountId: a.id, currency: 'PLN', date: '2026-03-03', amount: -300, description: 'c' });
    expect((await bulkConvertToTransfer([t3.id], g.id)).skipped).toBe(1);
    expect(await bulkTrash([t3.id])).toBe(1);
    expect((await db.transactions.get(t3.id))!.deletedAt).toBeTruthy();
  });
  it('zbiorczo zamienia transfery na zwykłe operacje', async () => {
    const [a, b] = (await db.accounts.toArray()).sort((x, y) => x.name.localeCompare(y.name));
    await createTransfer({ fromAccountId: a.id, toAccountId: b.id, date: '2026-03-01', amountOut: 300 });
    const ids = (await db.transactions.toArray()).map((x) => x.id);
    const r = await bulkConvertTransfersToPlain([ids[0]]);
    expect(r.done).toBe(1);
    expect((await db.transactions.toArray()).map((x) => x.kind).sort()).toEqual(['expense', 'income']);
  });
});

describe('import: druga strona przelewu na cel', () => {
  beforeEach(async () => {
    await setup();
  });
  it('tworzy drugą stronę na wybranym rachunku i cofa razem z importem', async () => {
    const [a, b] = (await db.accounts.toArray()).sort((x, y) => x.name.localeCompare(y.name));
    const csv = 'Data;Opis;Kwota\n2026-03-01;Wpłata na cel wakacje;-150,00\n2026-03-02;Sklep;-20,00\n';
    const parsed = parseCsvText(csv);
    const rows = normalizeRows(parsed, detectMapping(parsed.headers));
    const preview = buildPreview({ rows, ...(await loadPreviewContext(a.id)) });
    const goal = preview.find((p) => p.lonelyTransfer)!;
    expect(goal).toBeTruthy();
    goal.counterAccountId = b.id;
    const batch = await commitImport({ fileName: 't.csv', accountId: a.id, rows: preview });
    const all = await db.transactions.toArray();
    const legs = all.filter((t) => t.kind === 'transfer');
    expect(legs).toHaveLength(2);
    expect(legs.find((t) => t.accountId === b.id)).toMatchObject({ amount: 15000 });
    expect(legs[0].transferId).toBe(legs[1].transferId);
    await undoImport(batch.id);
    expect(await db.transactions.count()).toBe(0);
  });
});
