import type { PortfelDB } from '../lib/db';
import { uid } from '../lib/ids';
import { ADAPTERS, ADAPTER_BY_NAME, SYNC_TABLES } from './adapters';
import { merge3, plain, sameData, type Data } from './canon';

export interface RemoteRecord {
  collection: string;
  id: string;
  version: number;
  data: Data;
  deleted: boolean;
  seq: number;
}
export interface PushItem {
  collection: string;
  id: string;
  base_version: number;
  data: Data;
  deleted: boolean;
}
export interface PushResult {
  collection: string;
  id: string;
  status: 'ok' | 'conflict';
  version: number;
}
/** Połączenie z serwerem (Supabase w aplikacji, wersja w pamięci w testach). */
export interface Remote {
  pull(afterSeq: number, limit: number): Promise<RemoteRecord[]>;
  push(items: PushItem[]): Promise<PushResult[]>;
}

export interface SyncStats {
  pulled: number;
  pushed: number;
  /** Ile pól zmienionych po obu stronach rozstrzygnięto automatycznie. */
  conflicts: number;
  rounds: number;
  /** true, gdy nie udało się zakończyć w kilku rundach (ktoś edytuje równolegle) – następna synchronizacja dokończy. */
  incomplete: boolean;
}

export interface SyncOptions {
  userName?: string;
  /** Wywoływane tuż przed/po zapisie zmian z serwera do bazy lokalnej (do wyciszenia nasłuchu zmian). */
  onApplying?: (applying: boolean) => void;
}

const PAGE = 1000;
const BATCH = 200;
const MAX_ROUNDS = 5;

const tablesOf = (db: PortfelDB) => SYNC_TABLES.map((n) => db.table(n));

export async function getSyncState(db: PortfelDB) {
  return (await db.syncState.get('main')) ?? { id: 'main' as const, lastSeq: 0 };
}

/** Zapomina, co było zsynchronizowane – używane przy zmianie Portfela. */
export async function resetSyncMetadata(db: PortfelDB, householdId?: string): Promise<void> {
  await db.transaction('rw', [db.syncBase, db.syncState], async () => {
    await db.syncBase.clear();
    await db.syncState.put({ id: 'main', householdId, lastSeq: 0 });
  });
}

/** Czyści dane biznesowe (nie ustawienia) – dołączenie z zastąpieniem danych na tym urządzeniu. */
export async function clearBusinessData(db: PortfelDB): Promise<void> {
  const names = ['accounts', 'transactions', 'categories', 'rules', 'imports', 'profiles', 'decisions', 'audit'];
  await db.transaction('rw', names.map((n) => db.table(n)), async () => {
    for (const n of names) await db.table(n).clear();
  });
}

// ---------------------------------------------------------------------------
// POBIERANIE

async function applyPage(db: PortfelDB, rows: RemoteRecord[], stats: SyncStats, opts: SyncOptions): Promise<void> {
  await db.transaction('rw', tablesOf(db), async () => {
    for (const r of rows) {
      const ad = ADAPTER_BY_NAME[r.collection];
      if (!ad) continue;
      const key = `${r.collection}/${r.id}`;
      const base = await db.syncBase.get(key);
      if (base && base.version >= r.version) continue;
      stats.pulled++;

      const local = await ad.get(db, r.id);
      const baseData = base?.data ?? null;
      const setBase = (data: Data | null) =>
        db.syncBase.put({ key, collection: r.collection, id: r.id, version: r.version, data: data ? plain(data) : null });

      if (r.deleted) {
        const localUnchanged = !!local && !!baseData && sameData(local, baseData);
        if (local && localUnchanged && !ad.neverDelete) await ad.remove(db, r.id);
        // lokalnie zmieniony rekord, którego ktoś inny usunął, zostaje (i wróci na serwer)
        await setBase(null);
        continue;
      }

      if (!local) {
        // Usunięte u mnie, a na serwerze zmienione przez kogoś → wygrywa zmiana. Bez zmiany na serwerze → usunięcie zostaje.
        if (baseData && sameData(r.data, baseData)) {
          await setBase(r.data);
        } else {
          await ad.put(db, r.id, r.data);
          await setBase(r.data);
        }
        continue;
      }

      if (sameData(local, r.data)) {
        await setBase(r.data);
        continue;
      }

      if (!baseData || sameData(local, baseData)) {
        // brak wspólnej historii albo lokalnie bez zmian → serwer wygrywa
        await ad.put(db, r.id, r.data);
        await setBase(r.data);
        continue;
      }

      const { merged, conflicts } = merge3(baseData, local, r.data);
      if (!sameData(merged, local)) await ad.put(db, r.id, merged);
      await setBase(r.data);
      if (conflicts.length) {
        stats.conflicts += conflicts.length;
        await db.audit.put({
          id: uid(),
          at: new Date().toISOString(),
          user: opts.userName ?? 'Synchronizacja',
          action: 'sync-conflict',
          entity: r.collection,
          entityId: r.id,
          summary: `Ta sama pozycja zmieniona na dwóch urządzeniach (pola: ${conflicts.join(', ')}). Wybrano nowszą zmianę.`,
        });
      }
    }
    if (rows.length) {
      const st = await db.syncState.get('main');
      const lastSeq = Math.max(st?.lastSeq ?? 0, ...rows.map((x) => x.seq));
      await db.syncState.put({ ...(st ?? { id: 'main' as const }), id: 'main', lastSeq });
    }
  });
}

async function pullAll(db: PortfelDB, remote: Remote, stats: SyncStats, opts: SyncOptions): Promise<void> {
  let after = (await getSyncState(db)).lastSeq;
  for (;;) {
    const rows = await remote.pull(after, PAGE);
    if (!rows.length) return;
    opts.onApplying?.(true);
    try {
      await applyPage(db, rows, stats, opts);
    } finally {
      opts.onApplying?.(false);
    }
    after = Math.max(after, ...rows.map((r) => r.seq));
    if (rows.length < PAGE) return;
  }
}

// ---------------------------------------------------------------------------
// WYSYŁANIE

interface Dirty {
  item: PushItem;
  snapshot: Data | null;
}

export async function collectDirty(db: PortfelDB): Promise<Dirty[]> {
  const out: Dirty[] = [];
  const bases = new Map((await db.syncBase.toArray()).map((b) => [b.key, b]));
  for (const ad of ADAPTERS) {
    const seen = new Set<string>();
    for (const row of await ad.list(db)) {
      const key = `${ad.collection}/${row.id}`;
      seen.add(key);
      const b = bases.get(key);
      const data = plain(row.data);
      if (b?.data && sameData(data, b.data)) continue;
      out.push({
        item: { collection: ad.collection, id: row.id, base_version: b?.version ?? 0, data, deleted: false },
        snapshot: data,
      });
    }
    if (ad.neverDelete) continue;
    for (const b of bases.values()) {
      if (b.collection !== ad.collection || !b.data || seen.has(b.key)) continue;
      out.push({
        item: { collection: ad.collection, id: b.id, base_version: b.version, data: {}, deleted: true },
        snapshot: null,
      });
    }
  }
  return out;
}

export async function hasPendingChanges(db: PortfelDB): Promise<number> {
  return (await collectDirty(db)).length;
}

async function pushAll(db: PortfelDB, remote: Remote, dirty: Dirty[], stats: SyncStats): Promise<boolean> {
  let conflict = false;
  for (let i = 0; i < dirty.length; i += BATCH) {
    const batch = dirty.slice(i, i + BATCH);
    const results = await remote.push(batch.map((d) => d.item));
    const byKey = new Map(results.map((r) => [`${r.collection}/${r.id}`, r]));
    await db.transaction('rw', db.syncBase, async () => {
      for (const d of batch) {
        const key = `${d.item.collection}/${d.item.id}`;
        const res = byKey.get(key);
        if (!res) {
          conflict = true;
          continue;
        }
        if (res.status === 'ok') {
          stats.pushed++;
          await db.syncBase.put({
            key,
            collection: d.item.collection,
            id: d.item.id,
            version: res.version,
            data: d.snapshot,
          });
        } else {
          conflict = true;
        }
      }
    });
  }
  return conflict;
}

// ---------------------------------------------------------------------------

/** Jedna pełna synchronizacja: pobierz zmiany, scal, wyślij własne. Błąd sieci = wyjątek, dane lokalne bez szwanku. */
export async function syncOnce(db: PortfelDB, remote: Remote, opts: SyncOptions = {}): Promise<SyncStats> {
  const stats: SyncStats = { pulled: 0, pushed: 0, conflicts: 0, rounds: 0, incomplete: false };
  for (let round = 0; round < MAX_ROUNDS; round++) {
    stats.rounds++;
    await pullAll(db, remote, stats, opts);
    const dirty = await collectDirty(db);
    if (!dirty.length) break;
    const conflict = await pushAll(db, remote, dirty, stats);
    if (!conflict) break;
    if (round === MAX_ROUNDS - 1) stats.incomplete = true;
  }
  const st = await getSyncState(db);
  await db.syncState.put({ ...st, lastSyncAt: new Date().toISOString() });
  return stats;
}

/**
 * Dołączenie do istniejącego Portfela.
 * 'replace' – dane z tego urządzenia są zastępowane danymi z serwera (o ile serwer coś ma),
 * 'merge' – dane z tego urządzenia zostają i są dołączone do wspólnych.
 */
export async function prepareJoin(db: PortfelDB, remote: Remote, householdId: string, mode: 'replace' | 'merge'): Promise<void> {
  if (mode === 'replace') {
    const probe = await remote.pull(0, 1);
    if (probe.length) await clearBusinessData(db);
  }
  await resetSyncMetadata(db, householdId);
}
