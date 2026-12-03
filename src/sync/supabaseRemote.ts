import type { SupabaseClient } from '@supabase/supabase-js';
import type { PushItem, PushResult, Remote, RemoteRecord } from './engine';

export interface SyncConfig {
  url: string;
  anonKey: string;
}

export interface HouseholdInfo {
  household_id: string;
  name: string;
  invite_code: string;
  max_members: number;
  me: string;
  members: Array<{ user_id: string; display_name: string }>;
}

/** Sprawdza adres i klucz wklejone przez użytkownika. Zwraca komunikat błędu albo null. */
export function validateConfig(url: string, key: string): string | null {
  const u = url.trim();
  const k = key.trim();
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.(co|in)\/?$/i.test(u) && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/i.test(u)) {
    return 'Adres projektu powinien wyglądać tak: https://abcdefgh.supabase.co';
  }
  if (!k) return 'Wklej klucz publiczny (anon / publishable).';
  if (k.startsWith('sb_secret_')) {
    return 'To jest klucz TAJNY (secret). Nie wolno go wklejać do aplikacji. Użyj klucza publicznego: „anon public” albo „publishable”.';
  }
  if (k.startsWith('sb_publishable_')) return null;
  const parts = k.split('.');
  if (parts.length === 3) {
    try {
      const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/'))) as { role?: string };
      if (payload.role === 'service_role') {
        return 'To jest klucz TAJNY (service_role). Nie wolno go wklejać do aplikacji. Użyj klucza „anon public”.';
      }
      if (payload.role && payload.role !== 'anon') return 'Nierozpoznany klucz. Użyj klucza „anon public”.';
      return null;
    } catch {
      return 'Klucz wygląda na uszkodzony. Skopiuj go jeszcze raz w całości.';
    }
  }
  return 'Nierozpoznany klucz. Użyj klucza „anon public” albo „publishable”.';
}

export async function createSupabase(cfg: SyncConfig): Promise<SupabaseClient> {
  const { createClient } = await import('@supabase/supabase-js');
  return createClient(cfg.url.trim().replace(/\/$/, ''), cfg.anonKey.trim(), {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: 'portfel-sb-auth' },
    realtime: { params: { eventsPerSecond: 5 } },
  });
}

export class SyncError extends Error {
  constructor(
    message: string,
    public kind: 'offline' | 'auth' | 'server',
  ) {
    super(message);
  }
}

/** Tłumaczy błędy sieci i Supabase na zrozumiałe komunikaty. */
export function toSyncError(e: unknown): SyncError {
  if (e instanceof SyncError) return e;
  const msg = e instanceof Error ? e.message : typeof e === 'object' && e && 'message' in e ? String((e as { message: unknown }).message) : String(e);
  const code = typeof e === 'object' && e && 'code' in e ? String((e as { code: unknown }).code) : '';
  if (e instanceof TypeError || /failed to fetch|networkerror|load failed|network request failed/i.test(msg)) {
    return new SyncError('Brak połączenia z serwerem', 'offline');
  }
  if (code === 'PGRST301' || code === '28000' || /jwt|not authenticated|Brak logowania|refresh token/i.test(msg)) {
    return new SyncError('Sesja wygasła – zaloguj się ponownie', 'auth');
  }
  if (/Invalid login credentials/i.test(msg)) return new SyncError('Nieprawidłowy e-mail lub hasło', 'auth');
  if (/User already registered/i.test(msg)) return new SyncError('Konto z tym adresem e-mail już istnieje – użyj „Zaloguj”', 'auth');
  if (/Email not confirmed/i.test(msg)) {
    return new SyncError('Adres e-mail nie jest potwierdzony. Potwierdź go w mailu albo wyłącz „Confirm email” w Supabase.', 'auth');
  }
  if (/Password should be at least/i.test(msg)) return new SyncError('Hasło jest za krótkie (minimum 6 znaków)', 'auth');
  if (/rate limit/i.test(msg)) return new SyncError('Za dużo prób – odczekaj chwilę i spróbuj ponownie', 'server');
  if (/relation .* does not exist|Could not find the function|schema cache/i.test(msg)) {
    return new SyncError('Baza na serwerze nie jest przygotowana. Uruchom plik schema.sql w Supabase (SQL Editor).', 'server');
  }
  return new SyncError(msg || 'Błąd serwera', 'server');
}

export class SupabaseRemote implements Remote {
  constructor(
    private client: SupabaseClient,
    private householdId: string,
  ) {}

  async pull(afterSeq: number, limit: number): Promise<RemoteRecord[]> {
    const { data, error } = await this.client
      .from('records')
      .select('collection,id,version,data,deleted,seq')
      .eq('household_id', this.householdId)
      .gt('seq', afterSeq)
      .order('seq', { ascending: true })
      .limit(limit);
    if (error) throw toSyncError(error);
    return (data ?? []) as RemoteRecord[];
  }

  async push(items: PushItem[]): Promise<PushResult[]> {
    const { data, error } = await this.client.rpc('sync_push', { p_household: this.householdId, p_records: items });
    if (error) throw toSyncError(error);
    return (data ?? []) as PushResult[];
  }
}
