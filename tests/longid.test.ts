import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { describe, expect, it } from 'vitest';
import { PortfelDB } from '../src/lib/db';
import { shortenId } from '../src/lib/ids';
import { decisionKey, rowFingerprint } from '../src/lib/importer';

const uuid = '3f2b8a52-1c3e-4d0a-9b6f-0123456789ab';

describe('długie identyfikatory (limit serwera 100 znaków)', () => {
  it('decisionKey jest krótki i stabilny', () => {
    const fp = rowFingerprint(uuid, { date: '2026-05-02', amount: -12345, description: 'Płatność kartą Biedronka Warszawa ul. Długa 12', counterparty: 'Jeronimo Martins Polska S.A.' });
    const k = decisionKey(fp, uuid);
    expect(`${fp}>${uuid}`.length).toBeGreaterThan(100);
    expect(k.length).toBeLessThanOrEqual(100);
    expect(decisionKey(fp, uuid)).toBe(k);
    expect(decisionKey(fp + 'x', uuid)).not.toBe(k);
    expect(shortenId('krótki')).toBe('krótki');
  });

  it('migracja v3 skraca istniejące długie identyfikatory decyzji', async () => {
    const name = 'migr-' + Math.random();
    const old = new Dexie(name);
    old.version(1).stores({ accounts: 'id', transactions: 'id', categories: 'id', rules: 'id', imports: 'id', profiles: 'id', decisions: 'id', audit: 'id', settings: 'id' });
    old.version(2).stores({ syncBase: 'key', syncState: 'id' });
    const longId = `${uuid}|2026-05-02|-12345|${'a'.repeat(80)}>${uuid}`;
    await old.table('decisions').put({ id: longId, decision: 'skip', at: 'x' });
    await old.table('decisions').put({ id: 'krotki', decision: 'import', at: 'x' });
    old.close();
    const fresh = new PortfelDB(name);
    const rows = await fresh.decisions.toArray();
    expect(rows.map((r) => r.id).sort()).toEqual(['krotki', shortenId(longId)].sort());
    expect(rows.every((r) => r.id.length <= 100)).toBe(true);
    fresh.close();
  });
});
