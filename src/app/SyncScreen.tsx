import { useState, type ReactNode } from 'react';
import { useData } from './data';
import { Icon, ScreenHead, Segmented, Field, useConfirm, useToast } from './ui';
import {
  attachDevice,
  createHousehold,
  disconnectServer,
  joinHousehold,
  leaveHousehold,
  loadConfig,
  saveServerConfig,
  signIn,
  signOut,
  signUp,
  syncNow,
  useSyncStatus,
  type SyncStatus,
} from '../sync/manager';
import { toSyncError } from '../sync/supabaseRemote';

export function syncLine(s: SyncStatus): string {
  if (!s.configured) return 'Zapisano lokalnie na tym urządzeniu';
  if (!s.attached) return 'Zapisano lokalnie · synchronizacja nie jest włączona';
  if (s.state === 'syncing') return 'Synchronizuję…';
  if (s.state === 'offline') return s.pending ? `Brak sieci · ${s.pending} zmian czeka na wysłanie` : 'Brak sieci · dane zapisane lokalnie';
  if (s.state === 'error') return 'Błąd synchronizacji · dane zapisane lokalnie';
  if (s.pending) return `${s.pending} zmian czeka na wysłanie`;
  return s.lastSyncAt ? `Zsynchronizowano ${new Date(s.lastSyncAt).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })}` : 'Synchronizacja włączona';
}

function useAction() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run(fn: () => Promise<void>, ok?: string) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      if (ok) toast(ok);
    } catch (e) {
      setError(toSyncError(e).message);
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, run, setError };
}

function Err({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <div className="banner bad" role="alert">
      <Icon name="alert" size={18} />
      <span>{text}</span>
    </div>
  );
}

function ModePicker({ value, onChange }: { value: 'replace' | 'merge'; onChange: (v: 'replace' | 'merge') => void }) {
  return (
    <>
      <Segmented
        label="Co zrobić z danymi na tym urządzeniu"
        value={value}
        onChange={onChange}
        options={[
          { value: 'replace', label: 'Zastąp danymi z serwera' },
          { value: 'merge', label: 'Połącz z moimi danymi' },
        ]}
      />
      <p className="muted small">
        {value === 'replace'
          ? 'Polecane dla nowego urządzenia: to, co jest tu teraz, zostanie zastąpione wspólnym Portfelem.'
          : 'Dane z tego urządzenia zostaną dodane do wspólnych. Uwaga: te same rachunki założone osobno na obu urządzeniach pojawią się dwa razy.'}
      </p>
    </>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <div className="card form">
      <h2>
        <span className="badge info" style={{ marginRight: 8 }}>
          {n}
        </span>
        {title}
      </h2>
      {children}
    </div>
  );
}

export function SyncScreen() {
  const { settings } = useData();
  const s = useSyncStatus();
  const a = useAction();
  const confirm = useConfirm();
  const toast = useToast();

  const cfg = loadConfig();
  const [url, setUrl] = useState(cfg?.url ?? '');
  const [key, setKey] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState(settings.userName === 'Ja' ? '' : settings.userName);
  const [walletName, setWalletName] = useState(settings.walletName);
  const [code, setCode] = useState('');
  const [mode, setMode] = useState<'replace' | 'merge'>('replace');
  const [confirmedNote, setConfirmedNote] = useState<string | null>(null);

  const signedIn = !!s.email;
  const displayName = name.trim() || 'Ja';

  let body: ReactNode;

  if (!s.configured) {
    body = (
      <Step n={1} title="Połącz z serwerem">
        <p className="muted">
          Synchronizacja wymaga darmowego projektu w Supabase (instrukcja w pliku PDF „Domowy Portfel – konfiguracja serwera”). Wklej tu dwie rzeczy z jego ustawień.
        </p>
        <Field label="Adres projektu (Project URL)" htmlFor="sy-url" hint="Wygląda tak: https://abcdefgh.supabase.co">
          <input id="sy-url" value={url} onChange={(e) => setUrl(e.target.value)} autoCapitalize="off" autoCorrect="off" spellCheck={false} inputMode="url" />
        </Field>
        <Field label="Klucz publiczny (anon public / publishable)" htmlFor="sy-key" hint="NIGDY nie wklejaj klucza „secret” ani „service_role”.">
          <input id="sy-key" value={key} onChange={(e) => setKey(e.target.value)} autoCapitalize="off" autoCorrect="off" spellCheck={false} />
        </Field>
        <Err text={a.error} />
        <div className="row">
          <button className="btn primary" disabled={a.busy || !url || !key} onClick={() => a.run(() => saveServerConfig(url, key))}>
            Zapisz i połącz
          </button>
        </div>
      </Step>
    );
  } else if (!s.ready) {
    body = <div className="card">Łączenie z serwerem…</div>;
  } else if (!signedIn) {
    body = (
      <Step n={2} title="Zaloguj się">
        <p className="muted">Każda z dwóch osób ma własne konto (e-mail i hasło). Pierwszy raz? Użyj „Załóż konto”.</p>
        <Field label="E-mail" htmlFor="sy-mail">
          <input id="sy-mail" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field label="Hasło (min. 6 znaków)" htmlFor="sy-pass">
          <input id="sy-pass" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <Err text={a.error} />
        {confirmedNote ? (
          <div className="banner info">
            <Icon name="info" size={18} />
            <span>{confirmedNote}</span>
          </div>
        ) : null}
        <div className="row wrap">
          <button className="btn primary" disabled={a.busy || !email || !password} onClick={() => a.run(() => signIn(email, password))}>
            Zaloguj
          </button>
          <button
            className="btn"
            disabled={a.busy || !email || password.length < 6}
            onClick={() =>
              a.run(async () => {
                const r = await signUp(email, password);
                if (r === 'needsConfirmation') {
                  setConfirmedNote('Wysłano e-mail z linkiem potwierdzającym. Kliknij go, a potem wróć tu i wybierz „Zaloguj”. (Można to wyłączyć w Supabase: Authentication → Providers → Email → Confirm email.)');
                }
              })
            }
          >
            Załóż konto
          </button>
        </div>
        <button
          className="link small"
          onClick={async () => {
            const ok = await confirm({ title: 'Zmienić serwer?', message: 'Wylogujemy to urządzenie i usuniemy z niego adres serwera. Twoje dane na urządzeniu zostają.', confirmLabel: 'Zmień serwer' });
            if (ok) await disconnectServer();
          }}
        >
          Zmień adres serwera
        </button>
      </Step>
    );
  } else if (!s.household) {
    body = (
      <>
        <div className="banner info">
          <Icon name="check" size={18} />
          <span>Zalogowano jako {s.email}. Teraz utwórz wspólny Portfel albo dołącz do istniejącego.</span>
        </div>
        <Field label="Twoje imię (widoczne w historii zmian)" htmlFor="sy-name">
          <input id="sy-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="np. Ala" />
        </Field>
        <Err text={a.error} />
        <div className="card form">
          <h2>Pierwsza osoba: utwórz Portfel</h2>
          <p className="muted">Dane z tego urządzenia zostaną wysłane na serwer i staną się wspólne. Potem dostaniesz kod zaproszenia dla drugiej osoby.</p>
          <Field label="Nazwa Portfela" htmlFor="sy-wallet">
            <input id="sy-wallet" value={walletName} onChange={(e) => setWalletName(e.target.value)} />
          </Field>
          <div className="row">
            <button className="btn primary" disabled={a.busy || !name.trim()} onClick={() => a.run(() => createHousehold(walletName, displayName), 'Utworzono wspólny Portfel')}>
              Utwórz Portfel i wyślij dane
            </button>
          </div>
        </div>
        <div className="card form">
          <h2>Druga osoba: dołącz kodem</h2>
          <Field label="Kod zaproszenia" htmlFor="sy-code" hint="12 znaków, dostajesz go od pierwszej osoby.">
            <input id="sy-code" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} autoCapitalize="characters" spellCheck={false} />
          </Field>
          <ModePicker value={mode} onChange={setMode} />
          <div className="row">
            <button
              className="btn primary"
              disabled={a.busy || !name.trim() || code.replace(/[^A-Za-z0-9]/g, '').length < 12}
              onClick={() => a.run(() => joinHousehold(code, displayName, mode), 'Dołączono do Portfela')}
            >
              Dołącz do Portfela
            </button>
          </div>
        </div>
        <button className="link small" onClick={() => signOut()}>
          Wyloguj
        </button>
      </>
    );
  } else if (!s.attached) {
    body = (
      <div className="card form">
        <h2>Połącz to urządzenie z Portfelem „{s.household.name}”</h2>
        <p className="muted">To konto ma już wspólny Portfel, ale to urządzenie jeszcze go nie pobrało. Wybierz, co zrobić z danymi, które są tu teraz.</p>
        <ModePicker value={mode} onChange={setMode} />
        <Err text={a.error} />
        <div className="row wrap">
          <button className="btn primary" disabled={a.busy} onClick={() => a.run(() => attachDevice(mode), 'Połączono')}>
            Połącz urządzenie
          </button>
          <button className="btn" onClick={() => signOut()}>
            Wyloguj
          </button>
        </div>
      </div>
    );
  } else {
    const h = s.household;
    body = (
      <>
        <div className="card form">
          <h2>Stan synchronizacji</h2>
          <div className="row between wrap">
            <div>
              <span className={`badge ${s.state === 'error' ? 'bad' : s.state === 'offline' ? 'warn' : 'ok'}`}>
                {s.state === 'syncing' ? 'Synchronizuję…' : s.state === 'offline' ? 'Brak sieci' : s.state === 'error' ? 'Błąd' : 'Działa'}
              </span>
              <div className="muted small" style={{ marginTop: 6 }}>
                {syncLine(s)}
              </div>
            </div>
            <button className="btn small" disabled={s.state === 'syncing'} onClick={() => syncNow()}>
              <Icon name="sync" size={16} /> Synchronizuj teraz
            </button>
          </div>
          {s.error ? <Err text={s.error} /> : null}
          {s.lastStats && s.lastStats.conflicts > 0 ? (
            <div className="banner">
              <Icon name="info" size={18} />
              <span>Ostatnio {s.lastStats.conflicts} razy to samo pole zmieniono na dwóch urządzeniach naraz – wybrano nowszą zmianę. Szczegóły w Historii zmian.</span>
            </div>
          ) : null}
          <p className="muted small">Zmiany wysyłają się same, gdy jest internet. Bez internetu aplikacja działa normalnie, a zmiany poczekają. Na iPhonie synchronizacja dzieje się, gdy aplikacja jest otwarta.</p>
        </div>

        <div className="card form">
          <h2>Wspólny Portfel „{h.name}”</h2>
          <div className="list">
            {h.members.map((m) => (
              <div key={m.user_id} className="item">
                <span className="avatar">
                  <Icon name="check" />
                </span>
                <span className="grow">
                  <div className="t">
                    {m.display_name}
                    {m.user_id === h.me ? ' (Ty)' : ''}
                  </div>
                </span>
              </div>
            ))}
          </div>
          {h.members.length < h.max_members ? (
            <Field label="Kod zaproszenia dla drugiej osoby" hint="Przekaż go prywatnie. Kto go ma i założy konto, może dołączyć do Portfela.">
              <div className="row">
                <input readOnly value={h.invite_code} style={{ fontFamily: 'monospace', letterSpacing: 2 }} onFocus={(e) => e.currentTarget.select()} aria-label="Kod zaproszenia" />
                <button
                  className="btn small"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(h.invite_code);
                      toast('Skopiowano kod');
                    } catch {
                      toast('Zaznacz kod i skopiuj ręcznie');
                    }
                  }}
                >
                  Kopiuj
                </button>
              </div>
            </Field>
          ) : (
            <p className="muted small">Komplet: {h.members.length} z {h.max_members} osób. Nikt więcej nie może dołączyć.</p>
          )}
        </div>

        <div className="banner">
          <Icon name="alert" size={18} />
          <span>
            Dane na serwerze nie są szyfrowane „od końca do końca” – administrator projektu Supabase (czyli Ty) technicznie może je zobaczyć. Używaj mocnych, różnych haseł i po założeniu obu kont wyłącz w Supabase możliwość rejestracji nowych osób.
          </span>
        </div>

        <div className="card form">
          <h2>Konto: {s.email}</h2>
          <div className="row wrap">
            <button className="btn small" onClick={() => signOut()}>
              Wyloguj
            </button>
            <button
              className="btn small danger"
              onClick={async () => {
                const ok = await confirm({
                  title: 'Opuścić wspólny Portfel?',
                  message: 'Twoje konto przestanie należeć do Portfela, a synchronizacja się wyłączy. Dane na tym urządzeniu zostają. Dla drugiej osoby dane zostają na serwerze. Jeśli to Ty jesteś ostatnią osobą, dane z serwera zostaną usunięte.',
                  confirmLabel: 'Opuść Portfel',
                  danger: true,
                });
                if (ok) await a.run(leaveHousehold, 'Opuszczono Portfel');
              }}
            >
              Opuść Portfel
            </button>
            <button
              className="btn small"
              onClick={async () => {
                const ok = await confirm({ title: 'Odłączyć serwer?', message: 'To urządzenie zostanie wylogowane i zapomni adres serwera. Dane lokalne zostają.', confirmLabel: 'Odłącz' });
                if (ok) await disconnectServer();
              }}
            >
              Odłącz serwer
            </button>
          </div>
          <Err text={a.error} />
        </div>
      </>
    );
  }

  return (
    <>
      <ScreenHead title="Synchronizacja" sub={syncLine(s)} />
      <div className="stack">{body}</div>
    </>
  );
}
