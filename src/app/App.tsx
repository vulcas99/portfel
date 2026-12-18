import { useEffect, useState, type ReactNode } from 'react';
import { DataProvider, useData } from './data';
import { FeedbackProvider, Icon } from './ui';
import { go, useRoute } from './router';
import { SyncScreen } from './SyncScreen';
import { TxForm } from './TxForm';
import { Dashboard } from './Dashboard';
import { Transactions, Trash } from './Transactions';
import { Accounts } from './Accounts';
import { ImportScreen } from './ImportScreen';
import { Reports } from './Reports';
import { CategoriesScreen, RulesScreen } from './Categories';
import { BackupScreen, HistoryScreen, MoreScreen, SettingsScreen } from './SettingsScreens';
import { verifyPin } from '../lib/security';

function applyTheme(theme: 'system' | 'light' | 'dark') {
  const root = document.documentElement;
  if (theme === 'system') {
    const dark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
    root.dataset.theme = dark ? 'dark' : 'light';
  } else root.dataset.theme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  meta?.setAttribute('content', root.dataset.theme === 'dark' ? '#0b1514' : '#0f766e');
}

function ThemeSync() {
  const { settings } = useData();
  useEffect(() => {
    applyTheme(settings.theme);
    if (settings.theme !== 'system') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const h = () => applyTheme('system');
    mq.addEventListener?.('change', h);
    return () => mq.removeEventListener?.('change', h);
  }, [settings.theme]);
  return null;
}

function LockScreen({ onUnlock }: { onUnlock: () => void }) {
  const { settings } = useData();
  const [pin, setPin] = useState('');
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (!settings.pinHash || !settings.pinSalt) return onUnlock();
    setBusy(true);
    const ok = await verifyPin(pin, settings.pinSalt, settings.pinHash);
    setBusy(false);
    if (ok) onUnlock();
    else {
      setError(true);
      setPin('');
    }
  }

  return (
    <div className="lock" role="dialog" aria-label="Odblokuj Portfel">
      <form
        className="box"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <img src="./icons/icon-192.png" width={72} height={72} alt="" style={{ borderRadius: 18, margin: '0 auto' }} />
        <h1>{settings.walletName}</h1>
        <p className="muted">Podaj PIN, aby odblokować.</p>
        <input
          type="password"
          inputMode="numeric"
          autoComplete="off"
          aria-label="PIN"
          value={pin}
          maxLength={8}
          autoFocus
          onChange={(e) => {
            setPin(e.target.value.replace(/\D/g, ''));
            setError(false);
          }}
          style={{ textAlign: 'center', fontSize: '1.6rem', letterSpacing: '0.4em' }}
        />
        {error ? (
          <p className="neg" role="alert">
            Nieprawidłowy PIN
          </p>
        ) : null}
        <button className="btn primary" type="submit" disabled={busy || pin.length < 4}>
          Odblokuj
        </button>
      </form>
    </div>
  );
}

const NAV: { path: string; label: string; icon: string }[] = [
  { path: 'dashboard', label: 'Pulpit', icon: 'home' },
  { path: 'transactions', label: 'Operacje', icon: 'list' },
  { path: 'accounts', label: 'Rachunki', icon: 'bank' },
  { path: 'import', label: 'Import', icon: 'upload' },
  { path: 'reports', label: 'Raporty', icon: 'chart' },
];
const NAV2: { path: string; label: string; icon: string }[] = [
  { path: 'categories', label: 'Kategorie', icon: 'tag' },
  { path: 'rules', label: 'Reguły', icon: 'rules' },
  { path: 'trash', label: 'Kosz', icon: 'trash' },
  { path: 'sync', label: 'Synchronizacja', icon: 'sync' },
  { path: 'backup', label: 'Kopie zapasowe', icon: 'backup' },
  { path: 'history', label: 'Historia zmian', icon: 'history' },
  { path: 'settings', label: 'Ustawienia', icon: 'settings' },
];

function Shell() {
  const { settings } = useData();
  const route = useRoute();
  const [quickAdd, setQuickAdd] = useState(false);
  const [locked, setLocked] = useState(!!settings.pinHash);
  const path = route.path;

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [path]);

  // Po dłuższym ukryciu aplikacji blokujemy ją ponownie (jeśli włączony PIN).
  useEffect(() => {
    if (!settings.pinHash) return;
    let hiddenAt = 0;
    const h = () => {
      if (document.hidden) hiddenAt = Date.now();
      else if (hiddenAt && Date.now() - hiddenAt > 5 * 60 * 1000) setLocked(true);
    };
    document.addEventListener('visibilitychange', h);
    return () => document.removeEventListener('visibilitychange', h);
  }, [settings.pinHash]);

  const isMoreChild = NAV2.some((n) => n.path === path) || path === 'more';
  const key = `${path}?${JSON.stringify(route.query)}`;

  let screen: ReactNode;
  switch (path) {
    case 'transactions':
      screen = <Transactions key={key} query={route.query} />;
      break;
    case 'accounts':
      screen = <Accounts key={key} query={route.query} />;
      break;
    case 'import':
      screen = <ImportScreen />;
      break;
    case 'reports':
      screen = <Reports />;
      break;
    case 'categories':
      screen = <CategoriesScreen />;
      break;
    case 'rules':
      screen = <RulesScreen />;
      break;
    case 'trash':
      screen = <Trash />;
      break;
    case 'backup':
      screen = <BackupScreen />;
      break;
    case 'history':
      screen = <HistoryScreen />;
      break;
    case 'sync':
      screen = <SyncScreen />;
      break;
    case 'settings':
      screen = <SettingsScreen />;
      break;
    case 'more':
      screen = <MoreScreen />;
      break;
    default:
      screen = <Dashboard />;
  }

  if (locked && settings.pinHash) return <LockScreen onUnlock={() => setLocked(false)} />;

  return (
    <div className="app">
      <nav className="sidebar" aria-label="Menu główne">
        <div className="brand">
          <img src="./icons/icon-192.png" alt="" />
          <span>{settings.walletName}</span>
        </div>
        {NAV.map((n) => (
          <a key={n.path} href={`#/${n.path}`} aria-current={path === n.path ? 'page' : undefined}>
            <Icon name={n.icon} size={20} /> {n.label}
          </a>
        ))}
        <div className="sep" />
        {NAV2.map((n) => (
          <a key={n.path} href={`#/${n.path}`} aria-current={path === n.path ? 'page' : undefined}>
            <Icon name={n.icon} size={20} /> {n.label}
          </a>
        ))}
        <div className="grow" />
        <button className="btn primary" onClick={() => setQuickAdd(true)}>
          <Icon name="plus" size={18} /> Dodaj operację
        </button>
        {settings.pinHash ? (
          <button className="btn ghost small" onClick={() => setLocked(true)}>
            <Icon name="lock" size={16} /> Zablokuj
          </button>
        ) : null}
      </nav>

      <main className="main" id="main">
        {screen}
      </main>

      <nav className="bottomnav" aria-label="Menu główne">
        <a href="#/dashboard" aria-current={path === 'dashboard' ? 'page' : undefined}>
          <Icon name="home" />
          Pulpit
        </a>
        <a href="#/transactions" aria-current={path === 'transactions' ? 'page' : undefined}>
          <Icon name="list" />
          Operacje
        </a>
        <button className="fab" onClick={() => setQuickAdd(true)} aria-label="Dodaj operację">
          <Icon name="plus" size={26} />
        </button>
        <a href="#/accounts" aria-current={path === 'accounts' ? 'page' : undefined}>
          <Icon name="bank" />
          Rachunki
        </a>
        <a href="#/more" aria-current={isMoreChild || path === 'reports' || path === 'import' ? 'page' : undefined}>
          <Icon name="menu" />
          Więcej
        </a>
      </nav>

      {quickAdd ? (
        <TxForm
          onClose={() => {
            setQuickAdd(false);
            if (path === 'more') go('dashboard');
          }}
        />
      ) : null}
    </div>
  );
}

export function App() {
  return (
    <DataProvider>
      <FeedbackProvider>
        <ThemeSync />
        <Shell />
      </FeedbackProvider>
    </DataProvider>
  );
}
