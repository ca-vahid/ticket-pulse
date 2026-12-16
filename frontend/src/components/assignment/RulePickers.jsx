/**
 * The pick-lists the assignment rule editors share (Shares, Cross-training —
 * QA 12-15 #2): a radio choice and the category tree with overlap locks.
 */
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** One choice from a few, as radio buttons. `options` = [[id, text], …]. */
export function Choice({ name, options, value, onChange, disabled, label }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      {options.map(([id, text]) => (
        <label key={id} className={`flex items-center gap-1.5 ${disabled ? 'opacity-60' : 'cursor-pointer'}`}>
          <input
            type="radio"
            name={name}
            value={id}
            checked={value === id}
            disabled={disabled}
            onChange={() => onChange(id)}
            className="tp-focus-ring h-3.5 w-3.5 accent-[hsl(var(--primary))]"
          />
          <span className={value === id ? 'font-medium text-foreground' : 'text-muted-foreground'}>{text}</span>
        </label>
      ))}
    </div>
  );
}

/** Categories for one rule. A category another rule holds is shown, but cannot be ticked (no overlaps). */
export function CategoryPicker({ categories, selected, onChange, disabled, owners = new Map() }) {
  const set = new Set(selected);
  const toggle = (id, on, subIds = []) => {
    const next = new Set(set);
    if (on) {
      next.add(id);
      // A top category covers its subcategories: no need to keep them ticked too.
      subIds.forEach((s) => next.delete(s));
    } else next.delete(id);
    onChange([...next]);
  };
  if (!categories.length) return <p className="text-xs text-muted-foreground/75">This workspace has no categories yet.</p>;
  return (
    <ul className="grid gap-x-6 gap-y-1 sm:grid-cols-2" aria-label="Categories it applies to">
      {categories.map((c) => {
        const topOn = set.has(c.id);
        const subIds = c.subcategories.map((s) => s.id);
        const topOwner = owners.get(c.id) || null;
        const subOwner = subIds.map((s) => owners.get(s)).find(Boolean) || null;
        const topLocked = disabled || Boolean(topOwner || subOwner);
        return (
          <li key={c.id} className="text-sm">
            <label className={`flex items-center gap-2 ${topLocked ? 'opacity-60' : 'cursor-pointer'}`}>
              <input
                type="checkbox"
                checked={topOn}
                disabled={topLocked}
                onChange={(e) => toggle(c.id, e.target.checked, subIds)}
                className="tp-focus-ring h-4 w-4 rounded border-input accent-[hsl(var(--primary))]"
              />
              <span className="text-foreground">{c.name}</span>
              {topOn && subIds.length ? <span className="text-xs text-muted-foreground">all {plural(subIds.length, 'subcategory', 'subcategories')}</span> : null}
              {topOwner || subOwner ? <span className="text-xs text-muted-foreground">in “{topOwner || subOwner}”</span> : null}
            </label>
            {c.subcategories.length ? (
              <ul className="ml-6 mt-0.5 space-y-0.5">
                {c.subcategories.map((s) => {
                  const owner = owners.get(s.id) || topOwner;
                  const locked = disabled || topOn || Boolean(owner);
                  return (
                    <li key={s.id}>
                      <label className={`flex items-center gap-2 text-xs ${locked ? 'opacity-60' : 'cursor-pointer'}`}>
                        <input
                          type="checkbox"
                          checked={topOn || set.has(s.id)}
                          disabled={locked}
                          onChange={(e) => toggle(s.id, e.target.checked)}
                          aria-label={`${c.name} › ${s.name}`}
                          className="tp-focus-ring h-3.5 w-3.5 rounded border-input accent-[hsl(var(--primary))]"
                        />
                        <span className="text-foreground/85">{s.name}</span>
                        {owners.get(s.id) ? <span className="text-muted-foreground">in “{owners.get(s.id)}”</span> : null}
                      </label>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
