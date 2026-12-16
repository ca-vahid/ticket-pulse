import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Activity, AlertTriangle, GraduationCap, Plus, RefreshCw, X } from 'lucide-react';
import { assignmentCrossTrainingAPI } from '../../services/api';
import { formatDateTimeInTimezone } from '../../utils/dateHelpers';
import { categoryOwners, ruleLabel } from '../../utils/assignmentShares';
import { draftProblems, endWords, shortDate } from '../../utils/assignmentCrossTraining';
import { CategoryPicker, Choice } from './RulePickers';

/**
 * Assignment Review → Cross-training (QA 12-15 item 2). An admin names the
 * people LEARNING some categories. Routine tickets there (the AI judged them
 * basic — or intermediate where the rule allows) regularly go to a learner;
 * advanced and expert ones never do. After their first closed ticket the
 * skills learner gives them a basic skill and raises it from closed tickets,
 * as for anyone. Each rule is Off, Shadow or Live on its own.
 *
 * Team-safe: progress is a coaching signal, listed by name, never a ranking.
 */
const NEW = 'new';
const REPORT_DAYS = [7, 14, 30];
const MODE_WORDS = {
  off: { label: 'Off', note: 'The rule does nothing. Tickets are suggested and assigned as before.' },
  shadow: { label: 'Shadow', note: 'Each ticket in these categories records which learner would have got it and why. Nothing changes. Watch the report below for a week or two before going Live.' },
  live: { label: 'Live', note: 'A learner’s training ticket is suggested first, with the reason, and the previous first choice second. Where the AI assigns by itself, the learner is assigned. It never overrides an urgent ticket, an escalation or a same-day follow-up.' },
};
// Mode marks: hollow = watching, filled = acting. Primary, never a workload colour.
const MODE_DOT = { off: 'bg-muted-foreground/40', shadow: 'border border-primary bg-transparent', live: 'bg-primary' };
const OUTCOME_WORDS = {
  trained: 'To a learner',
  kept_learner: 'Already with a learner',
  not_turn: 'Not a learner’s turn',
  no_learner: 'No learner free',
  not_routine: 'Needs more than routine',
  no_level: 'No level judged',
  priority: 'Urgent or High',
  yielded: 'An earlier rule chose',
};
const SOURCE_WORDS = { ai: 'the AI', share: 'the share rule', follow_up: 'follow-up routing', urgent: 'the urgent rule' };
const FIELD_WORDS = {
  name: 'Name', mode: 'Mode', categoryIds: 'Categories', learners: 'Learners', maxLevel: 'Routine level', oneInEvery: 'How often',
  expertsStepBack: 'Experts step back', perWeek: 'Weekly limit', end: 'Until',
};
const DEFAULT_END = { kind: 'level', level: 'intermediate', count: 10, date: null };
const INPUT = 'tp-focus-ring h-7 rounded-md border border-input bg-card px-1.5 text-xs text-foreground disabled:opacity-60';
const NUMBER = 'tp-focus-ring h-7 w-14 rounded-md border border-input bg-card px-1.5 text-right text-sm tabular-nums text-foreground disabled:opacity-60';
const TEXT_BUTTON = 'tp-focus-ring rounded px-1 py-0.5 text-muted-foreground underline-offset-4 hover:text-foreground hover:underline disabled:opacity-50';

const emptyRule = () => ({
  id: null, name: '', mode: 'off', categoryIds: [], learners: [], maxLevel: 'basic', oneInEvery: 3, expertsStepBack: false, perWeek: 3, end: { ...DEFAULT_END },
});
const pickRule = (r) => (r ? {
  id: r.id || null,
  name: r.name || '',
  mode: r.mode || 'off',
  categoryIds: [...(r.categoryIds || [])],
  learners: (r.learners || []).map((l) => Number(l.techId)),
  maxLevel: r.maxLevel || 'basic',
  oneInEvery: r.oneInEvery ?? 3,
  expertsStepBack: r.expertsStepBack === true,
  perWeek: r.perWeek ?? 3,
  end: { ...DEFAULT_END, ...(r.end || {}) },
} : emptyRule());
const sameDraft = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const saveFailure = (err, fallback) => (err?.response?.status === 409
  ? 'Someone else changed cross-training a moment ago. Reload to see their change.'
  : err?.response?.data?.message || err?.message || fallback);

function ruleSummary(r, nameOf) {
  const learners = (r.learners || []).map((l) => nameOf(l.techId ?? l));
  const who = learners.length ? (learners.length <= 3 ? learners.join(', ') : `${learners.slice(0, 2).join(', ')} and ${learners.length - 2} more`) : 'no learners yet';
  const how = r.expertsStepBack ? 'every routine ticket' : `1 in ${r.oneInEvery}`;
  return `${who} · ${r.maxLevel === 'intermediate' ? 'basic and intermediate' : 'basic'} · ${how}, at most ${r.perWeek} a week each · ${endWords(r.end)}`;
}

function RemoveButton({ label, onClick, disabled }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} aria-label={label}
      className="tp-focus-ring rounded p-1 text-muted-foreground hover:text-foreground disabled:opacity-50">
      <X className="h-3.5 w-3.5" aria-hidden="true" />
    </button>
  );
}

function Fact({ label, value, note }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-lg font-semibold tabular-nums text-foreground">{value}</dd>
      {note ? <dd className="text-xs text-muted-foreground">{note}</dd> : null}
    </div>
  );
}

export default function CrossTrainingTab({ workspaceTimezone = 'America/Vancouver' }) {
  const [days, setDays] = useState(14);
  const [selected, setSelected] = useState(null);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [draft, setDraft] = useState(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(null);
  const [saved, setSaved] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // Off by default: QA reads the tickets that stayed with someone experienced too.
  const [onlyLearners, setOnlyLearners] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const res = await assignmentCrossTrainingAPI.get(days);
      setData(res?.data || null);
    } catch (err) {
      setError(err.response?.data?.message || err.message || 'Could not load cross-training');
    }
    setLoading(false);
  }, [days]);
  useEffect(() => { load(); }, [load]);

  const settings = data?.settings || null;
  const rules = useMemo(() => settings?.rules || [], [settings]);
  const activeId = selected || rules[0]?.id || null;
  const isNew = activeId === NEW;
  const savedRule = isNew ? null : rules.find((r) => r.id === activeId) || null;
  const canManage = data?.canManage === true;
  const people = useMemo(() => data?.people || [], [data]);
  const nameOf = useMemo(() => {
    const map = new Map(people.map((p) => [p.id, p.name]));
    return (id) => map.get(Number(id)) || `Technician ${id}`;
  }, [people]);
  const categoryNames = useMemo(() => new Map((data?.categories || []).flatMap((c) => [[c.id, c.name], ...c.subcategories.map((s) => [s.id, s.name])])), [data]);
  const owners = useMemo(() => categoryOwners(rules, activeId, categoryNames), [rules, activeId, categoryNames]);

  // The editor follows the chosen rule until someone edits it.
  useEffect(() => {
    if (!data) return;
    setDraft((current) => {
      if (current && current.__for === activeId) return current;
      return { ...(isNew ? emptyRule() : pickRule(savedRule)), __for: activeId };
    });
  }, [data, activeId, isNew, savedRule]);

  const savedDraft = useMemo(() => ({ ...(isNew ? emptyRule() : pickRule(savedRule)), __for: activeId }), [isNew, savedRule, activeId]);
  const changed = Boolean(draft && !sameDraft(draft, savedDraft));
  const problems = draft ? draftProblems(draft) : [];
  const locked = !canManage || saving;

  const update = (patch) => { setSaved(false); setSaveError(null); setConfirmDelete(false); setDraft((d) => ({ ...d, ...patch })); };
  const switchTo = (id) => {
    if (id === activeId) return;
    if (changed && !window.confirm('This rule has changes that are not saved. Discard them?')) return;
    setSelected(id); setDraft(null); setSaved(false); setSaveError(null); setConfirmDelete(false);
  };

  const save = async () => {
    if (!changed || problems.length) return;
    setSaving(true); setSaveError(null);
    try {
      const { __for: _for, ...rule } = draft;
      const body = { rule: { ...rule, id: isNew ? undefined : rule.id, learners: rule.learners.map((techId) => ({ techId })) }, expectedUpdatedAt: settings?.updatedAt ?? null };
      const res = await assignmentCrossTrainingAPI.saveSettings(body);
      const next = res?.data?.settings;
      const id = res?.data?.ruleId || activeId;
      if (next) setData((d) => ({ ...d, settings: next }));
      setSelected(id);
      setDraft({ ...pickRule((next?.rules || []).find((r) => r.id === id) || null), __for: id });
      setSaved(true);
    } catch (err) {
      setSaveError(saveFailure(err, 'Could not save'));
    }
    setSaving(false);
  };

  const remove = async () => {
    if (!savedRule) { setSelected(rules[0]?.id || null); setDraft(null); return; }
    setSaving(true); setSaveError(null);
    try {
      const res = await assignmentCrossTrainingAPI.saveSettings({ removeRuleId: savedRule.id, expectedUpdatedAt: settings?.updatedAt ?? null });
      const next = res?.data?.settings;
      if (next) setData((d) => ({ ...d, settings: next }));
      setSelected(next?.rules?.[0]?.id || null);
      setDraft(null);
      setConfirmDelete(false);
    } catch (err) {
      setSaveError(saveFailure(err, 'Could not delete'));
    }
    setSaving(false);
  };

  if (!data && loading) {
    return <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground"><Activity className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading…</div>;
  }
  if (!data) {
    return <p className="py-10 text-sm text-destructive" role="alert">{error || 'Could not load cross-training'}</p>;
  }

  const on = rules.filter((r) => r.mode !== 'off');
  const liveCount = rules.filter((r) => r.mode === 'live').length;
  const shadowCount = rules.filter((r) => r.mode === 'shadow').length;
  let verdict = 'No rules yet, so nothing changes.';
  if (rules.length && !on.length) verdict = 'Off for this workspace.';
  else if (rules.length) verdict = `${plural(rules.length, 'rule')}: ${[liveCount ? `${liveCount} Live` : '', shadowCount ? `${shadowCount} in Shadow` : '', rules.length - on.length ? `${rules.length - on.length} off` : ''].filter(Boolean).join(', ')}.`;
  const ruleName = (r) => ruleLabel(r, categoryNames);

  return (
    <div className="space-y-8" data-testid="cross-training-tab">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
            <GraduationCap className="h-4 w-4 text-muted-foreground" aria-hidden="true" /> Cross-training
          </h3>
          <p className="max-w-3xl text-xs text-muted-foreground">
            People learning a category get some of its routine tickets, so they learn by doing — even with no skill there yet. Requests the AI judges advanced or expert, and Urgent or High tickets, never go to a learner. After their first closed ticket the skills learner adds a basic skill and raises it from closed tickets, as for anyone; it never sets expert or touches a level a person set. {verdict}
          </p>
        </div>
        <button type="button" onClick={load} className="tp-focus-ring shrink-0 rounded p-1 text-muted-foreground hover:text-foreground" aria-label="Refresh">
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
        </button>
      </div>

      <section aria-labelledby="ct-rules" className="space-y-1">
        <h4 id="ct-rules" className="text-xs font-medium text-muted-foreground">Rules</h4>
        {rules.length === 0 && !isNew ? (
          <p className="text-xs text-muted-foreground/75">No rules yet. A rule picks some categories and the people learning them.</p>
        ) : (
          <ul className="max-w-3xl divide-y divide-border border-y border-border" aria-label="Rules" data-testid="ct-rules">
            {rules.map((r) => {
              const current = r.id === activeId;
              return (
                <li key={r.id}>
                  <button
                    type="button"
                    onClick={() => switchTo(r.id)}
                    aria-current={current ? 'true' : undefined}
                    className={`tp-focus-ring flex w-full items-center gap-3 px-2 py-2 text-left text-sm hover:bg-muted/60 ${current ? 'bg-muted' : ''}`}
                  >
                    <span className="min-w-0 flex-1">
                      <span className={`block truncate ${current ? 'font-medium text-foreground' : 'text-foreground'}`}>{ruleName(r)}</span>
                      <span className="block truncate text-xs text-muted-foreground">{ruleSummary(r, nameOf)}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                      <span className={`h-1.5 w-1.5 rounded-full ${MODE_DOT[r.mode] || MODE_DOT.off}`} aria-hidden="true" />
                      {MODE_WORDS[r.mode]?.label || 'Off'}
                    </span>
                  </button>
                </li>
              );
            })}
            {isNew ? (
              <li>
                <div aria-current="true" className="flex items-center gap-3 bg-muted px-2 py-2 text-sm">
                  <span className="min-w-0 flex-1 font-medium text-foreground">{draft?.name || 'New rule'}<span className="ml-1.5 text-xs font-normal text-muted-foreground">not saved yet</span></span>
                </div>
              </li>
            ) : null}
          </ul>
        )}
        <div className="flex flex-wrap items-center gap-3 pt-1 text-xs">
          {canManage && !isNew ? (
            <button type="button" onClick={() => switchTo(NEW)} disabled={saving}
              className="tp-focus-ring inline-flex items-center gap-1 rounded px-1 py-0.5 font-medium text-primary hover:underline disabled:opacity-50">
              <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Add a rule
            </button>
          ) : null}
          {!canManage ? <span className="text-muted-foreground">Only an admin can change these.</span> : null}
        </div>
        {settings?.history?.length ? (
          <details className="pt-1 text-xs text-muted-foreground">
            <summary className="tp-focus-ring cursor-pointer rounded">Earlier changes ({settings.history.length})</summary>
            <ul className="mt-1 space-y-0.5">
              {settings.history.map((h) => (
                <li key={`${h.at}-${h.ruleId || ''}`}>
                  {formatDateTimeInTimezone(h.at, workspaceTimezone)}{h.by ? `, ${h.by}` : ''}: {h.rule ? `${h.rule}: ` : ''}
                  {(h.changes || []).map((c) => (c.field === 'rule' ? (c.to === 'removed' ? 'rule deleted' : 'rule added') : `${FIELD_WORDS[c.field] || c.field} changed`)).join(', ')}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </section>

      {draft && (isNew || savedRule) ? (
        <RuleEditor
          draft={draft}
          savedRule={savedRule}
          isNew={isNew}
          data={data}
          people={people}
          nameOf={nameOf}
          owners={owners}
          locked={locked}
          canManage={canManage}
          changed={changed}
          problems={problems}
          saving={saving}
          saved={saved}
          saveError={saveError}
          confirmDelete={confirmDelete}
          setConfirmDelete={setConfirmDelete}
          update={update}
          onSave={save}
          onDelete={remove}
          label={isNew ? (draft.name || 'New rule') : ruleName(savedRule)}
          workspaceTimezone={workspaceTimezone}
        />
      ) : null}

      <Report
        data={data}
        days={days}
        setDays={setDays}
        onlyLearners={onlyLearners}
        setOnlyLearners={setOnlyLearners}
        workspaceTimezone={workspaceTimezone}
        ruleName={(id) => { const r = rules.find((x) => x.id === id); return r ? ruleName(r) : null; }}
        showRule={rules.length > 1}
      />

      <Progress progress={data.progress} workspaceTimezone={workspaceTimezone} />
    </div>
  );
}

function RuleEditor({
  draft, savedRule, isNew, data, people, nameOf, owners, locked, canManage, changed, problems, saving, saved, saveError,
  confirmDelete, setConfirmDelete, update, onSave, onDelete, label, workspaceTimezone,
}) {
  const [adding, setAdding] = useState('');
  const sinceOf = new Map((savedRule?.learners || []).map((l) => [Number(l.techId), l.since]));
  const available = people.filter((p) => !draft.learners.includes(p.id));
  const addLearner = (value) => {
    const id = Number(value);
    if (!id || draft.learners.includes(id)) return;
    update({ learners: [...draft.learners, id] });
    setAdding('');
  };
  const setEnd = (patch) => update({ end: { ...draft.end, ...patch } });
  const cadence = draft.expertsStepBack ? 'all' : 'share';

  return (
    <section aria-labelledby="ct-setup" className="space-y-5 border-t border-border pt-4" data-testid="ct-editor">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h4 id="ct-setup" className="text-sm font-semibold text-foreground">{label}</h4>
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
          Name
          <input type="text" value={draft.name} maxLength={80} disabled={locked} placeholder={label}
            onChange={(e) => update({ name: e.target.value })} className={`${INPUT} w-56`} />
        </label>
      </div>

      <div className="space-y-1">
        <div className="text-sm font-medium text-foreground">1. Categories they are learning</div>
        <p className="text-xs text-muted-foreground">A top category includes all its subcategories. A category another cross-training rule covers is greyed out. Share rules on the same categories keep working: a training ticket comes off the top, the rest is shared as before.</p>
        <CategoryPicker categories={data.categories || []} selected={draft.categoryIds} disabled={locked} owners={owners} onChange={(categoryIds) => update({ categoryIds })} />
      </div>

      <div className="space-y-1">
        <div className="text-sm font-medium text-foreground">2. Learners</div>
        <p className="text-xs text-muted-foreground">The people who asked to learn these categories. They need no skill here yet: the first ticket is how they start. When several can take a ticket, it goes to whoever has had the fewest training tickets this week, then the least experienced.</p>
        {draft.learners.length === 0 ? (
          <p className="text-xs text-muted-foreground/75">Nobody yet.</p>
        ) : (
          <ul className="max-w-xl divide-y divide-border border-y border-border" aria-label="Learners" data-testid="ct-learners">
            {draft.learners.map((id) => (
              <li key={id} className="flex items-center gap-3 py-1.5 text-sm">
                <span className="min-w-0 flex-1 truncate text-foreground">{nameOf(id)}</span>
                <span className="text-xs text-muted-foreground">{sinceOf.get(id) ? `learning since ${shortDate(sinceOf.get(id))}` : 'starts when saved'}</span>
                {canManage ? <RemoveButton label={`Remove ${nameOf(id)}`} disabled={locked} onClick={() => update({ learners: draft.learners.filter((x) => x !== id) })} /> : null}
              </li>
            ))}
          </ul>
        )}
        {canManage ? (
          <div className="pt-1">
            <select value={adding} disabled={locked || !available.length} onChange={(e) => addLearner(e.target.value)} aria-label="Add learner" className={INPUT}>
              <option value="">Add learner…</option>
              {available.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </div>
        ) : null}
      </div>

      <div className="space-y-1">
        <div className="text-sm font-medium text-foreground">3. Which tickets</div>
        <Choice name="ct-level" label="Which tickets" value={draft.maxLevel} disabled={locked} onChange={(maxLevel) => update({ maxLevel })}
          options={[['basic', 'Basic requests only'], ['intermediate', 'Basic and intermediate']]} />
        <p className="text-xs text-muted-foreground">The AI judges the level each request needs. Advanced and expert requests, and Urgent or High tickets, always stay with someone experienced.</p>
      </div>

      <div className="space-y-1.5">
        <div className="text-sm font-medium text-foreground">4. How often</div>
        <Choice name="ct-cadence" label="How often" value={cadence} disabled={locked}
          onChange={(v) => update({ expertsStepBack: v === 'all' })}
          options={[['share', 'Some of the routine tickets'], ['all', 'Every routine ticket while a learner is free (experts step back)']]} />
        {cadence === 'share' ? (
          <label className="flex flex-wrap items-center gap-1.5 text-sm text-foreground/85">
            1 in every
            <input type="number" inputMode="numeric" min={1} max={20} step={1} value={draft.oneInEvery} disabled={locked} aria-label="1 in every how many routine tickets"
              onChange={(e) => update({ oneInEvery: e.target.value === '' ? '' : Number(e.target.value) })} className={NUMBER} />
            routine tickets each week goes to a learner (the first one of the week does).
          </label>
        ) : null}
        <label className="flex flex-wrap items-center gap-1.5 text-sm text-foreground/85">
          At most
          <input type="number" inputMode="numeric" min={1} max={25} step={1} value={draft.perWeek} disabled={locked} aria-label="Training tickets per learner per week"
            onChange={(e) => update({ perWeek: e.target.value === '' ? '' : Number(e.target.value) })} className={NUMBER} />
          training tickets per learner per week.
        </label>
        <p className="text-xs text-muted-foreground">A learner who is on leave, outside their working hours, at the weekly limit, or who handed the ticket back is skipped; with nobody free the usual pick stands.</p>
      </div>

      <div className="space-y-1.5">
        <div className="text-sm font-medium text-foreground">5. Until</div>
        <Choice name="ct-end" label="Until" value={draft.end.kind} disabled={locked} onChange={(kind) => setEnd({ kind })}
          options={[['level', 'They reach a level'], ['closed', 'They have closed a number of tickets'], ['date', 'A date']]} />
        {draft.end.kind === 'level' ? (
          <label className="flex items-center gap-1.5 text-sm text-foreground/85">
            Until their skill here is
            <select value={draft.end.level} disabled={locked} onChange={(e) => setEnd({ level: e.target.value })} aria-label="Level that ends learning" className={INPUT}>
              <option value="basic">basic</option>
              <option value="intermediate">intermediate</option>
              <option value="advanced">advanced</option>
            </select>
            <span className="text-xs text-muted-foreground">(the skills learner reaches intermediate at 10 closed tickets)</span>
          </label>
        ) : null}
        {draft.end.kind === 'level' && data.skillsLearnerOn === false ? (
          <p className="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-300" role="note" data-testid="ct-skills-learner-off">
            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
            The skills learner is switched off for this workspace, so nobody’s skill rises from closed tickets and this end never comes. Choose a number of closed tickets or a date instead.
          </p>
        ) : null}
        <p className="text-xs text-muted-foreground">
          Measured per category on this rule: for a top category, the learner’s skill there or their highest in any of its subcategories; closed tickets count in all the rule’s categories since they started.
        </p>
        {draft.end.kind === 'closed' ? (
          <label className="flex items-center gap-1.5 text-sm text-foreground/85">
            Until they have closed
            <input type="number" inputMode="numeric" min={1} max={500} step={1} value={draft.end.count} disabled={locked} aria-label="Closed tickets that end learning"
              onChange={(e) => setEnd({ count: e.target.value === '' ? '' : Number(e.target.value) })} className={NUMBER} />
            tickets in these categories since they started.
          </label>
        ) : null}
        {draft.end.kind === 'date' ? (
          <label className="flex items-center gap-1.5 text-sm text-foreground/85">
            Until the end of
            <input type="date" value={draft.end.date || ''} disabled={locked} aria-label="Last day of learning"
              onChange={(e) => setEnd({ date: e.target.value || null })} className={INPUT} />
          </label>
        ) : null}
      </div>

      <div className="space-y-1">
        <div className="text-sm font-medium text-foreground">6. Mode</div>
        <Choice name="ct-mode" label="Mode" value={draft.mode} disabled={locked} onChange={(mode) => update({ mode })}
          options={Object.entries(MODE_WORDS).map(([id, w]) => [id, w.label])} />
        <p className="max-w-3xl text-xs leading-5 text-muted-foreground">{MODE_WORDS[draft.mode]?.note}</p>
      </div>

      <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
        {canManage ? (
          <button type="button" onClick={onSave} disabled={!changed || saving || problems.length > 0}
            className="tp-focus-ring rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50">
            {saving ? 'Saving…' : 'Save'}
          </button>
        ) : null}
        {changed && problems.length ? <span className="text-destructive" role="alert">{problems.join(' ')}</span> : null}
        {saved && !changed ? <span role="status">Saved. It applies to the next ticket.</span> : null}
        {saveError ? <span className="text-destructive" role="alert">{saveError}</span> : null}
        {savedRule?.updatedAt ? (
          <span>Last changed {formatDateTimeInTimezone(savedRule.updatedAt, workspaceTimezone)}{savedRule.updatedBy ? ` by ${savedRule.updatedBy}` : ''}.</span>
        ) : <span>{isNew ? 'Not saved yet.' : 'Never set up.'}</span>}
        {canManage && !confirmDelete ? (
          <button type="button" onClick={() => (isNew ? onDelete() : setConfirmDelete(true))} disabled={saving} className={`${TEXT_BUTTON} ml-auto`}>
            {isNew ? 'Discard this rule' : 'Delete rule'}
          </button>
        ) : null}
      </div>
      {confirmDelete ? (
        <div className="flex flex-wrap items-center gap-3 text-xs text-foreground/85" role="alert">
          <span>Delete “{label}”? Tickets in its categories go back to the usual pick. Skills the learners earned stay.</span>
          <button type="button" onClick={onDelete} disabled={saving} className="tp-focus-ring rounded-lg bg-destructive px-3 py-1.5 font-medium text-destructive-foreground disabled:opacity-50">Delete</button>
          <button type="button" onClick={() => setConfirmDelete(false)} className={TEXT_BUTTON}>Keep it</button>
        </div>
      ) : null}
    </section>
  );
}

function Report({ data, days, setDays, onlyLearners, setOnlyLearners, workspaceTimezone, ruleName, showRule }) {
  const runs = data.runs || [];
  const tally = data.tally || {};
  const shown = onlyLearners ? runs.filter((r) => r.pick) : runs;
  const live = runs.some((r) => r.mode === 'live');
  return (
    <section aria-labelledby="ct-report" className="space-y-3 border-t border-border pt-4">
      <div className="flex flex-wrap items-center gap-3">
        <h4 id="ct-report" className="mr-auto text-sm font-semibold text-foreground">What it did, last {days} days</h4>
        <div className="flex items-center gap-3 text-xs" role="group" aria-label="Report period">
          {REPORT_DAYS.map((d) => (
            <button key={d} type="button" onClick={() => setDays(d)} aria-pressed={days === d}
              className={`tp-focus-ring rounded px-1 py-0.5 ${days === d ? 'font-medium text-foreground underline underline-offset-4' : 'text-muted-foreground hover:text-foreground'}`}>
              {d} days
            </button>
          ))}
        </div>
      </div>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4" data-testid="ct-tally">
        <Fact label="Routine tickets" value={tally.eligible ?? 0} note={`of ${plural(tally.total ?? 0, 'ticket')} the rule looked at`} />
        <Fact label={live ? 'To a learner' : 'Would go to a learner'} value={(tally.trained ?? 0) + (tally.kept ?? 0)} note={`${tally.trainingHeld ?? 0} now held by that learner`} />
        <Fact label="Stayed with the usual pick" value={(tally.notTurn ?? 0) + (tally.noLearner ?? 0)} note={`${tally.notTurn ?? 0} not a learner’s turn, ${tally.noLearner ?? 0} no learner free`} />
        <Fact label="Never for a learner" value={(tally.notRoutine ?? 0) + (tally.priority ?? 0) + (tally.yielded ?? 0) + (tally.noLevel ?? 0)}
          note={`${tally.notRoutine ?? 0} advanced or expert, ${tally.priority ?? 0} Urgent or High, ${tally.yielded ?? 0} chosen by an earlier rule, ${tally.noLevel ?? 0} no level`} />
      </dl>
      <div className="flex items-center justify-between gap-3">
        <h5 className="text-xs font-medium text-muted-foreground">Tickets</h5>
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <input type="checkbox" checked={onlyLearners} onChange={(e) => setOnlyLearners(e.target.checked)} className="tp-focus-ring h-3.5 w-3.5 accent-[hsl(var(--primary))]" />
          Only tickets for a learner
        </label>
      </div>
      {shown.length === 0 ? (
        <p className="text-xs text-muted-foreground/75">Nothing yet. In Shadow or Live, every ticket in a rule’s categories is listed here: who would have received it and why, next to who really did.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-xs" data-testid="ct-runs">
            <thead>
              <tr className="border-b border-border text-left text-muted-foreground">
                <th className="py-1 pr-3 font-medium">When</th>
                <th className="py-1 pr-3 font-medium">Ticket</th>
                <th className="py-1 pr-3 font-medium">Needs</th>
                <th className="py-1 pr-3 font-medium">Without the rule</th>
                <th className="py-1 pr-3 font-medium">Cross-training</th>
                <th className="py-1 font-medium">Really went to</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.runId} className="border-b border-border/60 align-top">
                  <td className="whitespace-nowrap py-1 pr-3 tabular-nums text-muted-foreground">{formatDateTimeInTimezone(r.at, workspaceTimezone)}</td>
                  <td className="max-w-[18rem] py-1 pr-3">
                    <Link to={`/tickets/${r.ticketId}`} className="tp-focus-ring rounded text-primary hover:underline">{r.ref}</Link>
                    {r.subject ? <span className="text-foreground/85"> {r.subject}</span> : null}
                    {showRule && ruleName(r.ruleId) ? <span className="block text-muted-foreground">{ruleName(r.ruleId)}</span> : null}
                  </td>
                  <td className="max-w-[14rem] py-1 pr-3 text-foreground/85">
                    {r.requiredLevel || '—'}
                    {r.requiredLevelReason ? <span className="block truncate text-muted-foreground" title={r.requiredLevelReason}>{r.requiredLevelReason}</span> : null}
                  </td>
                  <td className="whitespace-nowrap py-1 pr-3 text-foreground/85">
                    {r.from?.name || '—'}
                    {r.from?.source ? <span className="block text-muted-foreground">{SOURCE_WORDS[r.from.source] || r.from.source}</span> : null}
                  </td>
                  <td className="max-w-[26rem] py-1 pr-3 text-foreground/85">
                    <span className="whitespace-nowrap">
                      {r.pick ? <span className="font-medium text-foreground">{r.pick.name}</span> : <span className="text-muted-foreground">{OUTCOME_WORDS[r.outcome] || r.outcome}</span>}
                      {r.pick && r.mode === 'shadow' ? <span className="ml-1.5 text-[11px] text-amber-700 dark:text-amber-300">shadow</span> : null}
                    </span>
                    {r.sentence ? <span className="mt-0.5 block whitespace-normal break-words text-muted-foreground" data-testid="ct-sentence">{r.sentence}</span> : null}
                  </td>
                  <td className="whitespace-nowrap py-1 text-foreground/85">
                    {r.holder?.name || <span className="text-muted-foreground">not assigned yet</span>}
                    {r.pick && r.holder?.techId && Number(r.holder.techId) === Number(r.pick.techId) ? <span className="block text-muted-foreground">the learner</span> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function Progress({ progress, workspaceTimezone }) {
  const rules = progress?.rules || [];
  const weeks = progress?.weeks || [];
  return (
    <section aria-labelledby="ct-progress" className="space-y-3 border-t border-border pt-4" data-testid="ct-progress">
      <div>
        <h4 id="ct-progress" className="text-sm font-semibold text-foreground">Is learning happening?</h4>
        <p className="max-w-3xl text-xs text-muted-foreground">
          Per learner: tickets received and closed in the rule’s categories since they started learning, week by week, and their skill there now. A coaching signal, in name order — not a ranking.
        </p>
      </div>
      {rules.length === 0 ? (
        <p className="text-xs text-muted-foreground/75">No learners yet.</p>
      ) : rules.map((rule) => (
        <div key={rule.id} className="space-y-2" data-testid={`ct-progress-${rule.id}`}>
          <h5 className="text-xs font-medium text-foreground">
            {rule.label}
            <span className="ml-1.5 font-normal text-muted-foreground">{MODE_WORDS[rule.mode]?.label || 'Off'} · {endWords(rule.end)}</span>
          </h5>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-xs">
              <thead>
                <tr className="text-left text-muted-foreground">
                  <th className="py-1 pr-3 font-medium">Learner</th>
                  <th className="py-1 pr-3 font-medium">Skill now</th>
                  <th className="py-1 pr-3 text-right font-medium">Received</th>
                  <th className="py-1 pr-3 text-right font-medium">Closed</th>
                  {weeks.map((w) => (
                    <th key={w} className="py-1 pr-2 text-right font-medium tabular-nums" title={`Week of ${shortDate(w)}: received / closed`}>{shortDate(w)}</th>
                  ))}
                  <th className="py-1 font-medium">Status</th>
                </tr>
                <tr className="border-b border-border text-muted-foreground">
                  <td colSpan={4} />
                  <td colSpan={weeks.length} className="pb-1 pr-2 text-right text-xs font-normal text-muted-foreground">received / closed</td>
                  <td />
                </tr>
              </thead>
              <tbody>
                {rule.learners.map((l) => {
                  const weekly = weeks.map((w, i) => l.categories.reduce((acc, c) => ({
                    received: acc.received + (c.weekly?.[i]?.received || 0),
                    closed: acc.closed + (c.weekly?.[i]?.closed || 0),
                  }), { received: 0, closed: 0 }));
                  const received = l.categories.reduce((n, c) => n + c.received, 0);
                  // null = closed tickets could not be read just now (never shown as 0).
                  const closed = l.categories.some((c) => c.closed === null) ? null : l.categories.reduce((n, c) => n + c.closed, 0);
                  const picksLine = [
                    l.picks?.live ? `${plural(l.picks.live, 'training ticket')} given, ${l.picks.held || 0} still with them` : '',
                    l.picks?.shadow ? `${l.picks.shadow} in Shadow (would have)` : '',
                  ].filter(Boolean).join(' · ');
                  return (
                    <tr key={l.techId} className="border-b border-border/60 align-top" data-testid={`ct-learner-${rule.id}-${l.techId}`}>
                      <td className="py-1 pr-3 text-foreground">
                        {l.name}
                        <span className="block text-muted-foreground">{l.since ? `since ${shortDate(l.since)}` : ''}{l.active ? '' : ' · not active'}</span>
                      </td>
                      <td className="py-1 pr-3 text-foreground/85">
                        {l.categories.map((c) => (
                          <span key={c.categoryId} className="block">
                            {l.categories.length > 1 ? <span className="text-muted-foreground">{c.name}: </span> : null}
                            {c.skill ? (
                              <span title={c.skill.changedAt ? `Last changed ${formatDateTimeInTimezone(c.skill.changedAt, workspaceTimezone)}` : undefined}>
                                {c.skill.level}
                                <span className="text-muted-foreground">
                                  {c.skill.inSubcategory && c.skill.subcategory ? ` in ${c.skill.subcategory}` : ''}
                                  {c.skill.changedAt ? `, since ${shortDate(c.skill.changedAt)}` : ''}
                                  {c.skill.auto ? ' (learned)' : ' (set by a person)'}
                                </span>
                              </span>
                            ) : <span className="text-muted-foreground">no skill yet</span>}
                          </span>
                        ))}
                      </td>
                      <td className="py-1 pr-3 text-right tabular-nums text-foreground/85">{received}</td>
                      <td className="py-1 pr-3 text-right tabular-nums text-foreground/85">{closed === null ? <span title="Could not be read just now">—</span> : closed}</td>
                      {weekly.map((w, i) => (
                        <td key={weeks[i]} className="py-1 pr-2 text-right tabular-nums text-muted-foreground" aria-label={`Week of ${shortDate(weeks[i])}: ${w.received} received, ${w.closed} closed`}>
                          {w.received || w.closed ? <><span className="text-foreground/85">{w.received}</span>/{w.closed}</> : '·'}
                        </td>
                      ))}
                      <td className="py-1 text-foreground/85">
                        {l.finished ? 'Finished' : 'Learning'}
                        <span className="block text-muted-foreground">
                          {l.finished ? l.categories.map((c) => c.finished).filter(Boolean)[0] : rule.end?.kind === 'closed' ? `${l.closedWhileLearning ?? '—'} of ${rule.end.count} closed` : endWords(rule.end)}
                        </span>
                        {picksLine ? <span className="block text-muted-foreground">{picksLine}</span> : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted-foreground">Weeks start Monday; each cell is received / closed. Received counts every ticket the learner was given in these categories, by anyone; closed counts what the skills learner counts.</p>
        </div>
      ))}
    </section>
  );
}
