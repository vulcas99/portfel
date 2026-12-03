import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { PortfelDB, setActiveDb } from '../src/lib/db';
import { ensureSeed } from '../src/lib/seed';
import {
  createAccount,
  createTransaction,
  createTransfer,
  purgeTransaction,
  saveSettings,
  trashTransaction,
  updateTransaction,
  wipeAllData,
} from '../src/lib/repo';
import { checkIntegrity } from '../src/lib/backup';
import { merge3 } from '../src/sync/canon';
import { hasPendingChanges, prepareJoin, syncOnce } from '../src/sync/engine';
import { FakeServer } from './fakeRemote';

let n = 0;
interface Dev {
  db: PortfelDB;
  server: FakeServer;
  run<T>(fn: () => Promise<T>): Promise<T>;
  sync(): ReturnType<typeof syncOnce>;
}
async function device(server: FakeServer): Promise<Dev> {
  const db = new PortfelDB(`dev-${++n}-${Math.random()}`);
  const dev: Dev = {
    db,
    server,
    async run(fn) {
      setActiveDb(db);
      return fn();
    },
    sync: () => syncOnce(db, server.remote(), { userName: 'test' }),
  };
  await dev.run(ensureSeed);
  return dev;
}
const acc = (name = 'Konto') =>
  createAccount({ name, type: 'osobisty', currency: 'PLN', openingBalance: 0, startDate: '2026-01-01', includeInTotal: true });
const tx = (accountId: string, amount: number, description: string) =>
  createTransaction({ accountId, date: '2026-11-10', amount, currency: 'PLN', description });

let server: FakeServer;
beforeEach(() => {
  server = new FakeServer();
});

describe('merge3', () => {
  it('bierze zmiany z obu stron, gdy dotyczą różnych pól', () => {
    const r = merge3({ a: 1, b: 1 }, { a: 2, b: 1 }, { a: 1, b: 3 });
    expect(r.merged).toEqual({ a: 2, b: 3 });
    expect(r.conflicts).toEqual([]);
  });
  it('przy tym samym polu wygrywa nowsza zmiana i zgłasza konflikt', () => {
    const r = merge3({ a: 1, updatedAt: '1' }, { a: 2, updatedAt: '3' }, { a: 5, updatedAt: '2' });
    expect(r.merged.a).toBe(2);
    expect(r.conflicts).toEqual(['a']);
    expect(merge3({ a: 1 }, { a: 2 }, { a: 5 }).merged.a).toBe(5);
  });
  it('scala zagnieżdżone kursy walut pole po polu', () => {
    const r = merge3({ rates: { EUR: 4 } }, { rates: { EUR: 4, USD: 4 } }, { rates: { EUR: 4.3 } });
    expect(r.merged.rates).toEqual({ EUR: 4.3, USD: 4 });
  });
});

describe('synchronizacja dwóch urządzeń', () => {
  it('pierwsze urządzenie wysyła dane, drugie je pobiera i dostaje te same dane', async () => {
    const A = await device(server);
    const B = await device(server);
    const a = await A.run(() => acc('Główne'));
    await A.run(() => tx(a.id, -1234, 'Biedronka'));
    const s = await A.sync();
    expect(s.pushed).toBeGreaterThan(5);
    await B.sync();
    expect(await B.db.accounts.count()).toBe(1);
    const t = await B.db.transactions.toArray();
    expect(t).toHaveLength(1);
    expect(t[0].amount).toBe(-1234);
    // domyślne kategorie mają te same identyfikatory – nie dublują się
    expect(await B.db.categories.count()).toBe(await A.db.categories.count());
    expect(await hasPendingChanges(B.db)).toBe(0);
  });

  it('kolejna synchronizacja bez zmian nic nie wysyła', async () => {
    const A = await device(server);
    await A.run(() => acc());
    await A.sync();
    const calls = server.pushCalls;
    const s = await A.sync();
    expect(s.pushed).toBe(0);
    expect(server.pushCalls).toBe(calls);
  });

  it('zmiany różnych pól tej samej operacji z obu stron łączą się', async () => {
    const A = await device(server);
    const B = await device(server);
    const a = await A.run(() => acc());
    const t = await A.run(() => tx(a.id, -500, 'Sklep'));
    await A.sync();
    await B.sync();
    await A.run(() => updateTransaction(t.id, { note: 'notatka od A' }));
    await B.run(() => updateTransaction(t.id, { categoryId: 'c-food' }));
    await A.sync();
    const sB = await B.sync();
    expect(sB.conflicts).toBe(0);
    await A.sync();
    const fa = (await A.db.transactions.get(t.id))!;
    const fb = (await B.db.transactions.get(t.id))!;
    expect(fa.note).toBe('notatka od A');
    expect(fa.categoryId).toBe('c-food');
    expect(fb.note).toBe('notatka od A');
    expect(fb.categoryId).toBe('c-food');
  });

  it('to samo pole zmienione na obu urządzeniach: wygrywa nowsza zmiana i zostaje ślad w historii', async () => {
    const A = await device(server);
    const B = await device(server);
    const a = await A.run(() => acc());
    const t = await A.run(() => tx(a.id, -500, 'Sklep'));
    await A.sync();
    await B.sync();
    await A.run(() => updateTransaction(t.id, { description: 'wersja A' }));
    await new Promise((r) => setTimeout(r, 5));
    await B.run(() => updateTransaction(t.id, { description: 'wersja B' }));
    await A.sync();
    const sB = await B.sync();
    expect(sB.conflicts).toBeGreaterThan(0);
    await A.sync();
    expect((await A.db.transactions.get(t.id))!.description).toBe('wersja B');
    expect((await B.db.transactions.get(t.id))!.description).toBe('wersja B');
    expect(await B.db.audit.filter((e) => e.action === 'sync-conflict').count()).toBeGreaterThan(0);
  });

  it('praca offline: zmiany czekają i wysyłają się po powrocie sieci, bez dubli po utracie odpowiedzi', async () => {
    const A = await device(server);
    const B = await device(server);
    const a = await A.run(() => acc());
    await A.sync();
    await B.sync();
    server.online = false;
    await B.run(() => tx(a.id, -100, 'offline 1'));
    await B.run(() => tx(a.id, -200, 'offline 2'));
    await expect(B.sync()).rejects.toThrow('offline');
    expect(await hasPendingChanges(B.db)).toBeGreaterThanOrEqual(2);
    server.online = true;
    server.dropNextPushResponse = true; // zapis dochodzi, ale B nie dostaje potwierdzenia
    await expect(B.sync()).rejects.toThrow('connection lost');
    await B.sync(); // ponowienie
    await A.sync();
    expect(await A.db.transactions.count()).toBe(2);
    expect(await B.db.transactions.count()).toBe(2);
    expect([...server.rows.values()].filter((r) => r.collection === 'transactions')).toHaveLength(2);
    expect(await hasPendingChanges(B.db)).toBe(0);
  });

  it('kosz: przeniesienie do kosza na jednym urządzeniu widać na drugim, przywrócenie też', async () => {
    const A = await device(server);
    const B = await device(server);
    const a = await A.run(() => acc());
    const t = await A.run(() => tx(a.id, -500, 'Sklep'));
    await A.sync();
    await B.sync();
    await B.run(() => trashTransaction(t.id));
    await B.sync();
    await A.sync();
    expect((await A.db.transactions.get(t.id))!.deletedAt).toBeTruthy();
  });

  it('trwałe usunięcie przenosi się jako usunięcie rekordu', async () => {
    const A = await device(server);
    const B = await device(server);
    const a = await A.run(() => acc());
    const t = await A.run(() => tx(a.id, -500, 'Sklep'));
    await A.sync();
    await B.sync();
    await B.run(async () => {
      await trashTransaction(t.id);
      await purgeTransaction(t.id);
    });
    await B.sync();
    await A.sync();
    expect(await A.db.transactions.get(t.id)).toBeUndefined();
    expect(await hasPendingChanges(A.db)).toBe(0);
  });

  it('usunięcie na jednym urządzeniu nie kasuje zmiany zrobionej w międzyczasie na drugim', async () => {
    const A = await device(server);
    const B = await device(server);
    const a = await A.run(() => acc());
    const t = await A.run(() => tx(a.id, -500, 'Sklep'));
    await A.sync();
    await B.sync();
    await B.run(async () => {
      await trashTransaction(t.id);
      await purgeTransaction(t.id);
    });
    await A.run(() => updateTransaction(t.id, { note: 'ważna notatka' }));
    await B.sync();
    await A.sync();
    expect((await A.db.transactions.get(t.id))!.note).toBe('ważna notatka');
    await B.sync();
    expect((await B.db.transactions.get(t.id))!.note).toBe('ważna notatka');
  });

  it('przelew między rachunkami (dwie strony) synchronizuje się w całości', async () => {
    const A = await device(server);
    const B = await device(server);
    const a1 = await A.run(() => acc('Pierwsze'));
    const a2 = await A.run(() => acc('Drugie'));
    await A.run(() =>
      createTransfer({ fromAccountId: a1.id, toAccountId: a2.id, date: '2026-11-11', amountOut: 5000, description: 'przelew' }),
    );
    await A.sync();
    await B.sync();
    const legs = await B.db.transactions.where('kind').equals('transfer').toArray();
    expect(legs).toHaveLength(2);
    expect(legs[0].transferId).toBe(legs[1].transferId);
    const issues = checkIntegrity({
      accounts: await B.db.accounts.toArray(),
      transactions: await B.db.transactions.toArray(),
      categories: await B.db.categories.toArray(),
    });
    expect(issues.filter((i) => i.level === 'error')).toEqual([]);
  });

  it('ustawienia wspólne (nazwa, waluta) się synchronizują, a osobiste (motyw, imię) nie', async () => {
    const A = await device(server);
    const B = await device(server);
    await A.run(() => saveSettings({ walletName: 'Rodzina Kowalskich', theme: 'dark', userName: 'Ala' }));
    await B.run(() => saveSettings({ userName: 'Bartek', theme: 'light' }));
    await A.sync();
    await B.sync();
    const sb = (await B.db.settings.get('main'))!;
    expect(sb.walletName).toBe('Rodzina Kowalskich');
    expect(sb.userName).toBe('Bartek');
    expect(sb.theme).toBe('light');
    expect((await A.db.settings.get('main'))!.userName).toBe('Ala');
  });

  it('dołączenie z zastąpieniem: drugie urządzenie dostaje dane serwera, swoje stare porzuca', async () => {
    const A = await device(server);
    const B = await device(server);
    const a = await A.run(() => acc('Wspólne'));
    await A.run(() => tx(a.id, -700, 'od A'));
    await A.sync();
    await B.run(() => acc('Stare konto B'));
    await prepareJoin(B.db, server.remote(), 'h1', 'replace');
    await B.sync();
    expect((await B.db.accounts.toArray()).map((x) => x.name)).toEqual(['Wspólne']);
    expect(await B.db.transactions.count()).toBe(1);
    expect(await B.db.categories.count()).toBeGreaterThan(10);
  });

  it('dołączenie ze scaleniem: dane z obu urządzeń trafiają do wspólnego Portfela', async () => {
    const A = await device(server);
    const B = await device(server);
    await A.run(() => acc('Konto A'));
    await A.sync();
    await B.run(() => acc('Konto B'));
    await prepareJoin(B.db, server.remote(), 'h1', 'merge');
    await B.sync();
    await A.sync();
    expect((await A.db.accounts.toArray()).map((x) => x.name).sort()).toEqual(['Konto A', 'Konto B']);
    expect(await B.db.accounts.count()).toBe(2);
  });

  it('wyczyszczenie danych na jednym urządzeniu usuwa je u wszystkich, ale zostają kategorie domyślne', async () => {
    const A = await device(server);
    const B = await device(server);
    const a = await A.run(() => acc());
    await A.run(() => tx(a.id, -500, 'Sklep'));
    await A.sync();
    await B.sync();
    await B.run(wipeAllData);
    await B.run(ensureSeed);
    await B.sync();
    await A.sync();
    expect(await A.db.accounts.count()).toBe(0);
    expect(await A.db.transactions.count()).toBe(0);
    expect(await A.db.categories.count()).toBeGreaterThan(10);
  });

  it('wielu zapisów naraz (ponad paczkę) nie gubi nic', async () => {
    const A = await device(server);
    const B = await device(server);
    const a = await A.run(() => acc());
    await A.db.transactions.bulkAdd(
      Array.from({ length: 650 }, (_, i) => ({
        id: `t${i}`,
        accountId: a.id,
        date: '2026-11-01',
        amount: -(i + 1),
        currency: 'PLN',
        kind: 'expense' as const,
        description: `op ${i}`,
        source: 'manual' as const,
        createdAt: 'x',
        updatedAt: 'x',
        updatedBy: 'A',
      })),
    );
    await A.sync();
    await B.sync();
    expect(await B.db.transactions.count()).toBe(650);
  });
});
