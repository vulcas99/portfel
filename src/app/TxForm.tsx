import { useEffect, useMemo, useState } from 'react';
import { useData } from './data';
import { findLikelyDuplicate } from '../lib/duplicates';
import { Field, Icon, Money, Segmented, Sheet, useConfirm, useToast } from './ui';
import { COMMON_CURRENCIES, catPath, lsGet, lsSet } from './helpers';
import { parseAmount, toInputValue } from '../lib/money';
import { todayISO, isValidISO, formatDatePL } from '../lib/dates';
import { findRule } from '../lib/rules';
import {
  createTransaction,
  createTransfer,
  restoreTransaction,
  saveRule,
  trashTransaction,
  updateTransaction,
  updateTransfer,
} from '../lib/repo';
import type { Category, Split, Transaction } from '../types';

import { ConvertPanel } from './ConvertPanel';

/** Najczęstsza kategoria z poprzednich operacji o tym samym kontrahencie lub opisie. */
export function suggestFromHistory(
  txs: Transaction[],
  kind: 'expense' | 'income',
  description: string,
  counterparty: string,
): string | undefined {
  const cp = counterparty.trim().toLowerCase();
  const ds = description.trim().toLowerCase();
  if (cp.length < 2 && ds.length < 3) return undefined;
  const sign = kind === 'income' ? 1 : -1;
  const counts = new Map<string, number>();
  for (const t of txs) {
    if (!t.categoryId || t.deletedAt || (t.kind !== 'income' && t.kind !== 'expense') || Math.sign(t.amount) !== sign) continue;
    const tcp = (t.counterparty ?? '').toLowerCase();
    const tds = t.description.toLowerCase();
    const hit = (cp.length >= 2 && tcp === cp) || (ds.length >= 3 && (tds === ds || tds.includes(ds) || (tds.length >= 3 && ds.includes(tds))));
    if (hit) counts.set(t.categoryId, (counts.get(t.categoryId) ?? 0) + 1);
  }
  let best: string | undefined;
  let n = 0;
  for (const [id, c] of counts) if (c > n) (best = id), (n = c);
  return best;
}

export type FormKind = 'expense' | 'income' | 'transfer';

export interface TxFormProps {
  initial?: Transaction;
  defaultKind?: FormKind;
  defaultAccountId?: string;
  /** Domyślny rachunek docelowy (dla transferu), np. skarbonka. */
  defaultToAccountId?: string;
  onClose: () => void;
}

export function CategorySelect({
  id,
  value,
  onChange,
  kind,
  categories,
  allowEmpty = true,
  emptyLabel = 'Bez kategorii',
}: {
  id?: string;
  value: string;
  onChange: (v: string) => void;
  kind?: 'expense' | 'income';
  categories: Category[];
  allowEmpty?: boolean;
  emptyLabel?: string;
}) {
  const list = categories.filter((c) => !kind || c.kind === kind);
  const tops = list.filter((c) => !c.parentId || !list.some((p) => p.id === c.parentId));
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
      {allowEmpty ? <option value="">{emptyLabel}</option> : null}
      {tops.map((t) => (
        <optgroup key={t.id} label={`${t.icon} ${t.name}`}>
          <option value={t.id}>{t.name}</option>
          {list
            .filter((c) => c.parentId === t.id)
            .map((c) => (
              <option key={c.id} value={c.id}>
                {t.name} › {c.name}
              </option>
            ))}
        </optgroup>
      ))}
    </select>
  );
}

export function TxForm({ initial, defaultKind = 'expense', defaultAccountId, defaultToAccountId, onClose }: TxFormProps) {
  const { activeAccounts, accounts, categories, rules, txs, accountById, catById, allTxs } = useData();
  const toast = useToast();
  const confirm = useConfirm();
  const editing = !!initial;
  const isTransferEdit = initial?.kind === 'transfer';
  const isAdjustment = initial?.kind === 'adjustment';

  const initKind: FormKind = initial
    ? initial.kind === 'transfer'
      ? 'transfer'
      : initial.amount > 0
        ? 'income'
        : 'expense'
    : defaultKind;
  const [kind, setKind] = useState<FormKind>(initKind);

  const lastAccount = lsGet<string>('lastAccountId', '');
  const pickableAccounts = editing ? accounts : activeAccounts;
  const firstAccount =
    defaultAccountId ??
    (pickableAccounts.some((a) => a.id === lastAccount) ? lastAccount : (pickableAccounts[0]?.id ?? ''));

  const [accountId, setAccountId] = useState(initial?.accountId ?? firstAccount);
  const [amountStr, setAmountStr] = useState(initial ? toInputValue(Math.abs(initial.amount)) : '');
  const [date, setDate] = useState(initial?.date ?? todayISO());
  const [categoryId, setCategoryId] = useState(initial?.categoryId ?? '');
  const [catTouched, setCatTouched] = useState(!!initial?.categoryId);
  const [catSource, setCatSource] = useState<'rule' | 'history' | null>(null);
  const [again, setAgain] = useState(0);
  const [counterparty, setCounterparty] = useState(initial?.counterparty ?? '');
  const [description, setDescription] = useState(initial && !isTransferEdit ? initial.description : '');
  const [note, setNote] = useState(initial?.note ?? '');
  const [splitOn, setSplitOn] = useState(!!initial?.splits?.length);
  const [splits, setSplits] = useState<{ categoryId: string; amount: string }[]>(
    initial?.splits?.map((s) => ({ categoryId: s.categoryId, amount: toInputValue(s.amount) })) ?? [
      { categoryId: '', amount: '' },
      { categoryId: '', amount: '' },
    ],
  );

  // transfer
  const legs = useMemo(
    () => (initial?.transferId ? allTxs.filter((t) => t.transferId === initial.transferId) : []),
    [initial, allTxs],
  );
  const outLeg = legs.find((l) => l.amount < 0);
  const inLeg = legs.find((l) => l.amount > 0);
  const lonelyEdit = isTransferEdit && legs.length === 1;
  const [fromId, setFromId] = useState(isTransferEdit ? (outLeg?.accountId ?? '') : firstAccount);
  const [toId, setToId] = useState(
    isTransferEdit ? (inLeg?.accountId ?? '') : (defaultToAccountId ?? pickableAccounts.find((a) => a.id !== firstAccount)?.id ?? ''),
  );
  const [amountInStr, setAmountInStr] = useState(inLeg ? toInputValue(inLeg.amount) : '');
  const [feeStr, setFeeStr] = useState('');
  const [tDesc, setTDesc] = useState(isTransferEdit ? (initial?.description ?? '') : '');

  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const account = accountById.get(accountId);
  const fromAcc = accountById.get(fromId);
  const toAcc = accountById.get(toId);
  const crossCurrency = !!fromAcc && !!toAcc && fromAcc.currency !== toAcc.currency;
  const catKind: 'expense' | 'income' = kind === 'income' ? 'income' : 'expense';

  // Podpowiedź kategorii z reguł (dopóki użytkownik sam jej nie wybrał).
  useEffect(() => {
    if (catTouched || kind === 'transfer' || splitOn) return;
    const rule = findRule(rules, {
      description,
      counterparty,
      amount: kind === 'expense' ? -1 : 1,
    });
    if (rule) {
      setCategoryId(rule.categoryId);
      setCatSource('rule');
      return;
    }
    const hist = suggestFromHistory(txs, kind === 'income' ? 'income' : 'expense', description, counterparty);
    setCategoryId(hist && catById.has(hist) ? hist : '');
    setCatSource(hist ? 'history' : null);
  }, [description, counterparty, kind, rules, catTouched, splitOn, txs, catById]);

  const recentCats = useMemo(() => {
    const sign = kind === 'income' ? 1 : -1;
    const seen: string[] = [];
    for (const t of [...txs].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))) {
      if ((t.kind !== 'income' && t.kind !== 'expense') || Math.sign(t.amount) !== sign || !t.categoryId) continue;
      if (!seen.includes(t.categoryId) && catById.has(t.categoryId)) seen.push(t.categoryId);
      if (seen.length >= 4) break;
    }
    return seen;
  }, [txs, kind, catById]);

  const counterpartySuggestions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const t of txs.slice(-800)) if (t.counterparty) counts.set(t.counterparty, (counts.get(t.counterparty) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([n]) => n);
  }, [txs]);

  const amount = parseAmount(amountStr);
  const splitParsed = splits.map((s) => ({ categoryId: s.categoryId, amount: parseAmount(s.amount) }));
  const splitSum = splitParsed.reduce((s, x) => s + (x.amount ?? 0), 0);
  const splitRemainder = amount !== null ? Math.abs(amount) - splitSum : 0;

  async function save(addNext = false) {
    setError(null);
    const finish = () => {
      if (!addNext) return onClose();
      setAmountStr('');
      setAmountInStr('');
      setFeeStr('');
      setDescription('');
      setCounterparty('');
      setNote('');
      setTDesc('');
      setCategoryId('');
      setCatTouched(false);
      setSplitOn(false);
      setAgain((n) => n + 1);
      setTimeout(() => document.getElementById('amount')?.focus(), 0);
    };
    try {
      setBusy(true);
      if (!isValidISO(date)) throw new Error('Podaj poprawną datę');

      if (kind === 'transfer') {
        const out = parseAmount(amountStr);
        if (out === null || Math.abs(out) === 0) throw new Error('Podaj kwotę transferu');
        if (isTransferEdit && initial?.transferId) {
          if (fromId && toId && fromId === toId) throw new Error('Rachunki transferu muszą być różne');
          const bothSides = !!fromId && !!toId;
          const inn = crossCurrency ? parseAmount(amountInStr) : Math.abs(out);
          if (bothSides && (inn === null || inn === 0)) throw new Error('Podaj kwotę po stronie rachunku docelowego');
          await updateTransfer(initial.transferId, {
            date,
            amountOut: Math.abs(out),
            amountIn: bothSides && inn !== null ? Math.abs(inn) : undefined,
            description: tDesc,
            fromAccountId: fromId || undefined,
            toAccountId: toId || undefined,
          });
          toast('Zapisano transfer');
        } else {
          if (!fromId || !toId) throw new Error('Wybierz oba rachunki');
          if (fromId === toId) throw new Error('Rachunki transferu muszą być różne');
          let amountIn: number | undefined;
          if (crossCurrency) {
            const v = parseAmount(amountInStr);
            if (v === null || v === 0) throw new Error(`Podaj kwotę w ${toAcc?.currency} po stronie rachunku docelowego`);
            amountIn = Math.abs(v);
          }
          const fee = feeStr.trim() ? parseAmount(feeStr) : null;
          if (feeStr.trim() && (fee === null || fee < 0)) throw new Error('Nieprawidłowa prowizja');
          await createTransfer({
            fromAccountId: fromId,
            toAccountId: toId,
            date,
            amountOut: Math.abs(out),
            amountIn,
            fee: fee ?? undefined,
            description: tDesc || undefined,
          });
          toast('Dodano transfer');
        }
        finish();
        return;
      }

      if (amount === null || amount === 0) throw new Error('Podaj kwotę większą od zera');
      if (!accountId) throw new Error('Wybierz rachunek');
      const signed = kind === 'expense' ? -Math.abs(amount) : Math.abs(amount);

      let finalSplits: Split[] | undefined;
      if (splitOn) {
        if (splitParsed.some((s) => !s.categoryId || s.amount === null || s.amount <= 0)) {
          throw new Error('Każda część podziału musi mieć kategorię i kwotę większą od zera');
        }
        finalSplits = splitParsed.map((s) => ({ categoryId: s.categoryId, amount: s.amount as number }));
        if (splitRemainder !== 0) throw new Error('Suma części podziału musi być równa kwocie operacji');
      }

      const base = {
        accountId,
        date,
        amount: signed,
        currency: account?.currency ?? 'PLN',
        categoryId: splitOn ? undefined : categoryId || undefined,
        splits: finalSplits,
        description: description.trim(),
        counterparty: counterparty.trim() || undefined,
        note: note.trim() || undefined,
      };
      if (initial) {
        const before = {
          accountId: initial.accountId,
          date: initial.date,
          amount: initial.amount,
          currency: initial.currency,
          categoryId: initial.categoryId,
          splits: initial.splits ?? [],
          description: initial.description,
          counterparty: initial.counterparty,
          note: initial.note,
        };
        await updateTransaction(initial.id, { ...base, splits: finalSplits ?? [] });
        toast('Zapisano zmiany', { label: 'Cofnij', run: () => void updateTransaction(initial.id, before).then(() => toast('Cofnięto zmiany')) });
      } else {
        const dup = findLikelyDuplicate(txs, { accountId, date, amount: signed });
        if (dup) {
          const ok = await confirm({
            title: 'Możliwy duplikat',
            message: `Na tym koncie jest już operacja na tę samą kwotę z ${formatDatePL(dup.date)}: „${dup.description || dup.counterparty || 'bez opisu'}”. Dodać mimo to?`,
            confirmLabel: 'Dodaj mimo to',
          });
          if (!ok) {
            setBusy(false);
            return;
          }
        }
        const created = await createTransaction(base);
        lsSet('lastAccountId', accountId);
        toast(kind === 'expense' ? 'Dodano wydatek' : 'Dodano przychód', { label: 'Cofnij', run: () => void trashTransaction(created.id).then(() => toast('Cofnięto – operacja w koszu')) });
      }
      finish();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!initial) return;
    await trashTransaction(initial.id);
    onClose();
    toast('Przeniesiono do kosza', { label: 'Cofnij', run: () => void restoreTransaction(initial.id) });
  }

  async function makeRule() {
    const pattern = (counterparty || description).trim();
    if (!pattern || !categoryId) {
      setError('Aby utworzyć regułę, wpisz kontrahenta lub opis i wybierz kategorię.');
      return;
    }
    const ok = await confirm({
      title: 'Utworzyć regułę?',
      message: (
        <>
          Operacje zawierające „<b>{pattern}</b>” będą automatycznie trafiać do kategorii „
          <b>{catPath(catById.get(categoryId), catById)}</b>”.
        </>
      ),
      confirmLabel: 'Utwórz regułę',
    });
    if (!ok) return;
    await saveRule({
      name: pattern,
      pattern,
      categoryId,
      field: 'any',
      matchType: 'contains',
      direction: kind === 'income' ? 'income' : 'expense',
      priority: 5,
    });
    toast('Dodano regułę – znajdziesz ją w Kategoriach i regułach');
  }

  const title = editing
    ? isAdjustment
      ? 'Korekta salda'
      : isTransferEdit
        ? 'Transfer'
        : 'Edytuj operację'
    : kind === 'transfer'
      ? 'Nowy transfer'
      : kind === 'income'
        ? 'Nowy przychód'
        : 'Nowy wydatek';

  if (isAdjustment && initial) {
    return (
      <Sheet
        title={title}
        onClose={onClose}
        footer={
          <>
            <button className="btn danger" onClick={remove}>
              Usuń korektę
            </button>
            <button className="btn" onClick={onClose}>
              Zamknij
            </button>
          </>
        }
      >
        <div className="stack">
          <p className="muted">
            To operacja techniczna utworzona przy uzgadnianiu salda z bankiem. Nie jest przychodem ani wydatkiem i nie wpływa na raporty.
          </p>
          <div className="card">
            <div className="row between">
              <span>{accountById.get(initial.accountId)?.name}</span>
              <Money value={initial.amount} currency={initial.currency} sign colored />
            </div>
            <div className="muted small">{initial.date}</div>
          </div>
        </div>
      </Sheet>
    );
  }

  const noAccounts = pickableAccounts.length === 0;

  return (
    <Sheet
      title={title}
      onClose={onClose}
      footer={
        <>
          {editing ? (
            <button className="btn danger" onClick={remove} disabled={busy} style={{ flex: '0 0 auto' }}>
              <Icon name="trash" size={18} />
              <span className="sr">Usuń</span>
            </button>
          ) : (
            <button className="btn" onClick={onClose}>
              Anuluj
            </button>
          )}
          {!editing && !noAccounts ? (
            <button className="btn" onClick={() => void save(true)} disabled={busy}>
              Zapisz i dodaj kolejną
            </button>
          ) : null}
          <button className="btn primary" onClick={() => void save()} disabled={busy || noAccounts}>
            Zapisz
          </button>
        </>
      }
    >
      {noAccounts ? (
        <div className="banner">Najpierw dodaj rachunek w zakładce „Rachunki”.</div>
      ) : (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {!editing || !isTransferEdit ? (
            <Segmented<FormKind>
              label="Rodzaj operacji"
              value={kind}
              onChange={(k) => {
                setKind(k);
                setError(null);
              }}
              options={
                editing
                  ? [
                      { value: 'expense', label: 'Wydatek', cls: 'exp' },
                      { value: 'income', label: 'Przychód', cls: 'inc' },
                    ]
                  : [
                      { value: 'expense', label: 'Wydatek', cls: 'exp' },
                      { value: 'income', label: 'Przychód', cls: 'inc' },
                      { value: 'transfer', label: 'Transfer' },
                    ]
              }
            />
          ) : null}

          <Field label={kind === 'transfer' ? `Kwota wychodząca (${fromAcc?.currency ?? ''})` : `Kwota (${account?.currency ?? ''})`} htmlFor="amount">
            <input
              id="amount"
              className="amount-input"
              inputMode="decimal"
              autoComplete="off"
              placeholder="0,00"
              value={amountStr}
              onChange={(e) => setAmountStr(e.target.value)}
              autoFocus={!editing}
              enterKeyHint="done"
              data-again={again}
            />
          </Field>

          {kind === 'transfer' ? (
            <>
              <div className="grid two">
                <Field label="Z rachunku" htmlFor="from">
                  <select id="from" value={fromId} onChange={(e) => setFromId(e.target.value)}>
                    {lonelyEdit ? <option value="">Nie wybrano…</option> : null}
                    {pickableAccounts.filter((a) => a.id !== toId).map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Na rachunek" htmlFor="to">
                  <select id="to" value={toId} onChange={(e) => setToId(e.target.value)}>
                    <option value="">{lonelyEdit ? 'Nie wybrano…' : 'Wybierz…'}</option>
                    {pickableAccounts
                      .filter((a) => a.id !== fromId)
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                  </select>
                </Field>
              </div>
              {crossCurrency ? (
                <Field
                  label={`Kwota przychodząca (${toAcc?.currency})`}
                  hint="Rachunki w różnych walutach – wpisz kwotę, która faktycznie wpłynęła."
                  htmlFor="amountIn"
                >
                  <input id="amountIn" inputMode="decimal" value={amountInStr} onChange={(e) => setAmountInStr(e.target.value)} placeholder="0,00" />
                </Field>
              ) : null}
              {lonelyEdit && (!fromId || !toId) ? (
                <div className="banner info">
                  <Icon name="info" size={18} />
                  <span>Ten transfer ma tylko jedną stronę. Wybierz drugi rachunek, a aplikacja doda brakującą stronę.</span>
                </div>
              ) : null}
              {!isTransferEdit ? (
                <Field label="Prowizja (opcjonalnie)" hint="Zapiszemy ją jako osobny wydatek w kategorii Opłaty bankowe." htmlFor="fee">
                  <input id="fee" inputMode="decimal" value={feeStr} onChange={(e) => setFeeStr(e.target.value)} placeholder="0,00" />
                </Field>
              ) : null}
              <Field label="Data" htmlFor="date">
                <input id="date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
              </Field>
              <Field label="Opis (opcjonalnie)" htmlFor="tdesc">
                <input id="tdesc" value={tDesc} onChange={(e) => setTDesc(e.target.value)} />
              </Field>
              <div className="banner info">
                <Icon name="info" size={18} />
                <span>Transfer przenosi pieniądze między Twoimi rachunkami. Nie jest przychodem ani wydatkiem rodziny.</span>
              </div>
            </>
          ) : (
            <>
              <div className="grid two">
                <Field label="Rachunek" htmlFor="acc">
                  <select id="acc" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                    {pickableAccounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                        {a.archived ? ' (archiwum)' : ''}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Data" htmlFor="date">
                  <input id="date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
                </Field>
              </div>
              <Field label={kind === 'expense' ? 'Sklep / odbiorca' : 'Płatnik / źródło'} htmlFor="cp">
                <input id="cp" list="cp-list" value={counterparty} onChange={(e) => setCounterparty(e.target.value)} autoComplete="off" />
                <datalist id="cp-list">
                  {counterpartySuggestions.map((n) => (
                    <option key={n} value={n} />
                  ))}
                </datalist>
              </Field>
              <Field label="Opis" htmlFor="desc">
                <input id="desc" value={description} onChange={(e) => setDescription(e.target.value)} autoComplete="off" />
              </Field>

              {!splitOn ? (
                <Field label="Kategoria" htmlFor="cat" hint={!catTouched && categoryId ? (catSource === 'history' ? 'Podpowiedź na podstawie Twoich poprzednich operacji' : 'Dobrana automatycznie według reguł') : undefined}>
                  <CategorySelect
                    id="cat"
                    value={categoryId}
                    kind={catKind}
                    categories={categories}
                    onChange={(v) => {
                      setCategoryId(v);
                      setCatTouched(true);
                    }}
                  />
                  {!editing && recentCats.length ? (
                    <div className="chips" style={{ marginTop: 8 }} aria-label="Ostatnio używane kategorie">
                      {recentCats.map((id) => (
                        <button
                          type="button"
                          key={id}
                          className="chip"
                          aria-pressed={categoryId === id}
                          onClick={() => {
                            setCategoryId(id);
                            setCatTouched(true);
                          }}
                        >
                          {catById.get(id)?.icon} {catById.get(id)?.name}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </Field>
              ) : (
                <div className="field">
                  <span className="lbl">Podział na kategorie</span>
                  {splits.map((s, i) => (
                    <div className="row" key={i}>
                      <div className="grow">
                        <CategorySelect
                          value={s.categoryId}
                          kind={catKind}
                          categories={categories}
                          allowEmpty
                          emptyLabel="Wybierz kategorię…"
                          onChange={(v) => setSplits(splits.map((x, j) => (j === i ? { ...x, categoryId: v } : x)))}
                        />
                      </div>
                      <input
                        style={{ width: 110 }}
                        inputMode="decimal"
                        placeholder="0,00"
                        aria-label={`Kwota części ${i + 1}`}
                        value={s.amount}
                        onChange={(e) => setSplits(splits.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))}
                      />
                      {splits.length > 2 ? (
                        <button type="button" className="iconbtn" aria-label="Usuń część" onClick={() => setSplits(splits.filter((_, j) => j !== i))}>
                          <Icon name="x" size={18} />
                        </button>
                      ) : null}
                    </div>
                  ))}
                  <div className="row between">
                    <button type="button" className="btn small" onClick={() => setSplits([...splits, { categoryId: '', amount: '' }])}>
                      <Icon name="plus" size={16} /> Dodaj część
                    </button>
                    <span className={`small ${splitRemainder === 0 && amount ? 'pos' : 'neg'}`}>
                      {amount === null ? 'Wpisz kwotę operacji' : splitRemainder === 0 ? 'Suma się zgadza ✓' : (
                        <>
                          Pozostało: <Money value={splitRemainder} currency={account?.currency} />
                        </>
                      )}
                    </span>
                  </div>
                </div>
              )}
              <label className="check">
                <input
                  type="checkbox"
                  checked={splitOn}
                  onChange={(e) => {
                    setSplitOn(e.target.checked);
                    if (e.target.checked && amount && splits.every((s) => !s.amount)) {
                      setSplits([
                        { categoryId: categoryId, amount: toInputValue(Math.abs(amount)) },
                        { categoryId: '', amount: '' },
                      ]);
                    }
                  }}
                />
                Podziel na kilka kategorii
              </label>

              <Field label="Notatka (opcjonalnie)" htmlFor="note">
                <textarea id="note" value={note} onChange={(e) => setNote(e.target.value)} />
              </Field>
              {categoryId && (counterparty || description) && !splitOn ? (
                <button type="button" className="btn small ghost" style={{ alignSelf: 'flex-start' }} onClick={() => void makeRule()}>
                  <Icon name="rules" size={16} /> Zapamiętaj jako regułę
                </button>
              ) : null}
              {account && !COMMON_CURRENCIES.includes(account.currency) ? null : null}
            </>
          )}

          {error ? (
            <div className="banner bad" role="alert">
              <Icon name="alert" size={18} />
              <span>{error}</span>
            </div>
          ) : null}
          {editing && initial ? <ConvertPanel tx={initial} onDone={onClose} /> : null}
          {editing && initial?.source === 'import' && initial.originalDescription ? (
            <div className="muted small">Oryginalny opis z banku: {initial.originalDescription}</div>
          ) : null}
          {editing && initial ? (
            <div className="muted small">
              Ostatnia zmiana: {initial.updatedBy}, {new Date(initial.updatedAt).toLocaleString('pl-PL')}
            </div>
          ) : null}
          <button type="submit" hidden />
        </form>
      )}
    </Sheet>
  );
}
