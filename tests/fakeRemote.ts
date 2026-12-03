import type { PushItem, PushResult, Remote, RemoteRecord } from '../src/sync/engine';

/** Serwer w pamięci o tych samych zasadach, co supabase/schema.sql (wersje, seq, konflikty). */
export class FakeServer {
  rows = new Map<string, RemoteRecord>();
  seq = 0;
  online = true;
  /** Symuluje utratę odpowiedzi: zapis dochodzi do serwera, ale aplikacja nie dostaje potwierdzenia. */
  dropNextPushResponse = false;
  pushCalls = 0;

  remote(): Remote {
    return {
      pull: async (after, limit) => {
        if (!this.online) throw new Error('offline');
        return [...this.rows.values()]
          .filter((r) => r.seq > after)
          .sort((a, b) => a.seq - b.seq)
          .slice(0, limit)
          .map((r) => structuredClone(r));
      },
      push: async (items: PushItem[]) => {
        if (!this.online) throw new Error('offline');
        this.pushCalls++;
        const out: PushResult[] = [];
        for (const it of items) {
          const key = `${it.collection}/${it.id}`;
          const cur = this.rows.get(key);
          if (!cur) {
            this.rows.set(key, { collection: it.collection, id: it.id, version: 1, data: structuredClone(it.data), deleted: it.deleted, seq: ++this.seq });
            out.push({ collection: it.collection, id: it.id, status: 'ok', version: 1 });
          } else if (cur.version === it.base_version) {
            cur.version++;
            cur.data = structuredClone(it.data);
            cur.deleted = it.deleted;
            cur.seq = ++this.seq;
            out.push({ collection: it.collection, id: it.id, status: 'ok', version: cur.version });
          } else {
            out.push({ collection: it.collection, id: it.id, status: 'conflict', version: cur.version });
          }
        }
        if (this.dropNextPushResponse) {
          this.dropNextPushResponse = false;
          throw new Error('connection lost');
        }
        return out;
      },
    };
  }
}
