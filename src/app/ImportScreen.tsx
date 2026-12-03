import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../lib/db';
import { useData } from './data';
import { CategorySelect } from './TxForm';
import { Empty, Field, Icon, Money, ScreenHead, useConfirm, useToast } from './ui';
import { go } from './router';
import { XlsxImport } from './XlsxImport';
import { plural } from './helpers';
import {
  FIELD_LABELS,
  buildPreview,
  commitImport,
  decodeBytes,
  detectMapping,
  loadPreviewContext,
  mappingIsUsable,
  normalizeRows,
  parseCsvText,
  previewCounts,
  signatureOf,
  undoImport,
  type NormRow,
  type ParsedFile,
  type PreviewRow,
} from '../lib/importer';
import { formatDatePL } from '../lib/dates';
import { digitsOnly } from '../lib/text';
import type { ColumnMapping, FieldKey, ImportBatch } from '../types';

type Step = 'pick' | 'map' | 'preview' | 'done';
type Tab = 'all' | 'new' | 'dup' | 'sus' | 'transfer' | 'err';

const MAP_FIELDS: FieldKey[] = ['date', 'bookingDate', 'amount', 'debit', 'credit', 'description', 'counterparty', 'bankId', 'currency', 'fee', 'state'];
const MAX_BYTES = 12 * 1024 * 1024;

export function ImportScreen() {
  const { activeAccounts, accountById, categories, catById } = useData();
  const toast = useToast();
  const confirm = useConfirm();
  const [step, setStep] = useState<Step>('pick');
  const [accountId, setAccountId] = useState(activeAccounts[0]?.id ?? '');
  const [fileName, setFileName] = useState('');
  const [encoding, setEncoding] = useState('');
  const [parsed, setParsed] = useState<ParsedFile | null>(null);
  const [mapping, setMapping] = useState<ColumnMapping>({});
  const [profileName, setProfileName] = useState<string | null>(null);
  const [rows, setRows] = useState<PreviewRow[]>([]);
  const [tab, setTab] = useState<Tab>('all');
  const [limit, setLimit] = useState(100);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const [result, setResult] = useState<ImportBatch | null>(null);
  const [xlsx, setXlsx] = useState<{ fileName: string; parsed: import('../lib/xlsximport').XlsxParsed } | null>(null);

  const history = useLiveQuery(() => db.imports.orderBy('createdAt').reverse().toArray(), []);

  async function handleFile(file: File) {
    setError(null);
    if (file.size > MAX_BYTES) return setError('Plik jest zbyt duży (maksymalnie 12 MB).');
    try {
      setBusy(true);
      const buf = await file.arrayBuffer();
      const { isXlsx, readXlsx } = await import('../lib/xlsxread');
      if (isXlsx(buf) || /\.xlsx$/i.test(file.name)) {
        const { looksLikeExpenseWorkbook, parseExpenseWorkbook } = await import('../lib/xlsximport');
        const sheets = readXlsx(buf);
        if (!looksLikeExpenseWorkbook(sheets)) {
          throw new Error('Ten plik Excela ma nieobsługiwany układ. Obsługiwane są arkusze „Wydatki”, „Dochody” i „Przelewy” z eksportu innej aplikacji finansowej.');
        }
        const px = parseExpenseWorkbook(sheets);
        if (px.entries.length === 0) throw new Error('W pliku nie znaleziono żadnych operacji.');
        setXlsx({ fileName: file.name, parsed: px });
        return;
      }
      if (!accountId) return setError('Najpierw wybierz rachunek, na który importujesz.');
      const isPdf = /\.pdf$/i.test(file.name) || file.type === 'application/pdf' || new TextDecoder('latin1').decode(buf.slice(0, 5)) === '%PDF-';
      if (isPdf) {
        const [{ extractPdfPages }, { parseStatement }] = await Promise.all([import('../lib/pdfextract'), import('../lib/pdfstatement')]);
        const st = parseStatement(await extractPdfPages(buf));
        const p: ParsedFile = {
          delimiter: 'PDF',
          headerRowIndex: 0,
          headers: st.headers,
          rows: st.rows,
          preamble: [],
          pdf: { accountNumbers: st.accountNumbers, balanceCheck: st.balanceCheck, pages: st.pages },
        };
        setParsed(p);
        setFileName(file.name);
        setEncoding('PDF');
        setMapping(detectMapping(p.headers));
        setProfileName(null);
        // jeśli numer rachunku z wyciągu pasuje do któregoś rachunku w aplikacji – wybierz go
        const match = activeAccounts.find((a) => {
          const d = digitsOnly(a.accountNumber);
          return d.length >= 10 && st.accountNumbers.some((n) => n.endsWith(d.slice(-16)) || d.endsWith(n.slice(-16)));
        });
        if (match) setAccountId(match.id);
        setStep('map');
        return;
      }
      const { text, encoding } = decodeBytes(buf);
      const p = parseCsvText(text);
      if (p.rows.length === 0) throw new Error('W pliku nie znaleziono żadnych wierszy z operacjami.');
      const signature = signatureOf(p.headers);
      const profile = await db.profiles.where('signature').equals(signature).first();
      setParsed(p);
      setFileName(file.name);
      setEncoding(encoding);
      setMapping(profile?.mapping ?? detectMapping(p.headers));
      setProfileName(profile?.name ?? null);
      if (profile?.accountId && activeAccounts.some((a) => a.id === profile.accountId) && !accountId) setAccountId(profile.accountId);
      setStep('map');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const mapProblem = mappingIsUsable(mapping);
  const normRows: NormRow[] = useMemo(() => (parsed && !mapProblem ? normalizeRows(parsed, mapping) : []), [parsed, mapping, mapProblem]);

  async function makePreview() {
    if (!parsed || mapProblem) return;
    setBusy(true);
    setError(null);
    try {
      const ctx = await loadPreviewContext(accountId);
      const fresh = normalizeRows(parsed, mapping);
      setRows(buildPreview({ rows: fresh, ...ctx }));
      setTab('all');
      setLimit(100);
      setStep('preview');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function doCommit() {
    setBusy(true);
    setError(null);
    try {
      const acc = accountById.get(accountId);
      const batch = await commitImport({
        fileName,
        accountId,
        rows,
        encoding,
        profile: parsed && !parsed.pdf
          ? { name: `${acc?.name ?? 'Bank'} – ${fileName}`, signature: signatureOf(parsed.headers), mapping }
          : undefined,
      });
      setResult(batch);
      setStep('done');
      toast(`Zaimportowano ${batch.importedCount} ${plural(batch.importedCount, 'operację', 'operacje', 'operacji')}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  function reset() {
    setStep('pick');
    setParsed(null);
    setRows([]);
    setResult(null);
    setError(null);
  }

  async function undo(b: ImportBatch) {
    const ok = await confirm({
      title: 'Cofnąć import?',
      message: (
        <>
          Usuniemy {b.importedCount} operacji dodanych z pliku „{b.fileName}”. Operacje połączone z nimi jako transfery wrócą do stanu sprzed importu. Zmiany wprowadzone ręcznie w tych operacjach zostaną utracone. Pozostałe dane zostają nietknięte.
        </>
      ),
      confirmLabel: 'Cofnij import',
      danger: true,
    });
    if (!ok) return;
    try {
      const r = await undoImport(b.id);
      toast(`Cofnięto import: usunięto ${r.removed}`);
      if (result?.id === b.id) reset();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
    }
  }

  const counts = previewCounts(rows);
  const visible = rows.filter((r) => {
    switch (tab) {
      case 'new':
        return r.status === 'new';
      case 'dup':
        return r.status === 'duplicate';
      case 'sus':
        return r.status === 'suspected';
      case 'transfer':
        return !!r.transfer || !!r.lonelyTransfer;
      case 'err':
        return r.status === 'error' || r.status === 'skipped';
      default:
        return true;
    }
  });
  const patchRow = (index: number, patch: Partial<PreviewRow>) =>
    setRows((rs) => rs.map((r) => (r.index === index ? { ...r, ...patch } : r)));

  const noAccounts = activeAccounts.length === 0;

  if (xlsx) {
    return (
      <>
        <ScreenHead title="Import z Excela" sub="Arkusze Wydatki, Dochody i Przelewy" />
        <XlsxImport fileName={xlsx.fileName} parsed={xlsx.parsed} onCancel={() => setXlsx(null)} />
      </>
    );
  }

  return (
    <>
      <ScreenHead title="Import z banku" sub="Plik CSV, PDF lub XLSX z historią operacji" />
      <div className="steps" aria-label="Etapy importu">
        <span className={step === 'pick' ? 'on' : ''}>1. Plik</span>
        <span className={step === 'map' ? 'on' : ''}>2. Kolumny</span>
        <span className={step === 'preview' ? 'on' : ''}>3. Podgląd</span>
        <span className={step === 'done' ? 'on' : ''}>4. Gotowe</span>
      </div>

      {error ? (
        <div className="banner bad" role="alert" style={{ marginBottom: 14 }}>
          <Icon name="alert" size={18} />
          <span>{error}</span>
        </div>
      ) : null}

      {step === 'pick' && (
        <div className="stack">
          {noAccounts ? (
            <div className="banner info">
              <Icon name="info" size={18} />
              <span>
                Plik Excela (XLSX) możesz wczytać od razu – rachunki zostaną utworzone podczas importu. Dla CSV i PDF najpierw{' '}
                <button className="link" onClick={() => go('accounts', { new: '1' })}>
                  dodaj rachunek
                </button>
                .
              </span>
            </div>
          ) : null}
          {(
            <div className="card form">
              {noAccounts ? null : (
              <Field label="Importuję na rachunek (CSV / PDF)" htmlFor="imp-acc" hint="Wybierz rachunek, z którego pochodzi wyciąg. Dla pliku XLSX nie jest potrzebny.">
                <select id="imp-acc" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                  {activeAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.currency})
                    </option>
                  ))}
                </select>
              </Field>
              )}
              <label
                className={`drop ${over ? 'over' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setOver(true);
                }}
                onDragLeave={() => setOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setOver(false);
                  const f = e.dataTransfer.files?.[0];
                  if (f) void handleFile(f);
                }}
              >
                <input
                  className="sr"
                  type="file"
                  accept=".csv,.txt,.pdf,.xlsx,text/csv,text/plain,application/pdf,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleFile(f);
                    e.target.value = '';
                  }}
                />
                <div style={{ fontSize: '2rem' }} aria-hidden="true">
                  📄
                </div>
                <div style={{ fontWeight: 600 }}>{busy ? 'Wczytuję…' : 'Wybierz plik CSV, PDF lub Excel (XLSX) albo upuść go tutaj'}</div>
                <div className="muted small">CSV: polskie daty, przecinek dziesiętny, Windows-1250. PDF: wyciąg z tabelą operacji (nie skan). XLSX: eksport z arkuszami Wydatki / Dochody / Przelewy</div>
              </label>
              <div className="banner info">
                <Icon name="info" size={18} />
                <span>
                  Plik (CSV, PDF lub XLSX) jest przetwarzany tylko na tym urządzeniu – nie wysyłamy go na żaden serwer. Przed zapisem zobaczysz podgląd i możesz wszystko poprawić lub cofnąć.
                </span>
              </div>
            </div>
          )}
        </div>
      )}

      {step === 'map' && parsed && (
        <div className="stack">
          <div className="card">
            <div className="row between wrap">
              <div>
                <h2>{fileName}</h2>
                <div className="muted small">
                  {parsed.rows.length} wierszy ·{' '}
                  {parsed.pdf ? `PDF, ${parsed.pdf.pages} str.` : `separator „${parsed.delimiter === '\t' ? 'tab' : parsed.delimiter}” · ${encoding}`}
                </div>
              </div>
              {profileName ? <span className="badge info">Rozpoznany zapisany format</span> : <span className="badge">Wykryto automatycznie</span>}
            </div>
          </div>
          {parsed.pdf ? (
            <div className={`banner ${parsed.pdf.balanceCheck && parsed.pdf.balanceCheck.mismatches > 0 ? '' : 'info'}`}>
              <Icon name="info" size={18} />
              <span>
                Odczytano tabelę z PDF – sprawdź dokładnie podgląd przed zapisem.{' '}
                {parsed.pdf.balanceCheck
                  ? parsed.pdf.balanceCheck.mismatches === 0
                    ? `Kontrola salda: wszystkie ${parsed.pdf.balanceCheck.checked + 1} operacji zgadzają się z saldami na wyciągu.`
                    : `Uwaga: ${parsed.pdf.balanceCheck.mismatches} z ${parsed.pdf.balanceCheck.checked} kontroli salda się nie zgadza – część operacji mogła zostać odczytana błędnie.`
                  : 'Ten wyciąg nie ma kolumny z saldem, więc nie da się sprawdzić sum.'}
                {parsed.pdf.accountNumbers.length ? ` Numery rachunków na wyciągu: ${parsed.pdf.accountNumbers.join(', ')}.` : ''}
              </span>
            </div>
          ) : null}
          <div className="card">
            <h2>Które kolumny są które?</h2>
            <p className="muted small" style={{ marginBottom: 12 }}>
              Sprawdź dopasowanie. Zapamiętamy je dla kolejnych plików w tym samym formacie.
            </p>
            <div className="map-grid">
              {MAP_FIELDS.map((f) => (
                <Field key={f} label={FIELD_LABELS[f]} htmlFor={`map-${f}`}>
                  <select
                    id={`map-${f}`}
                    value={mapping[f] ?? ''}
                    onChange={(e) => {
                      const next = { ...mapping };
                      if (e.target.value) next[f] = e.target.value;
                      else delete next[f];
                      setMapping(next);
                    }}
                  >
                    <option value="">— brak —</option>
                    {parsed.headers.map((h) => (
                      <option key={h} value={h}>
                        {h}
                      </option>
                    ))}
                  </select>
                </Field>
              ))}
            </div>
            <div className="field" style={{ marginTop: 14 }}>
              <span className="lbl">Dołącz do opisu także kolumny</span>
              <div className="chips" style={{ flexWrap: 'wrap' }}>
                {parsed.headers
                  .filter((h) => !Object.entries(mapping).some(([k, v]) => k !== 'extra' && v === h))
                  .map((h) => {
                    const on = mapping.extra?.includes(h) ?? false;
                    return (
                      <button
                        key={h}
                        type="button"
                        className="chip"
                        aria-pressed={on}
                        onClick={() => {
                          const cur = mapping.extra ?? [];
                          setMapping({ ...mapping, extra: on ? cur.filter((x) => x !== h) : [...cur, h] });
                        }}
                      >
                        {h}
                      </button>
                    );
                  })}
              </div>
            </div>
            {mapProblem ? (
              <div className="banner bad" style={{ marginTop: 14 }}>
                <Icon name="alert" size={18} />
                <span>{mapProblem}</span>
              </div>
            ) : null}
          </div>

          <div className="card">
            <h2>Tak wczytamy pierwsze wiersze</h2>
            <div className="table-wrap">
              <table className="t sample">
                <thead>
                  <tr>
                    <th>Data</th>
                    <th>Opis</th>
                    <th>Kontrahent</th>
                    <th className="right">Kwota</th>
                    <th>Uwagi</th>
                  </tr>
                </thead>
                <tbody>
                  {normRows.slice(0, 5).map((r) => (
                    <tr key={r.rowNo}>
                      <td>{r.date ? formatDatePL(r.date) : '—'}</td>
                      <td title={r.description}>{r.description || '—'}</td>
                      <td>{r.counterparty ?? '—'}</td>
                      <td className="right num">{r.amount === null ? '—' : <Money value={r.amount} currency="PLN" sign colored />}</td>
                      <td className="neg">{r.errors.join('; ') || r.skippedReason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {normRows.some((r) => r.errors.length) ? (
              <p className="muted small" style={{ marginTop: 8 }}>
                Wiersze z uwagami zobaczysz w podglądzie jako błędne – nie zostaną zaimportowane.
              </p>
            ) : null}
          </div>

          <div className="row">
            <button className="btn" onClick={reset}>
              Wstecz
            </button>
            <button className="btn primary grow" disabled={!!mapProblem || busy} onClick={() => void makePreview()}>
              Dalej: podgląd importu
            </button>
          </div>
        </div>
      )}

      {step === 'preview' && (
        <div className="stack">
          <div className="card">
            <div className="row wrap" style={{ gap: 8 }}>
              <span className="badge ok">Do zapisu: {counts.willImport}</span>
              <span className="badge">Duplikaty: {counts.duplicates}</span>
              {counts.suspected ? <span className="badge warn">Podejrzane: {counts.suspected}</span> : null}
              {counts.transfers ? <span className="badge info">Transfery: {counts.transfers}</span> : null}
              {counts.errors ? <span className="badge bad">Błędy: {counts.errors}</span> : null}
              {counts.skipped ? <span className="badge">Pominięte: {counts.skipped}</span> : null}
            </div>
            <p className="muted small" style={{ marginTop: 8 }}>
              Rachunek: <b>{accountById.get(accountId)?.name}</b> · plik: {fileName}
            </p>
            {counts.beforeStart ? (
              <div className="banner" style={{ marginTop: 10 }}>
                <Icon name="alert" size={18} />
                <span>
                  {counts.beforeStart} operacji jest sprzed daty rozpoczęcia ewidencji tego rachunku ({formatDatePL(accountById.get(accountId)?.startDate ?? '')}) – pojawią się na liście, ale nie wpłyną na saldo. Możesz zmienić datę w ustawieniach rachunku.
                </span>
              </div>
            ) : null}
            {counts.suspected ? (
              <div className="banner" style={{ marginTop: 10 }}>
                <Icon name="info" size={18} />
                <span>
                  Podejrzane duplikaty są domyślnie <b>importowane</b>, żeby nie zgubić prawdziwych operacji. Odznacz te, które już masz w Portfelu.
                </span>
              </div>
            ) : null}
          </div>

          <div className="chips" role="tablist" aria-label="Filtr podglądu">
            {(
              [
                ['all', `Wszystkie (${rows.length})`],
                ['new', 'Nowe'],
                ['dup', `Duplikaty (${counts.duplicates})`],
                ['sus', `Podejrzane (${counts.suspected})`],
                ['transfer', 'Transfery'],
                ['err', `Błędy i pominięte (${counts.errors + counts.skipped})`],
              ] as [Tab, string][]
            ).map(([k, label]) => (
              <button key={k} className="chip" aria-pressed={tab === k} onClick={() => { setTab(k); setLimit(100); }}>
                {label}
              </button>
            ))}
          </div>

          <div className="card" style={{ padding: '4px 12px' }}>
            {visible.length === 0 ? (
              <Empty icon="✅" title="Nic do pokazania w tej zakładce" />
            ) : (
              visible.slice(0, limit).map((r) => {
                const importable = r.status !== 'error' && r.status !== 'skipped';
                const cls = [
                  'imp-row',
                  r.decision === 'skip' ? 'dim' : '',
                  r.status === 'suspected' ? 'sus' : '',
                  r.status === 'error' ? 'err' : '',
                ].join(' ');
                const title = r.row.counterparty || r.row.description || '(brak opisu)';
                return (
                  <div className={cls} key={r.index}>
                    <input
                      type="checkbox"
                      aria-label={`Importuj wiersz ${r.row.rowNo}`}
                      checked={r.decision === 'import' && importable}
                      disabled={!importable}
                      onChange={(e) => patchRow(r.index, { decision: e.target.checked ? 'import' : 'skip' })}
                    />
                    <div className="ttl" style={{ minWidth: 0 }}>
                      <div className="t" style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {title}
                      </div>
                      <div className="muted small" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {r.row.date ? formatDatePL(r.row.date) : 'brak daty'}
                        {r.row.counterparty && r.row.description ? ` · ${r.row.description}` : ''}
                      </div>
                    </div>
                    <div className="amt right">
                      {r.row.amount !== null ? <Money value={r.row.amount} currency={accountById.get(accountId)?.currency} sign colored /> : '—'}
                    </div>
                    <div className="extra">
                      {r.status === 'duplicate' ? <span className="badge">Duplikat</span> : null}
                      {r.status === 'suspected' ? <span className="badge warn">Podejrzany duplikat</span> : null}
                      {r.status === 'error' ? <span className="badge bad">Błąd</span> : null}
                      {r.status === 'skipped' ? <span className="badge">Pominięty</span> : null}
                      {r.match ? <span className="muted small">{r.match.reason}</span> : null}
                      {r.row.errors.length ? <span className="neg small">{r.row.errors.join('; ')}</span> : null}
                      {r.row.skippedReason ? <span className="muted small">{r.row.skippedReason}</span> : null}
                      {importable && !(r.transfer && r.linkTransfer) && !(r.lonelyTransfer && !r.lonelyOff) ? (
                        <select
                          aria-label="Kategoria"
                          value={r.categoryId ?? ''}
                          onChange={(e) => patchRow(r.index, { categoryId: e.target.value || undefined, ruleId: undefined })}
                        >
                          <option value="">Bez kategorii</option>
                          {categories
                            .filter((c) => c.kind === (r.row.amount !== null && r.row.amount > 0 ? 'income' : 'expense'))
                            .map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.parentId ? `${catById.get(c.parentId)?.name ?? ''} › ` : ''}
                                {c.name}
                              </option>
                            ))}
                        </select>
                      ) : null}
                      {r.transfer ? (
                        <label className="check" style={{ minHeight: 32 }}>
                          <input type="checkbox" checked={r.linkTransfer} onChange={(e) => patchRow(r.index, { linkTransfer: e.target.checked })} />
                          <span className="small">
                            <b>Transfer własny</b> – {r.transfer.reason}
                          </span>
                        </label>
                      ) : null}
                      {importable && !r.transfer && !r.lonelyTransfer ? (
                        <button
                          className="link small"
                          onClick={() =>
                            patchRow(r.index, {
                              lonelyTransfer: { accountId: '', reason: 'oznaczone przez Ciebie – zapisane jako przelew własny, nie jako wydatek/przychód' },
                              lonelyOff: false,
                            })
                          }
                        >
                          To przelew na moje konto
                        </button>
                      ) : null}
                      {r.lonelyTransfer ? (
                        <label className="check" style={{ minHeight: 32 }}>
                          <input type="checkbox" checked={!r.lonelyOff} onChange={(e) => patchRow(r.index, { lonelyOff: !e.target.checked })} />
                          <span className="small">
                            <b>Transfer własny</b> – {r.lonelyTransfer.reason}
                          </span>
                        </label>
                      ) : null}
                      {r.lonelyTransfer && !r.lonelyOff ? (
                        <label className="small" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <span>Druga strona na rachunku:</span>
                          <select
                            aria-label="Rachunek drugiej strony przelewu"
                            value={r.counterAccountId ?? ''}
                            onChange={(e) => patchRow(r.index, { counterAccountId: e.target.value || undefined })}
                            style={{ maxWidth: 220 }}
                          >
                            <option value="">nie twórz (później z innego importu)</option>
                            {activeAccounts
                              .filter((a) => a.id !== accountId && a.currency === (r.row.currency || activeAccounts.find((x) => x.id === accountId)?.currency))
                              .map((a) => (
                                <option key={a.id} value={a.id}>
                                  {a.name}
                                </option>
                              ))}
                          </select>
                        </label>
                      ) : null}
                    </div>
                  </div>
                );
              })
            )}
            {visible.length > limit ? (
              <button className="btn" style={{ width: '100%', margin: '10px 0' }} onClick={() => setLimit(limit + 100)}>
                Pokaż więcej ({visible.length - limit})
              </button>
            ) : null}
          </div>

          {counts.suspected ? (
            <div className="row wrap">
              <button
                className="btn small"
                onClick={() => setRows((rs) => rs.map((r) => (r.status === 'suspected' ? { ...r, decision: 'skip' } : r)))}
              >
                Pomiń wszystkie podejrzane
              </button>
              <button
                className="btn small"
                onClick={() => setRows((rs) => rs.map((r) => (r.status === 'suspected' ? { ...r, decision: 'import' } : r)))}
              >
                Importuj wszystkie podejrzane
              </button>
            </div>
          ) : null}

          <div className="card stickybar row" style={{ boxShadow: '0 -6px 24px rgba(0,0,0,0.12)' }}>
            <button className="btn" onClick={() => setStep('map')}>
              Wstecz
            </button>
            <button className="btn primary grow" disabled={busy || counts.willImport === 0} onClick={() => void doCommit()}>
              {busy ? 'Zapisuję…' : `Zaimportuj ${counts.willImport} ${plural(counts.willImport, 'operację', 'operacje', 'operacji')}`}
            </button>
          </div>
        </div>
      )}

      {step === 'done' && result && (
        <div className="stack">
          <div className="card">
            <Empty icon="✅" title="Import zakończony">
              <p>
                Dodano <b>{result.importedCount}</b> {plural(result.importedCount, 'operację', 'operacje', 'operacji')}
                {result.transferCount ? `, w tym ${result.transferCount} jako transfery własne` : ''}. Pominięto {result.duplicateCount} duplikatów
                {result.errorCount ? ` i ${result.errorCount} błędnych wierszy` : ''}.
              </p>
              <div className="row wrap" style={{ justifyContent: 'center', marginTop: 16 }}>
                <button
                  className="btn primary"
                  onClick={() => go('transactions', { account: result.accountId, from: '0001-01-01', to: '9999-12-31' })}
                >
                  Zobacz operacje
                </button>
                <button className="btn" onClick={reset}>
                  Importuj kolejny plik
                </button>
                <button className="btn danger" onClick={() => void undo(result)}>
                  Cofnij ten import
                </button>
              </div>
            </Empty>
          </div>
        </div>
      )}

      {step === 'pick' || step === 'done' ? (
        <div style={{ marginTop: 22 }}>
          <h2 style={{ marginBottom: 10 }}>Historia importów</h2>
          <div className="card" style={{ padding: '4px 12px' }}>
            {!history || history.length === 0 ? (
              <p className="muted" style={{ padding: 12 }}>
                Nie zaimportowano jeszcze żadnego pliku.
              </p>
            ) : (
              <div className="list">
                {history.map((b) => (
                  <div className="item" key={b.id} style={{ cursor: 'default' }}>
                    <span className="avatar" aria-hidden="true">
                      📄
                    </span>
                    <span className="grow" style={{ minWidth: 0 }}>
                      <div className="t">{b.fileName}</div>
                      <div className="s">
                        {accountById.get(b.accountId)?.name ?? 'usunięty rachunek'} · {new Date(b.createdAt).toLocaleString('pl-PL')} · {b.createdBy}
                      </div>
                      <div className="s">
                        dodano {b.importedCount}, duplikaty {b.duplicateCount}
                        {b.errorCount ? `, błędy ${b.errorCount}` : ''}
                        {b.transferCount ? `, transfery ${b.transferCount}` : ''}
                      </div>
                    </span>
                    {b.undoneAt ? (
                      <span className="badge">Cofnięty</span>
                    ) : (
                      <button className="btn small" onClick={() => void undo(b)}>
                        Cofnij
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : null}
    </>
  );
}
