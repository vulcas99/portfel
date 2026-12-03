import React from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { App } from './app/App';
import { ensureSeed } from './lib/seed';
import { startSync } from './sync/manager';
import './styles.css';

registerSW({ immediate: true });

async function start() {
  try {
    await ensureSeed();
    // Prosimy przeglądarkę o trwałe przechowywanie, żeby nie usunęła danych finansowych przy braku miejsca.
    void navigator.storage?.persist?.();
  } catch (e) {
    console.error('Nie udało się zainicjować bazy', e);
  }
  void startSync();
  createRoot(document.getElementById('root') as HTMLElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}

void start();
