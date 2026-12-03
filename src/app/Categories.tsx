import { useMemo, useState } from 'react';
import { useData } from './data';
import { CategorySelect } from './TxForm';
import { Empty, Field, Icon, ScreenHead, Segmented, Sheet, useConfirm, useToast } from './ui';
import { SWATCHES } from './helpers';
import { applyRules, deleteCategory, deleteRule, saveCategory, saveRule } from '../lib/repo';
import type { Category, MatchField, MatchType, Rule } from '../types';

const ICONS = [
  '🛒', '🏠', '🧾', '🚗', '⛽', '🚌', '💊', '🧸', '🎓', '🎬', '👕', '🏖️', '🏦', '📦', '💼', '💰', '🍽️', '☕', '🐶', '🎁', '💡', '📱', '🏋️', '✈️',
  '🏃', '🚴', '⚽', '🏊', '🥾', '⛷️', '🧘', '🎾', '🎮', '🎵', '📚', '💻', '🔧', '🛠️', '🧹', '🧴', '💇', '🦷', '👓', '🩺', '🚕', '🚆', '🅿️', '🛡️',
  '🏥', '🍕', '🍷', '🛍️', '🎂', '👶', '🐱', '🌱', '🔥', '💧', '📺', '🧾', '🏡', '🛏️', '🧳', '🏕️', '🎟️', '💍', '🩹', '📈',
];

function CategoryForm({ cat, defaultKind, onClose }: { cat?: Category; defaultKind: 'expense' | 'income'; onClose: () => void }) {
  const { categories } = useData();
  const toast = useToast();
  const [name, setName] = useState(cat?.name ?? '');
  const [kind, setKind] = useState<'expense' | 'income'>(cat?.kind ?? defaultKind);
  const [parentId, setParentId] = useState(cat?.parentId ?? '');
  const [icon, setIcon] = useState(cat?.icon ?? '🏷️');
  const [color, setColor] = useState(cat?.color ?? SWATCHES[0]);
  const [error, setError] = useState<string | null>(null);
  const hasChildren = !!cat && categories.some((c) => c.parentId === cat.id);

  async function save() {
    if (!name.trim()) return setError('Podaj nazwę kategorii');
    await saveCategory({ id: cat?.id, name, kind, parentId: parentId || undefined, icon: icon.trim() || '🏷️', color });
    toast('Zapisano kategorię');
    onClose();
  }

  return (
    <Sheet
      title={cat ? 'Edytuj kategorię' : 'Nowa kategoria'}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Anuluj
          </button>
          <button className="btn primary" onClick={() => void save()}>
            Zapisz
          </button>
        </>
      }
    >
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Field label="Nazwa" htmlFor="c-name" error={error}>
          <input id="c-name" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        </Field>
        <Segmented
          label="Rodzaj"
          value={kind}
          onChange={(k) => {
            setKind(k);
            setParentId('');
          }}
          options={[
            { value: 'expense', label: 'Wydatki', cls: 'exp' },
            { value: 'income', label: 'Przychody', cls: 'inc' },
          ]}
        />
        {!hasChildren ? (
          <Field label="Kategoria nadrzędna (opcjonalnie)" htmlFor="c-parent">
            <select id="c-parent" value={parentId} onChange={(e) => setParentId(e.target.value)}>
              <option value="">— to kategoria główna —</option>
              {categories
                .filter((c) => c.kind === kind && !c.parentId && c.id !== cat?.id)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.icon} {c.name}
                  </option>
                ))}
            </select>
          </Field>
        ) : (
          <p className="muted small">Ta kategoria ma podkategorie, więc nie może sama stać się podkategorią.</p>
        )}
        <div className="field">
          <span className="lbl">Ikona</span>
          <div className="row wrap" style={{ gap: 6 }}>
            {ICONS.map((i) => (
              <button
                type="button"
                key={i}
                className="chip"
                aria-pressed={icon === i}
                onClick={() => setIcon(i)}
                aria-label={`Ikona ${i}`}
                style={{ padding: '6px 10px', fontSize: '1.1rem' }}
              >
                {i}
              </button>
            ))}
          </div>
          <input value={icon} onChange={(e) => setIcon(e.target.value)} aria-label="Własna ikona (emoji)" maxLength={4} style={{ maxWidth: 120 }} />
        </div>
        <div className="field">
          <span className="lbl">Kolor</span>
          <div className="swatches">
            {SWATCHES.map((c) => (
              <button type="button" key={c} className="swatch" style={{ background: c }} aria-pressed={color === c} aria-label={`Kolor ${c}`} onClick={() => setColor(c)} />
            ))}
          </div>
        </div>
        <button type="submit" hidden />
      </form>
    </Sheet>
  );
}

export function CategoriesScreen() {
  const { categories, txs } = useData();
  const confirm = useConfirm();
  const toast = useToast();
  const [kind, setKind] = useState<'expense' | 'income'>('expense');
  const [editing, setEditing] = useState<Category | 'new' | null>(null);
  const list = categories.filter((c) => c.kind === kind);
  const tops = list.filter((c) => !c.parentId || !list.some((p) => p.id === c.parentId));
  const usage = useMemo(() => {
    const m = new Map<string, number>();
    for (const t of txs) {
      if (t.categoryId) m.set(t.categoryId, (m.get(t.categoryId) ?? 0) + 1);
      for (const s of t.splits ?? []) m.set(s.categoryId, (m.get(s.categoryId) ?? 0) + 1);
    }
    return m;
  }, [txs]);

  async function remove(c: Category) {
    const n = usage.get(c.id) ?? 0;
    const ok = await confirm({
      title: `Usunąć kategorię „${c.name}”?`,
      message:
        n > 0
          ? `${n} operacji straci tę kategorię i trafi do „Bez kategorii”. Reguły przypisujące do tej kategorii zostaną usunięte. Podkategorie staną się kategoriami głównymi.`
          : 'Kategoria nie jest używana w żadnej operacji. Reguły wskazujące na nią zostaną usunięte.',
      confirmLabel: 'Usuń kategorię',
      danger: true,
    });
    if (!ok) return;
    await deleteCategory(c.id);
    toast('Usunięto kategorię');
  }

  const row = (c: Category, child = false) => (
    <div key={c.id} className="item" style={{ cursor: 'default', paddingLeft: child ? 28 : 4 }}>
      <span className="avatar" style={{ background: `color-mix(in srgb, ${c.color} 22%, var(--surface))` }} aria-hidden="true">
        {c.icon}
      </span>
      <span className="grow" style={{ minWidth: 0 }}>
        <div className="t">{c.name}</div>
        <div className="s">{usage.get(c.id) ?? 0} operacji</div>
      </span>
      <button className="iconbtn" aria-label={`Edytuj ${c.name}`} onClick={() => setEditing(c)}>
        <Icon name="edit" size={18} />
      </button>
      <button className="iconbtn" aria-label={`Usuń ${c.name}`} onClick={() => void remove(c)}>
        <Icon name="trash" size={18} />
      </button>
    </div>
  );

  return (
    <>
      <ScreenHead
        title="Kategorie"
        actions={
          <button className="btn primary small" onClick={() => setEditing('new')}>
            <Icon name="plus" size={16} /> Dodaj
          </button>
        }
      />
      <div className="stack">
        <div style={{ maxWidth: 340 }}>
          <Segmented
            label="Rodzaj kategorii"
            value={kind}
            onChange={setKind}
            options={[
              { value: 'expense', label: 'Wydatki', cls: 'exp' },
              { value: 'income', label: 'Przychody', cls: 'inc' },
            ]}
          />
        </div>
        <div className="card" style={{ padding: '4px 12px' }}>
          {tops.length === 0 ? (
            <Empty icon="🏷️" title="Brak kategorii" />
          ) : (
            <div className="list">
              {tops.map((t) => (
                <div key={t.id}>
                  {row(t)}
                  {list.filter((c) => c.parentId === t.id).map((c) => row(c, true))}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
      {editing ? <CategoryForm cat={editing === 'new' ? undefined : editing} defaultKind={kind} onClose={() => setEditing(null)} /> : null}
    </>
  );
}

/* ------------------------------- Reguły ------------------------------- */

const FIELD_OPTS: [MatchField, string][] = [
  ['any', 'opisie lub kontrahencie'],
  ['description', 'opisie'],
  ['counterparty', 'kontrahencie'],
];
const MATCH_OPTS: [MatchType, string][] = [
  ['contains', 'zawiera'],
  ['startsWith', 'zaczyna się od'],
  ['equals', 'jest równe'],
];

function RuleForm({ rule, onClose }: { rule?: Rule; onClose: () => void }) {
  const { categories } = useData();
  const toast = useToast();
  const [pattern, setPattern] = useState(rule?.pattern ?? '');
  const [name, setName] = useState(rule?.name ?? '');
  const [field, setField] = useState<MatchField>(rule?.field ?? 'any');
  const [matchType, setMatchType] = useState<MatchType>(rule?.matchType ?? 'contains');
  const [direction, setDirection] = useState<Rule['direction']>(rule?.direction ?? 'expense');
  const [categoryId, setCategoryId] = useState(rule?.categoryId ?? '');
  const [active, setActive] = useState(rule?.active ?? true);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    if (!pattern.trim()) return setError('Podaj tekst, po którym rozpoznajemy operację');
    if (!categoryId) return setError('Wybierz kategorię');
    await saveRule({ ...rule, name: name.trim() || pattern.trim(), pattern, field, matchType, direction, categoryId, active });
    toast('Zapisano regułę');
    onClose();
  }

  return (
    <Sheet
      title={rule ? 'Edytuj regułę' : 'Nowa reguła'}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Anuluj
          </button>
          <button className="btn primary" onClick={() => void save()}>
            Zapisz
          </button>
        </>
      }
    >
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="grid two">
          <Field label="Szukaj w" htmlFor="r-field">
            <select id="r-field" value={field} onChange={(e) => setField(e.target.value as MatchField)}>
              {FIELD_OPTS.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Warunek" htmlFor="r-match">
            <select id="r-match" value={matchType} onChange={(e) => setMatchType(e.target.value as MatchType)}>
              {MATCH_OPTS.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <Field label="Tekst" htmlFor="r-pattern" hint="Wielkość liter i polskie znaki nie mają znaczenia, np. „biedronka” znajdzie „JMP S.A. BIEDRONKA 123”" error={error}>
          <input id="r-pattern" value={pattern} onChange={(e) => setPattern(e.target.value)} autoFocus />
        </Field>
        <Field label="Przypisz kategorię" htmlFor="r-cat">
          <CategorySelect id="r-cat" value={categoryId} onChange={setCategoryId} categories={categories} emptyLabel="Wybierz kategorię…" />
        </Field>
        <Field label="Dotyczy" htmlFor="r-dir">
          <select id="r-dir" value={direction} onChange={(e) => setDirection(e.target.value as Rule['direction'])}>
            <option value="expense">Tylko wydatków</option>
            <option value="income">Tylko przychodów</option>
            <option value="any">Wydatków i przychodów</option>
          </select>
        </Field>
        <Field label="Nazwa reguły (opcjonalnie)" htmlFor="r-name">
          <input id="r-name" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <label className="check">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
          Reguła aktywna
        </label>
        <button type="submit" hidden />
      </form>
    </Sheet>
  );
}

export function RulesScreen() {
  const { rules, catById } = useData();
  const confirm = useConfirm();
  const toast = useToast();
  const [editing, setEditing] = useState<Rule | 'new' | null>(null);

  async function move(i: number, dir: -1 | 1) {
    const j = i + dir;
    if (j < 0 || j >= rules.length) return;
    const next = [...rules];
    [next[i], next[j]] = [next[j], next[i]];
    for (let k = 0; k < next.length; k++) await saveRule({ ...next[k], priority: (k + 1) * 10 });
  }

  return (
    <>
      <ScreenHead
        title="Reguły kategoryzacji"
        sub="Kolejność = priorytet: pierwsza pasująca reguła wygrywa"
        actions={
          <button className="btn primary small" onClick={() => setEditing('new')}>
            <Icon name="plus" size={16} /> Dodaj
          </button>
        }
      />
      <div className="stack">
        <div className="card">
          <h2>Zastosuj reguły do istniejących operacji</h2>
          <div className="row wrap">
            <button
              className="btn small"
              onClick={async () => {
                const n = await applyRules('uncategorized');
                toast(n ? `Przypisano kategorie w ${n} operacjach` : 'Brak operacji bez kategorii pasujących do reguł');
              }}
            >
              Tylko operacje bez kategorii
            </button>
            <button
              className="btn small"
              onClick={async () => {
                const ok = await confirm({
                  title: 'Przeliczyć kategorie według reguł?',
                  message: 'Zaktualizujemy operacje, którym kategorię nadała wcześniej reguła, oraz te bez kategorii. Kategorie ustawione ręcznie zostają bez zmian.',
                  confirmLabel: 'Przelicz',
                });
                if (!ok) return;
                const n = await applyRules('rules');
                toast(n ? `Zmieniono ${n} operacji` : 'Nic nie wymagało zmiany');
              }}
            >
              Przelicz kategorie nadane przez reguły
            </button>
          </div>
        </div>

        <div className="card" style={{ padding: '4px 12px' }}>
          {rules.length === 0 ? (
            <Empty icon="⚙️" title="Brak reguł">
              <p>Reguły automatycznie przypisują kategorię przy imporcie, np. „biedronka” → Żywność.</p>
            </Empty>
          ) : (
            <div className="list">
              {rules.map((r, i) => (
                <div key={r.id} className="item" style={{ cursor: 'default', opacity: r.active ? 1 : 0.55 }}>
                  <span className="avatar" aria-hidden="true">
                    {catById.get(r.categoryId)?.icon ?? '❔'}
                  </span>
                  <span className="grow" style={{ minWidth: 0 }}>
                    <div className="t">
                      {MATCH_OPTS.find((m) => m[0] === r.matchType)?.[1]} „{r.pattern}”
                    </div>
                    <div className="s">
                      → {catById.get(r.categoryId)?.name ?? 'usunięta kategoria'} ·{' '}
                      {r.direction === 'any' ? 'wszystko' : r.direction === 'expense' ? 'wydatki' : 'przychody'}
                      {r.active ? '' : ' · wyłączona'}
                    </div>
                  </span>
                  <button className="iconbtn" aria-label="Wyżej" disabled={i === 0} onClick={() => void move(i, -1)}>
                    ▲
                  </button>
                  <button className="iconbtn" aria-label="Niżej" disabled={i === rules.length - 1} onClick={() => void move(i, 1)}>
                    ▼
                  </button>
                  <button className="iconbtn" aria-label="Edytuj regułę" onClick={() => setEditing(r)}>
                    <Icon name="edit" size={18} />
                  </button>
                  <button
                    className="iconbtn"
                    aria-label="Usuń regułę"
                    onClick={async () => {
                      const ok = await confirm({ title: 'Usunąć regułę?', message: 'Operacje już skategoryzowane zachowają swoje kategorie.', confirmLabel: 'Usuń', danger: true });
                      if (ok) await deleteRule(r.id);
                    }}
                  >
                    <Icon name="trash" size={18} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
      {editing ? <RuleForm rule={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} /> : null}
    </>
  );
}
