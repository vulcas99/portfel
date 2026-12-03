import { useState } from 'react';
import { useData } from './data';
import { Icon, useConfirm, useToast } from './ui';
import { CategorySelect } from './TxForm';
import { bulkConvertToTransfer, bulkConvertTransfersToPlain, bulkSetCategory, bulkTrash, convertToTransfer } from '../lib/repo';
import { plural } from './helpers';

/** Pasek akcji zbiorczych dla zaznaczonych operacji. */
export function BulkBar({
  ids,
  visibleCount,
  onSelectAll,
  onClear,
  onDone,
}: {
  ids: string[];
  visibleCount: number;
  onSelectAll: () => void;
  onClear: () => void;
  onDone: () => void;
}) {
  const { categories, activeAccounts, txs } = useData();
  const toast = useToast();
  const confirm = useConfirm();
  const [panel, setPanel] = useState<null | 'category' | 'transfer'>(null);
  const [catId, setCatId] = useState('');
  const [accId, setAccId] = useState('');
  const [busy, setBusy] = useState(false);
  const n = ids.length;
  const selected = txs.filter((t) => ids.includes(t.id));
  const hasTransfers = selected.some((t) => t.kind === 'transfer');
  const plain = selected.filter((t) => t.kind === 'income' || t.kind === 'expense');
  const canPair =
    plain.length === 2 &&
    plain[0].accountId !== plain[1].accountId &&
    Math.sign(plain[0].amount) !== Math.sign(plain[1].amount);

  async function run(fn: () => Promise<string>) {
    setBusy(true);
    try {
      toast(await fn());
      setPanel(null);
      onDone();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const word = `${n} ${plural(n, 'operacja', 'operacje', 'operacji')}`;

  return (
    <div className="bulkbar" role="region" aria-label="Akcje dla zaznaczonych operacji">
      <div className="row between wrap" style={{ gap: 8 }}>
        <b>Zaznaczono: {n}</b>
        <span className="row" style={{ gap: 6 }}>
          <button type="button" className="btn small ghost" onClick={onSelectAll}>
            Wszystkie widoczne ({visibleCount})
          </button>
          <button type="button" className="btn small ghost" onClick={onClear}>
            Odznacz
          </button>
        </span>
      </div>
      <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
        <button type="button" className="btn small" disabled={!n || busy} aria-expanded={panel === 'category'} onClick={() => setPanel(panel === 'category' ? null : 'category')}>
          <Icon name="tag" size={16} /> Kategoria
        </button>
        <button type="button" className="btn small" disabled={!n || busy} aria-expanded={panel === 'transfer'} onClick={() => setPanel(panel === 'transfer' ? null : 'transfer')}>
          <Icon name="swap" size={16} /> Na transfer
        </button>
        {hasTransfers ? (
          <button
            type="button"
            className="btn small"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const r = await bulkConvertTransfersToPlain(ids);
                return `Zamieniono transfery na zwykłe operacje: ${r.done}${r.skipped ? ` (pominięto ${r.skipped})` : ''}`;
              })
            }
          >
            Transfer → wydatek/przychód
          </button>
        ) : null}
        <button
          type="button"
          className="btn small danger"
          disabled={!n || busy}
          onClick={async () => {
            const ok = await confirm({
              title: `Przenieść do kosza: ${word}?`,
              message: 'Operacje trafią do kosza i będzie można je stamtąd przywrócić. Transfer trafia do kosza razem z drugą stroną.',
              confirmLabel: 'Do kosza',
              danger: true,
            });
            if (ok) void run(async () => `Do kosza: ${await bulkTrash(ids)}`);
          }}
        >
          <Icon name="trash" size={16} /> Do kosza
        </button>
      </div>

      {panel === 'category' ? (
        <div className="stack" style={{ marginTop: 10 }}>
          <CategorySelect value={catId} onChange={setCatId} categories={categories} emptyLabel="Bez kategorii" />
          <button
            type="button"
            className="btn primary small"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const done = await bulkSetCategory(ids, catId || undefined);
                return `Zmieniono kategorię: ${done}${done < n ? ` (pominięto ${n - done}: transfery i korekty nie mają kategorii)` : ''}`;
              })
            }
          >
            Ustaw dla {word}
          </button>
        </div>
      ) : null}

      {panel === 'transfer' ? (
        <div className="stack" style={{ marginTop: 10 }}>
          {canPair ? (
            <button
              type="button"
              className="btn primary small"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const [a, b] = plain;
                  const from = a.amount < 0 ? a : b;
                  const to = a.amount < 0 ? b : a;
                  await convertToTransfer(from.id, { linkTxId: to.id });
                  return 'Połączono dwie operacje w jeden transfer';
                })
              }
            >
              Połącz te dwie operacje w jeden transfer
            </button>
          ) : null}
          <div className="muted small">
            Albo utwórz drugą stronę na rachunku: dla wydatków to rachunek docelowy, dla przychodów – źródłowy. Operacje w innej walucie niż wybrany rachunek zostaną pominięte.
          </div>
          <select aria-label="Rachunek drugiej strony" value={accId} onChange={(e) => setAccId(e.target.value)}>
            <option value="">Wybierz rachunek…</option>
            {activeAccounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} ({a.currency})
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn primary small"
            disabled={busy || !accId}
            onClick={() =>
              void run(async () => {
                const target = activeAccounts.find((a) => a.id === accId);
                const ok = plain.filter((t) => target && t.currency === target.currency).map((t) => t.id);
                const r = await bulkConvertToTransfer(ok, accId);
                const skipped = n - r.done;
                return `Zamieniono na transfery: ${r.done}${skipped ? ` (pominięto ${skipped})` : ''}`;
              })
            }
          >
            Zamień {word} na transfery
          </button>
        </div>
      ) : null}
    </div>
  );
}
