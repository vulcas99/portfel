import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../lib/db';
import type { AuditEntry, Transaction } from '../types';
import { getHideOnStart, setHideOnStart } from './privacy';
import { useData } from './data';
import { Empty, Field, Icon, ScreenHead, Sheet, useConfirm, useToast } from './ui';
import { go } from './router';
import { TxForm } from './TxForm';
import {
  backupIssues,
  checkIntegrity,
  downloadText,
  exportBackup,
  parseBackup,
  restoreBackup,
  transactionsToCsv,
  type BackupFile,
  type IntegrityIssue,
} from '../lib/backup';
import { saveSettings, wipeAllData } from '../lib/repo';
import { loadDemoData } from '../lib/seed';
import { hashPin, randomSalt } from '../lib/security';
import { COMMON_CURRENCIES } from './helpers';
import { todayISO } from '../lib/dates';
import { isSyncActive } from '../sync/manager';

/* ----------------------------- Menu „Więcej” ----------------------------- */

const MENU: { path: string; label: string; icon: string; desc: string }[] = [
  { path: 'reports', label: 'Raporty', icon: 'chart', desc: 'Podsumowania, wykresy, eksport do Excela i PDF' },
  { path: 'import', label: 'Import z banku', icon: 'upload', desc: 'Pliki CSV, duplikaty, transfery' },
  { path: 'categories', label: 'Kategorie', icon: 'tag', desc: 'Kategorie i podkategorie' },
  { path: 'rules', label: 'Reguły', icon: 'rules', desc: 'Automatyczne przypisywanie kategorii' },
  { path: 'trash', label: 'Kosz', icon: 'trash', desc: 'Usunięte operacje' },
  { path: 'sync', label: 'Synchronizacja', icon: 'sync', desc: 'Wspólny Portfel na kilku urządzeniach' },
  { path: 'backup', label: 'Kopie zapasowe i eksport', icon: 'backup', desc: 'Zapis i odtwarzanie danych' },
  { path: 'history', label: 'Historia zmian', icon: 'history', desc: 'Kto i co zmienił' },
  { path: 'settings', label: 'Ustawienia', icon: 'settings', desc: 'Waluta, motyw, blokada PIN' },
];

export function MoreScreen() {
  return (
    <>
      <ScreenHead title="Więcej" />
      <div className="card" style={{ padding: '4px 12px' }}>
        <div className="list">
          {MENU.map((m) => (
            <a key={m.path} className="item" href={`#/${m.path}`}>
              <span className="avatar">
                <Icon name={m.icon} />
              </span>
              <span className="grow">
                <div className="t">{m.label}</div>
                <div className="s">{m.desc}</div>
              </span>
              <Icon name="chevron" size={18} />
            </a>
          ))}
        </div>
      </div>
    </>
  );
}

/* ------------------------------ Ustawienia ------------------------------ */

function PinSheet({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [error, setError] = useState<string | null>(null);
  return (
    <Sheet
      title="Ustaw blokadę PIN"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Anuluj
          </button>
          <button
            className="btn primary"
            onClick={async () => {
              if (!/^\d{4,8}$/.test(pin)) return setError('PIN to 4–8 cyfr');
              if (pin !== pin2) return setError('PIN-y nie są takie same');
              const salt = randomSalt();
              await saveSettings({ pinSalt: salt, pinHash: await hashPin(pin, salt) });
              toast('Blokada PIN włączona');
              onClose();
            }}
          >
            Włącz
          </button>
        </>
      }
    >
      <div className="form">
        <div className="banner info">
          <Icon name="info" size={18} />
          <span>PIN zasłania ekran po otwarciu aplikacji. To blokada ekranu, nie szyfrowanie – dane na urządzeniu chroni przede wszystkim blokada telefonu lub komputera.</span>
        </div>
        <Field label="PIN (4–8 cyfr)" htmlFor="pin1" error={error}>
          <input id="pin1" type="password" inputMode="numeric" autoComplete="off" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} maxLength={8} autoFocus />
        </Field>
        <Field label="Powtórz PIN" htmlFor="pin2">
          <input id="pin2" type="password" inputMode="numeric" autoComplete="off" value={pin2} onChange={(e) => setPin2(e.target.value.replace(/\D/g, ''))} maxLength={8} />
        </Field>
      </div>
    </Sheet>
  );
}

export function SettingsScreen() {
  const { settings, accounts } = useData();
  const toast = useToast();
  const confirm = useConfirm();
  const [name, setName] = useState(settings.walletName);
  const [user, setUser] = useState(settings.userName);
  const [pinSheet, setPinSheet] = useState(false);
  const [persisted, setPersisted] = useState<boolean | null>(null);
  const [usage, setUsage] = useState<string>('');
  const [hideStart, setHideStartState] = useState(getHideOnStart());

  useEffect(() => {
    void (async () => {
      try {
        setPersisted((await navigator.storage?.persisted?.()) ?? null);
        const est = await navigator.storage?.estimate?.();
        if (est?.usage != null) setUsage(`${(est.usage / 1024 / 1024).toFixed(1)} MB`);
      } catch {
        /* przeglądarka nie udostępnia informacji o pamięci */
      }
    })();
  }, []);

  const foreign = useMemo(
    () => [...new Set(accounts.map((a) => a.currency))].filter((c) => c !== settings.defaultCurrency),
    [accounts, settings.defaultCurrency],
  );
  const [rates, setRates] = useState<Record<string, string>>(
    Object.fromEntries(Object.entries(settings.rates).map(([k, v]) => [k, String(v).replace('.', ',')])),
  );

  return (
    <>
      <ScreenHead title="Ustawienia" />
      <div className="stack">
        <div className="card form">
          <h2>Ogólne</h2>
          <label className="check" style={{ minHeight: 44 }}>
            <input type="checkbox" checked={hideStart} onChange={(e) => { setHideStartState(e.target.checked); setHideOnStart(e.target.checked); }} />
            <span>
              <b>Zawsze zaczynaj z ukrytymi saldami</b>
              <div className="muted small">Po otwarciu aplikacji kwoty na kontach są ukryte, dopóki nie dotkniesz ikony oka na pulpicie. Ustawienie dotyczy tylko tego urządzenia.</div>
            </span>
          </label>
          <Field label="Nazwa Portfela" htmlFor="s-name">
            <input id="s-name" value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && saveSettings({ walletName: name.trim() })} />
          </Field>
          <Field label="Twoje imię w historii zmian" htmlFor="s-user" hint="Pojawi się przy dodanych i zmienionych operacjach">
            <input id="s-user" value={user} onChange={(e) => setUser(e.target.value)} onBlur={() => user.trim() && saveSettings({ userName: user.trim() })} />
          </Field>
          <div className="grid two">
            <Field label="Waluta domyślna" htmlFor="s-cur" hint="W niej liczymy sumy i raporty">
              <input
                id="s-cur"
                list="s-cur-list"
                value={settings.defaultCurrency}
                maxLength={3}
                onChange={(e) => {
                  const v = e.target.value.toUpperCase();
                  if (/^[A-Z]{0,3}$/.test(v) && v.length === 3) void saveSettings({ defaultCurrency: v });
                }}
                defaultValue={settings.defaultCurrency}
              />
              <datalist id="s-cur-list">
                {COMMON_CURRENCIES.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </Field>
            <Field label="Motyw" htmlFor="s-theme">
              <select id="s-theme" value={settings.theme} onChange={(e) => void saveSettings({ theme: e.target.value as 'system' | 'light' | 'dark' })}>
                <option value="system">Zgodny z systemem</option>
                <option value="light">Jasny</option>
                <option value="dark">Ciemny</option>
              </select>
            </Field>
          </div>
        </div>

        <div className="card form">
          <h2>Kursy walut</h2>
          {foreign.length === 0 ? (
            <p className="muted">Wszystkie rachunki są w walucie domyślnej ({settings.defaultCurrency}) – kursy nie są potrzebne.</p>
          ) : (
            <>
              <p className="muted small">
                Ustalasz kurs ręcznie – dzięki temu sumy są przewidywalne i nie zależą od internetu. Wpisz, ile {settings.defaultCurrency} przypada na 1 jednostkę waluty. Bez kursu salda i operacje w tej walucie nie wchodzą do sum.
              </p>
              {foreign.map((c) => (
                <Field key={c} label={`1 ${c} =`} htmlFor={`rate-${c}`}>
                  <div className="row">
                    <input
                      id={`rate-${c}`}
                      inputMode="decimal"
                      value={rates[c] ?? ''}
                      placeholder="np. 4,30"
                      onChange={(e) => setRates({ ...rates, [c]: e.target.value })}
                      onBlur={() => {
                        const n = Number((rates[c] ?? '').replace(',', '.'));
                        const next = { ...settings.rates };
                        if (n > 0) next[c] = n;
                        else delete next[c];
                        void saveSettings({ rates: next });
                      }}
                    />
                    <span className="muted">{settings.defaultCurrency}</span>
                  </div>
                </Field>
              ))}
            </>
          )}
        </div>

        <div className="card form">
          <h2>Bezpieczeństwo</h2>
          {settings.pinHash ? (
            <div className="row wrap">
              <span className="badge ok">Blokada PIN włączona</span>
              <button
                className="btn small"
                onClick={async () => {
                  const ok = await confirm({ title: 'Wyłączyć blokadę PIN?', confirmLabel: 'Wyłącz' });
                  if (ok) {
                    await saveSettings({ pinHash: undefined, pinSalt: undefined });
                    toast('Wyłączono blokadę PIN');
                  }
                }}
              >
                Wyłącz
              </button>
              <button className="btn small" onClick={() => setPinSheet(true)}>
                Zmień PIN
              </button>
            </div>
          ) : (
            <button className="btn" style={{ alignSelf: 'flex-start' }} onClick={() => setPinSheet(true)}>
              <Icon name="lock" size={18} /> Włącz blokadę PIN
            </button>
          )}
          <div className="muted small">
            Przechowywanie danych na urządzeniu:{' '}
            {persisted === null ? 'brak informacji' : persisted ? 'trwałe (przeglądarka nie usunie ich samodzielnie)' : 'zwykłe – przeglądarka może je usunąć przy braku miejsca'}
            {usage ? ` · zajęte: ${usage}` : ''}
          </div>
          {persisted === false ? (
            <button
              className="btn small"
              style={{ alignSelf: 'flex-start' }}
              onClick={async () => {
                const ok = await navigator.storage?.persist?.();
                setPersisted(!!ok);
                toast(ok ? 'Włączono trwałe przechowywanie' : 'Przeglądarka odmówiła – regularnie rób kopie zapasowe');
              }}
            >
              Poproś o trwałe przechowywanie
            </button>
          ) : null}
        </div>

        <div className="card">
          <h2>Więcej</h2>
          <div className="row wrap">
            <button className="btn small" onClick={() => go('categories')}>
              Kategorie
            </button>
            <button className="btn small" onClick={() => go('rules')}>
              Reguły
            </button>
            <button className="btn small" onClick={() => go('backup')}>
              Kopie zapasowe
            </button>
          </div>
          <p className="muted small" style={{ marginTop: 10 }}>
            Domowy Portfel – wersja 0.12 (Rachunki w dolnym pasku, waluty obce poza widokiem głównym). Dane zawsze zapisują się lokalnie na tym urządzeniu; synchronizację włączysz w Więcej → Synchronizacja.
          </p>
        </div>
      </div>
      {pinSheet ? <PinSheet onClose={() => setPinSheet(false)} /> : null}
    </>
  );
}

/* --------------------------- Kopie zapasowe --------------------------- */

export function BackupScreen() {
  const { settings, accounts, txs, categories } = useData();
  const toast = useToast();
  const confirm = useConfirm();
  const [pending, setPending] = useState<{ file: BackupFile; issues: IntegrityIssue[] } | null>(null);
  const [report, setReport] = useState<IntegrityIssue[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function doExport() {
    const b = await exportBackup();
    downloadText(`domowy-portfel-kopia-${todayISO()}.json`, JSON.stringify(b), 'application/json');
    await saveSettings({ lastBackupAt: new Date().toISOString() });
    toast('Zapisano kopię zapasową – przechowaj plik w bezpiecznym miejscu');
  }

  async function onPick(file: File) {
    setError(null);
    try {
      const parsed = parseBackup(await file.text());
      setPending({ file: parsed, issues: backupIssues(parsed) });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function doRestore() {
    if (!pending) return;
    const ok = await confirm({
      title: 'Zastąpić wszystkie dane kopią?',
      message: (
        <>
          Obecne dane zostaną zastąpione zawartością kopii z {new Date(pending.file.exportedAt).toLocaleString('pl-PL')} ({pending.file.tables.transactions.length} operacji,{' '}
          {pending.file.tables.accounts.length} rachunków). Zrób najpierw kopię obecnych danych, jeśli chcesz móc do nich wrócić.
          {isSyncActive() ? <> <strong>Synchronizacja jest włączona – odtworzone dane trafią do wspólnego Portfela i pojawią się u drugiej osoby.</strong></> : null}
        </>
      ),
      confirmLabel: 'Odtwórz z kopii',
      danger: true,
      typeToConfirm: 'ODTWÓRZ',
    });
    if (!ok) return;
    try {
      const r = await restoreBackup(pending.file);
      toast(`Odtworzono: ${r.accounts} rachunków, ${r.transactions} operacji`);
      setPending(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <>
      <ScreenHead title="Kopie zapasowe i eksport" sub={settings.lastBackupAt ? `Ostatnia kopia: ${new Date(settings.lastBackupAt).toLocaleString('pl-PL')}` : 'Nie zrobiono jeszcze kopii'} />
      <div className="stack">
        <div className="banner info">
          <Icon name="info" size={18} />
          <span>
            Kopia zapasowa to osobny plik, który chroni przed pomyłką lub awarią – także gdy działa synchronizacja (synchronizacja przenosi też błędy i usunięcia). Zalecamy kopię co jakiś czas.
          </span>
        </div>

        <div className="card form">
          <h2>Kopia pełna (JSON)</h2>
          <p className="muted small">Rachunki, operacje, kategorie, reguły, importy i historia zmian – z zachowaniem powiązań transferów i importów.</p>
          <button className="btn primary" style={{ alignSelf: 'flex-start' }} onClick={() => void doExport()}>
            <Icon name="download" size={18} /> Zapisz kopię zapasową
          </button>
        </div>

        <div className="card form">
          <h2>Odtwórz z kopii</h2>
          <input
            type="file"
            accept=".json,application/json"
            aria-label="Plik kopii zapasowej"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void onPick(f);
              e.target.value = '';
            }}
          />
          {error ? (
            <div className="banner bad" role="alert">
              <Icon name="alert" size={18} />
              <span>{error}</span>
            </div>
          ) : null}
          {pending ? (
            <div className="stack">
              <div className="card">
                <b>Plik z {new Date(pending.file.exportedAt).toLocaleString('pl-PL')}</b>
                <div className="muted small">
                  {pending.file.tables.accounts.length} rachunków · {pending.file.tables.transactions.length} operacji · {pending.file.tables.categories.length} kategorii
                </div>
                {pending.issues.length === 0 ? (
                  <div className="badge ok" style={{ marginTop: 8 }}>
                    Kopia jest spójna
                  </div>
                ) : (
                  <ul className="small" style={{ margin: '8px 0 0', paddingLeft: 18 }}>
                    {pending.issues.slice(0, 8).map((i, n) => (
                      <li key={n} className={i.level === 'error' ? 'neg' : 'muted'}>
                        {i.message}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="row">
                <button className="btn" onClick={() => setPending(null)}>
                  Anuluj
                </button>
                <button className="btn danger grow" disabled={pending.issues.some((i) => i.level === 'error')} onClick={() => void doRestore()}>
                  Zastąp dane tą kopią
                </button>
              </div>
            </div>
          ) : null}
        </div>

        <div className="card form">
          <h2>Eksport do arkusza (CSV)</h2>
          <button
            className="btn"
            style={{ alignSelf: 'flex-start' }}
            onClick={() => downloadText(`portfel-operacje-${todayISO()}.csv`, transactionsToCsv(txs, accounts, categories), 'text/csv;charset=utf-8')}
          >
            <Icon name="download" size={18} /> Wszystkie operacje (CSV)
          </button>
        </div>

        <div className="card form">
          <h2>Sprawdź spójność danych</h2>
          <p className="muted small">Szuka osieroconych transferów, błędnych podziałów i operacji bez rachunku.</p>
          <button
            className="btn"
            style={{ alignSelf: 'flex-start' }}
            onClick={async () => {
              const [a, t, c] = await Promise.all([db.accounts.toArray(), db.transactions.toArray(), db.categories.toArray()]);
              setReport(checkIntegrity({ accounts: a, transactions: t, categories: c }));
            }}
          >
            Sprawdź
          </button>
          {report ? (
            report.length === 0 ? (
              <span className="badge ok" style={{ alignSelf: 'flex-start' }}>
                Wszystko w porządku
              </span>
            ) : (
              <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
                {report.slice(0, 20).map((i, n) => (
                  <li key={n} className={i.level === 'error' ? 'neg' : 'muted'}>
                    {i.message}
                  </li>
                ))}
              </ul>
            )
          ) : null}
        </div>

        <div className="card form">
          <h2>Dane przykładowe i czyszczenie</h2>
          <div className="row wrap">
            <button
              className="btn small"
              onClick={async () => {
                await loadDemoData(settings.userName);
                toast('Dodano dane przykładowe');
              }}
            >
              Dodaj dane przykładowe
            </button>
            <button
              className="btn danger small"
              onClick={async () => {
                const ok = await confirm({
                  title: 'Usunąć WSZYSTKIE dane?',
                  message: isSyncActive()
                    ? 'UWAGA: synchronizacja jest włączona, więc dane zostaną usunięte ze wspólnego Portfela – także u drugiej osoby i na serwerze. Zrób najpierw kopię zapasową – tej czynności nie można cofnąć.'
                    : 'Rachunki, operacje, kategorie i reguły zostaną trwale usunięte z tego urządzenia. Zrób najpierw kopię zapasową – tej czynności nie można cofnąć.',
                  confirmLabel: 'Usuń wszystko',
                  danger: true,
                  typeToConfirm: 'USUŃ WSZYSTKO',
                });
                if (!ok) return;
                const keep = settings;
                await wipeAllData();
                await db.settings.put({ ...keep, id: 'main' });
                await db.settings.put({ ...keep, id: 'seeded' as 'main' });
                toast('Usunięto dane');
              }}
            >
              Usuń wszystkie dane
            </button>
          </div>
          <p className="muted small">Po usunięciu kategorie i reguły zaczynają od zera (możesz je odtworzyć z kopii lub dodać ręcznie).</p>
        </div>
      </div>
    </>
  );
}

/* ----------------------------- Historia zmian ----------------------------- */

type HistoryTarget = { kind: 'tx'; tx: Transaction } | { kind: 'trash' } | { kind: 'account'; id: string } | { kind: 'gone' } | null;

/** Znajduje, dokąd prowadzi wpis historii (operacja do edycji, kosz, rachunek). */
async function resolveHistoryTarget(e: AuditEntry): Promise<HistoryTarget> {
  if (!e.entityId) return null;
  const isTx = e.entity === 'transaction' || e.entity === 'transactions';
  if (isTx || e.entity === 'transfer') {
    const legs = isTx
      ? await db.transactions.where('id').equals(e.entityId).toArray()
      : await db.transactions.where('transferId').equals(e.entityId).toArray();
    const alive = legs.filter((t) => !t.deletedAt);
    if (alive.length) return { kind: 'tx', tx: alive.find((t) => t.amount < 0) ?? alive[0] };
    if (legs.length) return { kind: 'trash' };
    return { kind: 'gone' };
  }
  if (e.entity === 'account') {
    const acc = await db.accounts.get(e.entityId);
    return acc ? { kind: 'account', id: acc.id } : { kind: 'gone' };
  }
  return null;
}

const CLICKABLE = new Set(['transaction', 'transactions', 'transfer', 'account']);

export function HistoryScreen() {
  const log = useLiveQuery(() => db.audit.orderBy('at').reverse().limit(300).toArray(), []);
  const toast = useToast();
  const [editTx, setEditTx] = useState<Transaction | null>(null);

  async function open(e: AuditEntry) {
    const t = await resolveHistoryTarget(e);
    if (!t) return;
    if (t.kind === 'tx') setEditTx(t.tx);
    else if (t.kind === 'trash') {
      toast('Ta operacja jest w koszu – możesz ją stamtąd przywrócić');
      go('trash');
    } else if (t.kind === 'account') go('transactions', { account: t.id, from: '0000-01-01' });
    else toast('Tej pozycji już nie ma (została trwale usunięta)');
  }

  return (
    <>
      <ScreenHead title="Historia zmian" sub="Ostatnie 300 zmian: kto i kiedy. Dotknij zmianę, aby otworzyć operację." />
      <div className="card" style={{ padding: '4px 12px' }}>
        {!log || log.length === 0 ? (
          <Empty icon="🕘" title="Brak zapisanych zmian" />
        ) : (
          <div className="list">
            {log.map((e) => {
              const clickable = !!e.entityId && CLICKABLE.has(e.entity) && !['purge', 'undo-import'].includes(e.action);
              const body = (
                <>
                  <span className="grow" style={{ minWidth: 0, textAlign: 'left' }}>
                    <div className="t" style={{ whiteSpace: 'normal' }}>
                      {e.summary}
                    </div>
                    <div className="s">
                      {e.user} · {new Date(e.at).toLocaleString('pl-PL')}
                    </div>
                  </span>
                  <span className="badge">{e.action}</span>
                  {clickable ? <Icon name="chevron" size={18} /> : null}
                </>
              );
              return clickable ? (
                <button key={e.id} type="button" className="item" style={{ width: '100%', background: 'none', border: 0, font: 'inherit', color: 'inherit' }} onClick={() => void open(e)}>
                  {body}
                </button>
              ) : (
                <div key={e.id} className="item" style={{ cursor: 'default' }}>
                  {body}
                </div>
              );
            })}
          </div>
        )}
      </div>
      {editTx ? <TxForm initial={editTx} onClose={() => setEditTx(null)} /> : null}
    </>
  );
}
