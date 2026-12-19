import { useEffect, useMemo, useState } from 'react';
import { Activity, Check, RotateCcw } from 'lucide-react';
import { handBacksAPI } from '../../services/api';
import { SwitchRow } from '../ui/switch';
import SearchSelect from '../common/SearchSelect';
import { resetHandBackPolicyCache } from '../../hooks/useHandBackPolicy';

/**
 * Settings → AI & Routing → "Hand-back reason" (QA 12-18 #5).
 *
 * How firmly Ticket Pulse asks "Why are you handing this back?" when someone
 * changes a ticket's agent, and whether "Escalate to an advanced team" is
 * offered. Workspace admins change it (the server checks and audits); others
 * see it read-only. Plain radio buttons and a people list, never JSON.
 */
export const MODE_CHOICES = [
  { value: 'ask', label: 'Always ask why', hint: 'Someone giving up their own ticket must say why. A coordinator moving someone else\'s may skip.' },
  { value: 'skip_all', label: 'Ask, but anyone can skip', hint: 'The question shows with a Skip button for everyone.' },
  { value: 'skip_some', label: 'Ask, but these people can skip', hint: 'Only the people you pick get the Skip button on their own tickets.' },
  { value: 'off', label: "Don't ask", hint: 'No question. The change goes ahead and is recorded as "not asked".' },
];

export default function HandBackReasonSettings() {
  const [data, setData] = useState(null);
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let live = true;
    Promise.resolve().then(() => handBacksAPI.getSettings())
      .then((res) => {
        if (!live) return;
        const d = res?.data || {};
        setData(d);
        setDraft({
          mode: d.settings?.mode || 'ask',
          skipTechIds: d.settings?.skipTechIds || [],
          showAdvancedTeam: d.settings?.showAdvancedTeam !== false,
        });
      })
      .catch((err) => { if (live) setError(err?.response?.data?.message || err?.message || 'Could not load the hand-back settings'); });
    return () => { live = false; };
  }, []);

  const people = useMemo(() => data?.people || [], [data]);
  const nameOf = useMemo(() => new Map(people.map((p) => [p.id, p.name])), [people]);
  const canManage = data?.canManage === true;
  const original = data?.settings || null;
  const dirty = Boolean(draft && original) && (
    draft.mode !== original.mode
    || draft.showAdvancedTeam !== (original.showAdvancedTeam !== false)
    || JSON.stringify([...draft.skipTechIds].sort()) !== JSON.stringify([...(original.skipTechIds || [])].sort())
  );
  const needsPeople = draft?.mode === 'skip_some' && draft.skipTechIds.length === 0;

  const save = async () => {
    if (!draft || needsPeople) return;
    setSaving(true); setError(null); setSaved(false);
    try {
      const res = await handBacksAPI.saveSettings(draft);
      const settings = res?.data?.settings || draft;
      setData((prev) => ({ ...prev, settings }));
      setDraft({ mode: settings.mode, skipTechIds: settings.skipTechIds || [], showAdvancedTeam: settings.showAdvancedTeam !== false });
      resetHandBackPolicyCache();
      setSaved(true);
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || 'Could not save');
    }
    setSaving(false);
  };

  const set = (patch) => { setSaved(false); setDraft((d) => ({ ...d, ...patch })); };
  const pickOptions = people.filter((p) => !draft?.skipTechIds.includes(p.id)).map((p) => ({ value: p.id, label: p.name }));

  // The people who can skip, right under "Ask, but these people can skip".
  const renderPeople = () => (
    <div className="mb-2 ml-8 mt-1 max-w-md" data-testid="hand-back-skip-people">
      <p className="mb-1 text-xs font-medium text-foreground/85">People who can skip</p>
      {draft.skipTechIds.length === 0 ? (
        <p className="text-xs text-muted-foreground/75">Nobody yet.</p>
      ) : (
        <ul className="divide-y divide-border/60 border-y border-border/60">
          {draft.skipTechIds.map((id) => (
            <li key={id} className="flex items-center justify-between gap-3 py-1.5 text-sm text-foreground">
              <span className="min-w-0 truncate">{nameOf.get(id) || `Person #${id}`}</span>
              {canManage && (
                <button
                  type="button"
                  onClick={() => set({ skipTechIds: draft.skipTechIds.filter((x) => x !== id) })}
                  className="tp-focus-ring rounded px-1 text-xs text-muted-foreground hover:text-foreground hover:underline"
                  aria-label={`Remove ${nameOf.get(id) || 'this person'}`}
                >
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {canManage && (
        <SearchSelect
          value=""
          onChange={(v) => { const id = Number(v); if (id && !draft.skipTechIds.includes(id)) set({ skipTechIds: [...draft.skipTechIds, id] }); }}
          options={pickOptions}
          placeholder="Type a name…"
          allLabel="Add a person…"
          aria-label="Add a person who can skip"
          className="mt-2"
        />
      )}
      {needsPeople && <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">Pick at least one person, or choose another option.</p>}
    </div>
  );

  return (
    <section className="mt-6 overflow-hidden rounded-xl border border-border" aria-labelledby="hand-back-settings-title" data-testid="hand-back-settings">
      <div className="flex items-center gap-2.5 bg-muted/50 px-4 py-3">
        <RotateCcw className="h-4 w-4 flex-shrink-0 text-muted-foreground" aria-hidden="true" />
        <h3 id="hand-back-settings-title" className="flex-1 text-sm font-semibold text-foreground/85">Hand-back reason</h3>
      </div>
      <div className="px-4 pb-4 pt-3">
        <p className="text-xs text-muted-foreground">
          When someone takes a ticket off a person, Ticket Pulse asks why. The assignment AI and the Hand-backs review read the answer.
          A skipped or unasked question counts as no reason.
        </p>
        {!data && !error && (
          <p className="flex items-center gap-2 py-4 text-sm text-muted-foreground" role="status">
            <Activity className="h-4 w-4 animate-spin motion-off:animate-none" aria-hidden="true" /> Loading…
          </p>
        )}
        {draft && (
          <>
            <fieldset className="mt-3 space-y-1" disabled={!canManage || saving}>
              <legend className="mb-1 text-sm font-medium text-foreground">Ask why a ticket is handed back</legend>
              {MODE_CHOICES.map((c) => (
                <div key={c.value}>
                  <label className={`flex items-start gap-2.5 rounded-lg px-2 py-1.5 ${canManage ? 'cursor-pointer hover:bg-muted/60' : ''}`}>
                    <input
                      type="radio"
                      name="hand-back-mode"
                      value={c.value}
                      checked={draft.mode === c.value}
                      onChange={() => set({ mode: c.value })}
                      className="tp-focus-ring mt-0.5 h-3.5 w-3.5 accent-primary"
                    />
                    <span className="min-w-0">
                      <span className="block text-sm text-foreground">{c.label}</span>
                      <span className="block text-xs text-muted-foreground">{c.hint}</span>
                    </span>
                  </label>
                  {c.value === 'skip_some' && draft.mode === 'skip_some' && renderPeople()}
                </div>
              ))}
            </fieldset>

            <SwitchRow
              className="mt-2 border-t border-border/60"
              label="Offer ‘Escalate to an advanced team’"
              description={data?.advancedAvailable === false
                ? 'Nobody here is rated advanced or expert in a category yet, so an escalation would find no one.'
                : 'Shown when a ticket goes back to the queue: the AI then picks someone at a higher level in its category.'}
              checked={draft.showAdvancedTeam}
              onCheckedChange={(v) => set({ showAdvancedTeam: v === true })}
              disabled={!canManage || saving}
              testId="hand-back-escalate-switch"
            />

            {canManage ? (
              <div className="mt-3 flex items-center gap-3">
                <button
                  type="button"
                  onClick={save}
                  disabled={!dirty || saving || needsPeople}
                  className="tp-focus-ring inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                >
                  {saving && <Activity className="h-3.5 w-3.5 animate-spin motion-off:animate-none" aria-hidden="true" />}
                  Save
                </button>
                {saved && !dirty && (
                  <span className="inline-flex items-center gap-1 text-xs text-muted-foreground" role="status">
                    <Check className="h-3.5 w-3.5" aria-hidden="true" /> Saved
                  </span>
                )}
              </div>
            ) : (
              <p className="mt-3 text-xs text-muted-foreground">Only a workspace admin can change this.</p>
            )}
          </>
        )}
        {error && <p role="alert" className="mt-2 text-xs text-destructive">{error}</p>}
      </div>
    </section>
  );
}
