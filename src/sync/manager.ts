import { useSyncExternalStore } from 'react';
import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js';
import { db } from '../lib/db';
import { saveSettings } from '../lib/repo';
import { ADAPTERS } from './adapters';
import { getSyncState, hasPendingChanges, prepareJoin, resetSyncMetadata, syncOnce, type SyncStats } from './engine';
import {
  SupabaseRemote,
  SyncError,
  createSupabase,
  toSyncError,
  validateConfig,
  type HouseholdInfo,
  type SyncConfig,
} from './supabaseRemote';

const CONFIG_KEY = 'portfel.sync.config';

export interface SyncStatus {
  configured: boolean;
  ready: boolean; // klient i sesja sprawdzone
  email?: string;
  household?: HouseholdInfo | null;
  /** To urządzenie jest połączone z tym Portfelem (wie, co było zsynchronizowane). */
  attached: boolean;
  state: 'idle' | 'syncing' | 'offline' | 'error';
  error?: string;
  lastSyncAt?: string;
  pending: number;
  lastStats?: SyncStats;
}

let status: SyncStatus = { configured: false, ready: false, attached: false, state: 'idle', pending: 0 };
const listeners = new Set<() => void>();
function set(patch: Partial<SyncStatus>) {
  status = { ...status, ...patch };
  listeners.forEach((l) => l());
}
export function getSyncStatus(): SyncStatus {
  return status;
}
export function useSyncStatus(): SyncStatus {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => status,
  );
}

/** Czy synchronizacja jest włączona (połączono z Portfelem) – do ostrzeżeń przy czyszczeniu danych. */
export function isSyncActive(): boolean {
  return status.configured && status.attached && !!status.household;
}

export function loadConfig(): SyncConfig | null {
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    if (!raw) return null;
    const c = JSON.parse(raw) as SyncConfig;
    return c.url && c.anonKey ? c : null;
  } catch {
    return null;
  }
}
function storeConfig(c: SyncConfig | null) {
  try {
    if (c) localStorage.setItem(CONFIG_KEY, JSON.stringify(c));
    else localStorage.removeItem(CONFIG_KEY);
  } catch {
    /* tryb prywatny */
  }
}

let client: SupabaseClient | null = null;
let channel: RealtimeChannel | null = null;
let started = false;
let running: Promise<void> | null = null;
let again = false;
let applying = false;
let timer: ReturnType<typeof setTimeout> | null = null;

async function ensureClient(): Promise<SupabaseClient> {
  if (client) return client;
  const cfg = loadConfig();
  if (!cfg) throw new SyncError('Najpierw wpisz adres i klucz serwera', 'server');
  client = await createSupabase(cfg);
  client.auth.onAuthStateChange((_event, session) => {
    set({ email: session?.user.email ?? undefined });
  });
  return client;
}

async function rpc<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
  const c = await ensureClient();
  const { data, error } = await c.rpc(fn, args);
  if (error) throw toSyncError(error);
  return data as T;
}

async function refreshHousehold(): Promise<HouseholdInfo | null> {
  const h = await rpc<HouseholdInfo | null>('get_my_household');
  const st = await getSyncState(db);
  set({ household: h, attached: !!h && st.householdId === h.household_id, lastSyncAt: st.lastSyncAt });
  return h;
}

function errorState(e: unknown) {
  const err = toSyncError(e);
  set({ state: err.kind === 'offline' ? 'offline' : 'error', error: err.message });
  return err;
}

// ---------------------------------------------------------------------------
// Uruchomienie i wyzwalacze

export async function startSync(): Promise<void> {
  if (started) return;
  const cfg = loadConfig();
  set({ configured: !!cfg });
  if (!cfg) {
    set({ ready: true });
    return;
  }
  started = true;
  try {
    const c = await ensureClient();
    const { data } = await c.auth.getSession();
    set({ email: data.session?.user.email ?? undefined, ready: true });
    if (data.session) {
      await refreshHousehold();
      if (status.attached) {
        subscribeRealtime();
        void syncNow();
      }
    }
  } catch (e) {
    set({ ready: true });
    errorState(e);
  }
  attachTriggers();
}

let triggersAttached = false;
function attachTriggers() {
  if (triggersAttached) return;
  triggersAttached = true;
  const bump = () => {
    if (!applying) schedule(2000);
  };
  for (const ad of ADAPTERS) {
    const t = db.table(ad.collection);
    t.hook('creating', () => {
      bump();
    });
    t.hook('updating', () => {
      bump();
    });
    t.hook('deleting', () => {
      bump();
    });
  }
  window.addEventListener('online', () => schedule(300));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') schedule(300);
  });
  setInterval(() => {
    if (document.visibilityState === 'visible') schedule(0);
  }, 60_000);
}

function schedule(ms: number) {
  if (!isSyncActive()) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void syncNow(), ms);
}

function subscribeRealtime() {
  const h = status.household;
  if (!client || !h) return;
  if (channel) void client.removeChannel(channel);
  channel = client
    .channel(`records-${h.household_id}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'records', filter: `household_id=eq.${h.household_id}` }, () => schedule(400))
    .subscribe();
}

// ---------------------------------------------------------------------------
// Synchronizacja

export async function syncNow(): Promise<void> {
  if (!isSyncActive()) return;
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    set({ state: 'syncing', error: undefined });
    try {
      const c = await ensureClient();
      const settings = await db.settings.get('main');
      const remote = new SupabaseRemote(c, status.household!.household_id);
      const stats = await syncOnce(db, remote, {
        userName: settings?.userName,
        onApplying: (a) => {
          applying = a;
        },
      });
      const st = await getSyncState(db);
      set({ state: 'idle', lastSyncAt: st.lastSyncAt, lastStats: stats, pending: await hasPendingChanges(db) });
    } catch (e) {
      applying = false;
      errorState(e);
      set({ pending: await hasPendingChanges(db).catch(() => status.pending) });
    } finally {
      running = null;
      if (again) {
        again = false;
        schedule(500);
      }
    }
  })();
  return running;
}

// ---------------------------------------------------------------------------
// Akcje z ekranu „Synchronizacja”

export async function saveServerConfig(url: string, key: string): Promise<void> {
  const problem = validateConfig(url, key);
  if (problem) throw new SyncError(problem, 'server');
  await disconnectClient();
  storeConfig({ url: url.trim(), anonKey: key.trim() });
  started = false;
  set({ configured: true, ready: false, email: undefined, household: undefined, attached: false });
  await startSync();
}

async function disconnectClient() {
  if (channel && client) void client.removeChannel(channel);
  channel = null;
  client = null;
}

export async function signUp(email: string, password: string): Promise<'signedIn' | 'needsConfirmation'> {
  const c = await ensureClient();
  const { data, error } = await c.auth.signUp({ email: email.trim(), password });
  if (error) throw toSyncError(error);
  if (!data.session) return 'needsConfirmation';
  set({ email: data.user?.email ?? email });
  await refreshHousehold();
  return 'signedIn';
}

export async function signIn(email: string, password: string): Promise<void> {
  const c = await ensureClient();
  const { data, error } = await c.auth.signInWithPassword({ email: email.trim(), password });
  if (error) throw toSyncError(error);
  set({ email: data.user.email ?? email, error: undefined });
  const h = await refreshHousehold();
  if (h && status.attached) {
    subscribeRealtime();
    void syncNow();
  }
}

export async function signOut(): Promise<void> {
  if (channel && client) void client.removeChannel(channel);
  channel = null;
  if (client) await client.auth.signOut();
  set({ email: undefined, household: null, attached: false, state: 'idle', error: undefined });
}

/** Zakłada nowy wspólny Portfel i wysyła do niego dane z tego urządzenia. */
export async function createHousehold(name: string, displayName: string): Promise<void> {
  const h = await rpc<HouseholdInfo>('create_household', { p_name: name, p_display_name: displayName });
  await resetSyncMetadata(db, h.household_id);
  await saveSettings({ userName: displayName.trim() || 'Ja', walletName: name.trim() || 'Domowy Portfel' });
  set({ household: h, attached: true });
  subscribeRealtime();
  await syncNow();
}

/** Dołącza do Portfela po kodzie zaproszenia. */
export async function joinHousehold(code: string, displayName: string, mode: 'replace' | 'merge'): Promise<void> {
  const h = await rpc<HouseholdInfo>('join_household', { p_code: code, p_display_name: displayName });
  set({ household: h, attached: false });
  await saveSettings({ userName: displayName.trim() || 'Ja' });
  await attachDevice(mode);
}

/** Łączy to urządzenie z Portfelem, do którego konto już należy (np. logowanie na drugim komputerze). */
export async function attachDevice(mode: 'replace' | 'merge'): Promise<void> {
  const h = status.household;
  if (!h) throw new SyncError('Konto nie należy jeszcze do żadnego Portfela', 'server');
  const c = await ensureClient();
  await prepareJoin(db, new SupabaseRemote(c, h.household_id), h.household_id, mode);
  const me = h.members.find((m) => m.user_id === h.me);
  if (me) await saveSettings({ userName: me.display_name });
  set({ attached: true });
  subscribeRealtime();
  await syncNow();
}

/** Odłącza konto od Portfela. Dane na tym urządzeniu zostają, na serwerze zostają dla drugiej osoby. */
export async function leaveHousehold(): Promise<void> {
  await rpc<void>('leave_household');
  if (channel && client) void client.removeChannel(channel);
  channel = null;
  await resetSyncMetadata(db, undefined);
  set({ household: null, attached: false, state: 'idle', pending: 0 });
}

/** Wylogowuje i usuwa ustawienia serwera z tego urządzenia (dane lokalne zostają). */
export async function disconnectServer(): Promise<void> {
  try {
    if (client) await client.auth.signOut();
  } catch {
    /* ignorujemy */
  }
  await disconnectClient();
  storeConfig(null);
  await resetSyncMetadata(db, undefined);
  started = false;
  if (timer) clearTimeout(timer);
  set({ configured: false, ready: true, email: undefined, household: undefined, attached: false, state: 'idle', error: undefined, pending: 0 });
}
