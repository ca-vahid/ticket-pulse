import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ArrowDown, ArrowUp, ChevronRight, Trash2,
} from 'lucide-react';
import { urgentResponseAPI } from '../../../services/api';
import FancySelect from '../../common/FancySelect';
import { Switch } from '../../ui';
import { StatusDot } from '../../onboarding/onboardingUi';
import { CARD_CLASS, NumberStepper, PeopleChecklist, TechPerson, TextButton, techOptions } from './urgentResponseUi';
import {
  MAX_COORDINATORS, NUMBER_LIMITS, PICK_STEPS, PRIORITY_LABEL, RULE_STEPS, audienceWords, changeFieldLabel, changeValueLabel, coordinatorsDirty, diffPatch,
  fmtWhen, invalidFields, listOf, pickCoordinators, pickRules, previewSentence, rulesInPlainWords, setPriorityEverywhere, sharedPriorities, stepsDiffer, togglePriority,
  validateRules,
} from './urgentResponseFormat';

/**
 * Rules (QA 12-18 #2): the page reads top to bottom as a few plain questions.
 * Each has a short title, one line of help, its controls, and a "What this
 * means" line; a step's On/Off switch sits in its header and folds the step
 * to one line when off. "In plain words" (sticky on wide screens, on top on
 * narrow ones) reads the whole form back from the same draft. One Save sends
 * only what changed; every change is recorded server-side and listed at the
 * bottom (who, when, before → after).
 */

function Radio({ name, value, current, onChange, children }) {
  return (
    <label className="flex cursor-pointer items-start gap-2.5 py-1 text-sm text-foreground/85">
      <input type="radio" name={name} value={value} checked={current === value} onChange={() => onChange(value)} className="mt-0.5 h-4 w-4 shrink-0 accent-[hsl(var(--primary))]" />
      <span className="min-w-0">{children}</span>
    </label>
  );
}

/**
 * One question. `toggle` = { checked, onChange, label } puts the step's switch
 * in the header, with its state in words; off folds the body to `offLine`.
 */
function Question({ n, title, help = null, toggle = null, collapsed = false, holdOpen = false, offLine = null, meaning = null, testId = undefined, children = null }) {
  const titleId = useId();
  const folded = (toggle && !toggle.checked) || collapsed;
  // Review round 2: a folded section that holds a number Save refuses stays open, so the number can be fixed.
  const off = folded && !holdOpen;
  return (
    <section aria-labelledby={titleId} data-testid={testId} className="px-4 py-5 sm:px-6">
      <div className="flex gap-3">
        <span aria-hidden="true" className="w-4 shrink-0 text-sm font-semibold leading-6 tabular-nums text-muted-foreground/75">{n}</span>
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-4">
            <h3 id={titleId} className="min-w-0 text-[15px] font-semibold leading-6 text-foreground">{title}</h3>
            {toggle && (
              <label className="flex shrink-0 cursor-pointer items-center gap-2 pt-0.5 text-sm">
                <span className={toggle.checked ? 'font-medium text-foreground' : 'text-muted-foreground'}>{toggle.checked ? 'On' : 'Off'}</span>
                <Switch checked={toggle.checked} onCheckedChange={toggle.onChange} aria-label={toggle.label} />
              </label>
            )}
          </div>
          {help && <p className="mt-0.5 text-sm text-muted-foreground">{help}</p>}
          {off ? (
            <p className="mt-2 text-sm text-muted-foreground" data-testid={testId ? `${testId}-off` : undefined}>{offLine}</p>
          ) : (
            <>
              {folded && (
                <p className="mt-2 text-sm text-amber-700 dark:text-amber-300" data-testid={testId ? `${testId}-held-open` : undefined}>
                  {offLine} A number here still needs fixing before you can save.
                </p>
              )}
              {children && <div className="mt-4 space-y-4">{children}</div>}
              {!folded && meaning && (
                <p className="mt-3 border-l-2 border-primary/40 pl-3 text-sm text-foreground/85">
                  <span className="sr-only">What this means: </span>{meaning}
                </p>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  );
}

/** A number in words on the left, the − / + field and its unit on the right. */
function NumberRow({ label, hint = null, testId = undefined, bad = [], ...stepper }) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2" data-testid={testId}>
      <div className="min-w-0 flex-1 basis-56">
        <label htmlFor={id} className="text-sm font-medium text-foreground">{label}</label>
        {hint && <p id={hintId} className="text-xs text-muted-foreground">{hint}</p>}
      </div>
      <NumberStepper id={id} label={label} describedBy={hintId} invalid={bad.includes(stepper.field)} {...stepper} />
    </div>
  );
}

/** A setting that is on or off: words on the left, its switch on the right (QA 12-21). */
function SwitchRow({ label, hint = null, checked, onChange, testId = undefined }) {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-x-6 gap-y-2" data-testid={testId}>
      <div className="min-w-0 flex-1">
        <span id={id} className="text-sm font-medium text-foreground">{label}</span>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
      <Switch checked={checked} onCheckedChange={onChange} aria-labelledby={id} className="mt-0.5 shrink-0" />
    </div>
  );
}

/** A checkbox that can show "some" (the steps differ). */
function MixedCheckbox({ checked, onChange, label }) {
  const ref = useRef(null);
  useEffect(() => { if (ref.current) ref.current.indeterminate = checked === 'mixed'; }, [checked]);
  return (
    <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-medium text-foreground">
      <input ref={ref} type="checkbox" checked={checked === true} onChange={(e) => onChange(e.target.checked)} className="h-4 w-4 accent-[hsl(var(--primary))]" />
      {label}
      {checked === 'mixed' && <span className="text-xs font-normal text-muted-foreground">(some steps)</span>}
    </label>
  );
}

/** Question 1: the priorities for the whole rule, with "Adjust per step" for the exceptions. */
function PriorityPicker({ draft, set }) {
  const listId = useId();
  const shared = sharedPriorities(draft);
  const differ = stepsDiffer(draft);
  const [open, setOpen] = useState(differ);
  // A step that is on but has nothing ticked is only fixable here, so it opens.
  const mustShow = RULE_STEPS.some(({ key }) => draft[`${key}Enabled`] && !draft[`${key}Priorities`].length);
  const showSteps = open || mustShow;
  return (
    <>
      <fieldset>
        <legend className="sr-only">Priorities that count as urgent, for every step</legend>
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          {[4, 3].map((p) => (
            <MixedCheckbox key={p} label={PRIORITY_LABEL[p]} checked={shared[p]} onChange={(on) => set(setPriorityEverywhere(draft, p, on))} />
          ))}
        </div>
      </fieldset>
      <div>
        <button
          type="button"
          aria-expanded={showSteps}
          aria-controls={listId}
          disabled={mustShow}
          onClick={() => setOpen((o) => !o)}
          className="tp-focus-ring -ml-1 inline-flex items-center gap-1 rounded px-1 py-0.5 text-sm font-medium text-primary hover:underline disabled:cursor-default disabled:no-underline"
        >
          <ChevronRight className={`h-4 w-4 transition-transform duration-200 motion-off:transition-none ${showSteps ? 'rotate-90' : ''}`} aria-hidden="true" />
          Adjust per step
        </button>
        {showSteps && (
          <div id={listId} className="mt-2 divide-y divide-border border-y border-border" data-testid="urgent-priorities-per-step">
            {RULE_STEPS.map(({ key, label }) => {
              const list = draft[`${key}Priorities`];
              const on = draft[`${key}Enabled`];
              const headId = `${listId}-${key}`;
              return (
                <div key={key} role="group" aria-labelledby={headId} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2">
                  <span id={headId} className={`text-sm ${on ? 'text-foreground/85' : 'text-muted-foreground'}`}>
                    {label}{!on && <span className="text-muted-foreground"> (off)</span>}
                  </span>
                  <span className="flex gap-5">
                    {[4, 3].map((p) => (
                      <label key={p} className="inline-flex cursor-pointer items-center gap-1.5 text-sm text-foreground/85">
                        <input
                          type="checkbox"
                          checked={list.includes(p)}
                          onChange={(e) => set({ [`${key}Priorities`]: togglePriority(list, p, e.target.checked) })}
                          aria-label={`${label}: applies to ${PRIORITY_LABEL[p]}`}
                          className="h-4 w-4 accent-[hsl(var(--primary))]"
                        />
                        {PRIORITY_LABEL[p]}
                      </label>
                    ))}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}

const iconButton = 'tp-focus-ring rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30';

/**
 * The workspace coordinators (QA 10-15): up to three people, top to bottom,
 * and how they are used — written as two sentences. Same list look as the
 * on-call order: a number, the person, move up / down, remove.
 */
function CoordinatorsEditor({ value, onChange, technicians, techById }) {
  const ids = value.technicianIds;
  const person = (id) => techById.get(id) || { id, name: `Person ${id}` };
  const addable = technicians.filter((t) => t.isActive !== false && !ids.includes(t.id));
  const setIds = (next) => onChange({ ...value, technicianIds: next });
  const move = (i, d) => {
    const next = [...ids];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    setIds(next);
  };

  return (
    <div className="grid gap-1.5" data-testid="workspace-coordinators">
      <span className="text-sm font-medium text-foreground">Coordinators</span>
      <span className="text-xs text-muted-foreground">Used when the ticket’s group has no coordinator of its own. Most workspaces only need this.</span>
      {!ids.length && <p className="text-sm text-muted-foreground">Nobody yet: the ticket stays with its last owner.</p>}
      {ids.length > 0 && (
        <ol className="divide-y divide-border" aria-label="Coordinators, in order">
          {ids.map((id, i) => {
            const p = person(id);
            return (
              <li key={id} className="flex items-center gap-2 py-1.5">
                <span className="w-5 shrink-0 text-right text-xs tabular-nums text-muted-foreground">{i + 1}</span>
                <TechPerson person={p} techById={techById} sub={p.isActive === false ? 'Inactive' : null} className="min-w-0 flex-1" />
                <span className="flex shrink-0 items-center gap-0.5">
                  <button type="button" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move ${p.name} up`} className={iconButton}><ArrowUp className="h-4 w-4" aria-hidden="true" /></button>
                  <button type="button" disabled={i === ids.length - 1} onClick={() => move(i, 1)} aria-label={`Move ${p.name} down`} className={iconButton}><ArrowDown className="h-4 w-4" aria-hidden="true" /></button>
                  <button type="button" onClick={() => setIds(ids.filter((x) => x !== id))} aria-label={`Remove ${p.name}`} className={`${iconButton} hover:text-red-600 dark:hover:text-red-300`}><Trash2 className="h-4 w-4" aria-hidden="true" /></button>
                </span>
              </li>
            );
          })}
        </ol>
      )}
      {ids.length < MAX_COORDINATORS ? (
        addable.length > 0 && (
          <div className="sm:max-w-xs">
            <FancySelect value="" onChange={(v) => { if (v) setIds([...ids, Number(v)]); }} options={techOptions(addable)} placeholder="Add a coordinator" aria-label="Add a coordinator" />
          </div>
        )
      ) : <p className="text-xs text-muted-foreground">Three is the most. Remove one to add someone else.</p>}
      <fieldset className="mt-1">
        <legend className="text-xs text-muted-foreground">When a ticket reaches them</legend>
        <Radio name="coordinators-mode" value="first_available" current={value.mode} onChange={(mode) => onChange({ ...value, mode })}>
          Give it to the first one who is working (by the order above)
        </Radio>
        <Radio name="coordinators-mode" value="all" current={value.mode} onChange={(mode) => onChange({ ...value, mode })}>
          Alert all of them at once; the first one who is working owns it
        </Radio>
        <p className="text-xs text-muted-foreground">If none of them is working, the first one still gets it.</p>
      </fieldset>
    </div>
  );
}

/**
 * QA 10-26 #5: the coordinators were picked but never stored (no save reached
 * the server). Right under the list: "not saved yet" with its own Save while
 * the list is changed, and who saved it last once it is stored — so a list on
 * screen is never mistaken for a saved one.
 */
function CoordinatorsSaveState({ dirty, saving, canSave, onSave, info, timezone = null }) {
  if (dirty) {
    return (
      <p className="flex flex-wrap items-center gap-x-1 text-xs text-amber-700 dark:text-amber-300" role="status" data-testid="coordinators-unsaved">
        Coordinators not saved yet.
        <TextButton onClick={onSave} disabled={saving || !canSave} className="text-xs">{saving ? 'Saving…' : 'Save now'}</TextButton>
      </p>
    );
  }
  if (!info?.saved || !info?.updatedAt) return null;
  return (
    <p className="text-xs text-muted-foreground" data-testid="coordinators-saved">
      Saved{info.updatedBy ? ` by ${info.updatedBy}` : ''} on {fmtWhen(info.updatedAt, timezone)}.
    </p>
  );
}

/** A person in the group list: their name, marked when they are no longer active. */
const personName = (p) => (p ? `${p.name}${p.isActive === false ? ' (inactive)' : ''}` : null);

/**
 * Read-only: the groups that have their own coordinator, set in Settings →
 * Groups. "Service Desk — Priya Nair (backup Sam Okafor)".
 */
function GroupCoordinatorList({ items = [] }) {
  const list = Array.isArray(items) ? items.filter((g) => g?.coordinator || g?.backup) : [];
  return (
    <div className="border-t border-border pt-3" data-testid="group-coordinators">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-sm font-medium text-foreground">Group coordinators (optional)</span>
        <a href="/settings#groups" className="tp-focus-ring rounded text-xs font-medium text-primary hover:underline">Set them in Groups</a>
      </div>
      {list.length ? (
        <ul className="mt-1 space-y-0.5 text-sm text-foreground/85">
          {list.map((g) => (
            <li key={g.groupId} className="min-w-0">
              <span className="text-foreground">{g.groupName}</span>
              {g.groupActive === false && <span className="text-muted-foreground"> (inactive group)</span>}
              <span className="text-muted-foreground"> — </span>
              {personName(g.coordinator) || 'no coordinator'}
              {g.backup && <span className="text-muted-foreground"> (backup {personName(g.backup)})</span>}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-1 text-xs text-muted-foreground">No group has its own coordinator, so the coordinators above are used for every ticket.</p>
      )}
    </div>
  );
}

const MODE_NOTE = {
  off: 'The mode is Off: none of this runs yet.',
  observe: 'The mode is Shadow: all of this is worked out and logged, but no ticket moves and nobody is told.',
};

/** "In plain words": the whole form read back, then the estimate from past tickets. */
function PlainWords({ words, mode, preview, problems }) {
  return (
    <div className="rounded-xl border border-border bg-card p-4 shadow-subtle sm:p-5">
      <h2 id="urgent-plain-words-title" className="text-sm font-semibold text-foreground">In plain words</h2>
      {MODE_NOTE[mode] && <p className="mt-1 text-xs text-muted-foreground">{MODE_NOTE[mode]}</p>}
      <div className="mt-3 space-y-2 text-sm leading-relaxed text-foreground/85" data-testid="urgent-plain-words">
        {words.sentences.map((text) => <p key={text}>{text}</p>)}
      </div>
      <div className="mt-4 border-t border-border pt-3" data-testid="urgent-preview">
        <StatusDot tone="amber" label="Estimate" className="text-xs font-medium" />
        <p className="mt-1 text-sm text-foreground/85" aria-live="polite">
          {preview.state === 'blocked' && `Fix the ${problems === 1 ? 'point' : 'points'} below to see what these settings would have done.`}
          {preview.state === 'error' && 'The estimate could not be worked out just now.'}
          {preview.state === 'loading' && !preview.data && 'Working it out…'}
          {(preview.state === 'ok' || (preview.state === 'loading' && preview.data)) && previewSentence(preview.data)}
        </p>
        <p className="mt-0.5 text-xs text-muted-foreground">
          Replayed from past tickets{preview.data?.inScopeTickets != null && preview.state !== 'blocked' ? ` (${preview.data.inScopeTickets} in scope)` : ''}. It changes as you edit and is not a promise.
        </p>
      </div>
    </div>
  );
}

export default function RulesTab({
  settings, technicians, techById, teamsEnabled, onCall = null, timezone = null,
  changesKey = 0, previewDelayMs = 600, onSaved, onOpenOnCall = null, groupCoordinators = [], workspaceCoordinators = null,
}) {
  const saved = useMemo(() => pickRules(settings), [settings]);
  const [draft, setDraft] = useState(saved);
  // The workspace coordinators are their own setting (PUT /coordinators), saved by the same Save.
  const [coordSaved, setCoordSaved] = useState(() => pickCoordinators(workspaceCoordinators, settings));
  const [coordDraft, setCoordDraft] = useState(coordSaved);
  // Who saved the list last, and when (QA 10-26 #5: a list on screen is not proof it was stored).
  const [coordInfo, setCoordInfo] = useState(() => workspaceCoordinators || null);
  const [status, setStatus] = useState(null);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState({ state: 'idle', data: null });
  const [changes, setChanges] = useState(null);
  const previewRun = useRef(0);
  const rootRef = useRef(null);

  const set = (patch) => { setDraft((d) => ({ ...d, ...patch })); setStatus(null); };
  const setCoordinators = (next) => { setCoordDraft(next); setStatus(null); };
  const problems = useMemo(() => validateRules(draft), [draft]);
  const patch = useMemo(() => diffPatch(draft, saved), [draft, saved]);
  const coordDirty = coordinatorsDirty(coordDraft, coordSaved);
  const dirty = Object.keys(patch).length > 0 || coordDirty;
  const words = useMemo(() => rulesInPlainWords(draft, { techById, teamsEnabled }), [draft, techById, teamsEnabled]);
  const audience = audienceWords(draft, techById);

  const active = useMemo(() => technicians.filter((t) => t.isActive !== false), [technicians]);
  // A person already chosen stays in the list even after being made inactive.
  const personOptions = (currentId, emptyLabel) => [
    { value: '', label: emptyLabel },
    ...techOptions(technicians.filter((t) => t.isActive !== false || t.id === currentId)),
  ];
  const namedPeople = useMemo(
    () => technicians.filter((t) => t.isActive !== false || draft.notifyTechnicianIds.includes(t.id)),
    [technicians, draft.notifyTechnicianIds],
  );

  // The estimate follows the draft, a moment after the last change.
  const draftKey = JSON.stringify(draft);
  useEffect(() => {
    if (problems.length) { setPreview({ state: 'blocked', data: null }); return undefined; }
    const run = ++previewRun.current;
    setPreview((p) => ({ ...p, state: 'loading' }));
    const timer = setTimeout(() => {
      urgentResponseAPI.preview(JSON.parse(draftKey))
        .then((res) => { if (previewRun.current === run) setPreview({ state: 'ok', data: res?.data || null }); })
        .catch(() => { if (previewRun.current === run) setPreview({ state: 'error', data: null }); });
    }, previewDelayMs);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey, previewDelayMs]);

  useEffect(() => {
    let alive = true;
    urgentResponseAPI.getChanges(50)
      .then((res) => { if (alive) setChanges(listOf(res?.data)); })
      .catch(() => { if (alive) setChanges([]); });
    return () => { alive = false; };
  }, [changesKey]);

  // QA 10-26 #5: changes that only live on screen are lost when the page is
  // left; the browser asks first while anything here is unsaved.
  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  // A fresh load of the saved list (the panel reloaded) shows it, unless the list is being edited.
  const savedCoordKey = JSON.stringify(workspaceCoordinators ? pickCoordinators(workspaceCoordinators, settings) : null);
  useEffect(() => {
    if (!workspaceCoordinators) return;
    const next = pickCoordinators(workspaceCoordinators, settings);
    setCoordInfo(workspaceCoordinators);
    if (!coordinatorsDirty(coordSaved, next)) return;
    if (!coordinatorsDirty(coordDraft, coordSaved)) setCoordDraft(next);
    setCoordSaved(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedCoordKey]);

  /**
   * One Save, two independent stores (the coordinators list and the rules).
   * QA 10-26 #5: each is saved on its own — the coordinators first — so a
   * refused rules change never keeps the coordinators from being stored, and
   * the message says exactly which part did not save.
   */
  const save = async () => {
    setSaving(true);
    setStatus(null);
    let n = 0;
    const failed = [];
    let coordinators = null;
    if (coordDirty) {
      try {
        const res = await urgentResponseAPI.updateCoordinators({ technicianIds: coordDraft.technicianIds, mode: coordDraft.mode });
        const list = res?.data?.technicianIds ? pickCoordinators(res.data) : coordDraft;
        setCoordSaved(list);
        setCoordDraft(list);
        // Who and when ride along, so the panel's copy (and the "Saved by" line) stay current.
        coordinators = { ...list, updatedBy: res?.data?.updatedBy ?? null, updatedAt: res?.data?.updatedAt ?? null };
        setCoordInfo({ ...coordinators, saved: true });
        if (res?.data?.changed !== false) n += 1;
      } catch (err) {
        failed.push(`Coordinators not saved: ${err?.message || 'could not save'}`);
      }
    }
    let savedSettings = null;
    if (Object.keys(patch).length) {
      try {
        const res = await urgentResponseAPI.updateSettings(patch);
        const next = res?.data?.settings ? pickRules(res.data.settings) : draft;
        setDraft(next);
        n += res?.data?.changes?.length || 0;
        savedSettings = res?.data?.settings || patch;
      } catch (err) {
        failed.push(`${coordinators ? 'The coordinators were saved; the rules were not' : 'Rules not saved'}: ${err?.message || 'could not save'}`);
      }
    }
    if (failed.length) setStatus({ ok: false, text: failed.join(' · ') });
    else setStatus({ ok: true, text: n ? `Saved. ${n} ${n === 1 ? 'change' : 'changes'} recorded below.` : 'Saved.' });
    if (coordinators) onSaved?.(savedSettings || {}, { coordinators });
    else if (savedSettings) onSaved?.(savedSettings);
    setSaving(false);
  };

  const onCallNow = onCall?.current?.technician || null;
  const clockOn = draft.clockEnabled && draft.clockPriorities.length > 0;
  const badFields = useMemo(() => invalidFields(draft), [draft]);
  // Review round 2: Save is refused: take the person to the first thing to fix (its section is held open).
  const showWhatToFix = () => {
    const root = rootRef.current;
    const target = (badFields[0] && root?.querySelector(`[data-field="${badFields[0]}"]`)) || root?.querySelector('[data-testid="urgent-rule-problems"]');
    if (!target) return;
    target.scrollIntoView?.({ block: 'center' });
    target.focus?.();
  };
  const anyStepOn = RULE_STEPS.some(({ key }) => draft[`${key}Enabled`] && draft[`${key}Priorities`].length > 0);

  return (
    <div ref={rootRef} className="max-w-[76rem] space-y-5">
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_18rem] xl:grid-cols-[minmax(0,1fr)_22rem]">
        {/* First in the page order (top block on narrow screens); the right-hand column on wide ones. */}
        <aside aria-labelledby="urgent-plain-words-title" className="lg:sticky lg:top-4 lg:order-2">
          <PlainWords words={words} mode={settings?.mode || 'off'} preview={preview} problems={problems.length} />
        </aside>

        <div className="min-w-0 divide-y divide-border rounded-xl border border-border bg-card shadow-subtle lg:order-1" data-testid="urgent-rules-questions">
          <Question n={1} title="Which tickets count as urgent?" help="Every step below acts on these priorities, unless you set a step differently." meaning={words.priorities} testId="urgent-q-priorities">
            <PriorityPicker draft={draft} set={set} />
          </Question>

          {/* Review round 1: these two numbers drive every step (raise and clock too), so
              they are their own question and stay visible whenever any step is on. */}
          <Question
            n={2}
            title="Who counts as at work?"
            help="Used by every step below: who is away, who can take a ticket over."
            collapsed={!anyStepOn}
            holdOpen={badFields.some((k) => k === 'assignGraceMinutes' || k === 'assignMinShiftLeftMinutes')}
            offLine="Not used: every step is off."
            meaning={words.atWork}
            testId="urgent-q-at-work"
          >
            <NumberRow
              label="Counts as at work if their shift starts within"
              hint="0 means at work right now."
              value={draft.assignGraceMinutes}
              onChange={(v) => set({ assignGraceMinutes: v })}
              field="assignGraceMinutes"
              bad={badFields}
              {...NUMBER_LIMITS.assignGraceMinutes}
            />
            <NumberRow
              label="Has at least this much of their shift left"
              hint="Needed by a new owner, when assigning and when a ticket becomes urgent. 0 turns this check off."
              value={draft.assignMinShiftLeftMinutes}
              onChange={(v) => set({ assignMinShiftLeftMinutes: v })}
              field="assignMinShiftLeftMinutes"
              bad={badFields}
              testId="urgent-min-shift-left"
              {...NUMBER_LIMITS.assignMinShiftLeftMinutes}
            />
          </Question>

          <Question
            n={3}
            title="Who can be given an urgent ticket?"
            help="When an urgent ticket is assigned and the pick is away, the best person at work gets it instead."
            toggle={{ checked: draft.assignEnabled, onChange: (v) => set({ assignEnabled: v }), label: `${RULE_STEPS[0].label}: on or off` }}
            offLine="Off: urgent tickets are assigned as usual, even to someone who is away."
            meaning={words.assign}
            testId="urgent-q-assign"
          />

          <Question n={4} title="What if nobody is at work?" help="When there is no one at work to give the ticket to, in any of the steps." meaning={words.nobody} testId="urgent-q-nobody">
            <fieldset>
              <legend className="sr-only">What happens when nobody is at work</legend>
              <Radio name="nobody-mode" value="hold" current={draft.nobodyMode} onChange={(v) => set({ nobodyMode: v })}>
                Leave it with its owner and tell one person
                <span className="block text-xs text-muted-foreground">It is checked again every minute until someone is at work.</span>
              </Radio>
              <Radio name="nobody-mode" value="on_call" current={draft.nobodyMode} onChange={(v) => set({ nobodyMode: v })}>
                Give it to the on-call person and text them
              </Radio>
            </fieldset>
            {draft.nobodyMode === 'on_call' && (
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 pl-6 text-xs text-muted-foreground">
                {onCallNow ? <>On call now: <TechPerson person={onCallNow} techById={techById} size="h-5 w-5" /></> : 'Nobody is on call yet.'}
                {onOpenOnCall && <TextButton onClick={onOpenOnCall} className="!text-xs">Open the On-call tab</TextButton>}
              </p>
            )}
            <div className="grid gap-1.5 sm:max-w-sm">
              <span className="text-sm font-medium text-foreground">Person told</span>
              <span className="text-xs text-muted-foreground">
                {draft.nobodyMode === 'on_call' ? 'Also told when the on-call person is on leave with no cover.' : 'They are told; the ticket stays where it is.'}
              </span>
              <FancySelect
                value={draft.nobodyContactTechnicianId ? String(draft.nobodyContactTechnicianId) : ''}
                onChange={(v) => set({ nobodyContactTechnicianId: v ? Number(v) : null })}
                options={personOptions(draft.nobodyContactTechnicianId, 'Nobody')}
                aria-label="Person told when nobody is at work"
              />
            </div>
            <SwitchRow
              label="Page on-call automatically for tickets the AI rates Urgent after hours"
              hint="The after-hours contacts are paged once (as the requester's button does) and the ticket goes to the on-call person. Shadow only records it."
              checked={draft.afterHoursAutoPage}
              onChange={(v) => set({ afterHoursAutoPage: v })}
              testId="urgent-after-hours-auto-page"
            />
          </Question>

          <Question
            n={5}
            title="What if the owner is away when it becomes urgent?"
            help="A ticket that is raised to urgent moves to someone at work right away."
            toggle={{ checked: draft.raiseEnabled, onChange: (v) => set({ raiseEnabled: v }), label: `${RULE_STEPS[1].label}: on or off` }}
            offLine="Off: a ticket that becomes urgent stays with its owner, even if they are away."
            meaning={words.raise}
            testId="urgent-q-raise"
          >
            <fieldset>
              <legend className="text-sm font-medium text-foreground">If a person picked that owner themselves</legend>
              <p className="text-xs text-muted-foreground">Not the AI or a workflow: someone chose them by hand.</p>
              <div className="mt-1">
                <Radio name="raise-manual" value="notify" current={draft.raiseManualAction} onChange={(v) => set({ raiseManualAction: v })}>Leave it with them and tell {audience.who}</Radio>
                <Radio name="raise-manual" value="move" current={draft.raiseManualAction} onChange={(v) => set({ raiseManualAction: v })}>Move it anyway</Radio>
              </div>
            </fieldset>
          </Question>

          <Question
            n={6}
            title="What if nobody touches it?"
            help="Only business minutes count. Any reply, note or change by an agent stops the clock; nothing the requester does counts."
            toggle={{ checked: draft.clockEnabled, onChange: (v) => set({ clockEnabled: v }), label: `${RULE_STEPS[2].label}: on or off` }}
            offLine="Off: nobody is chased about an untouched urgent ticket, and it never moves on its own."
            meaning={words.clock}
            testId="urgent-q-clock"
            holdOpen={badFields.some((k) => k === 'clockNotifyMinutes' || k === 'clockMoveMinutes')}
          >
            <NumberRow
              label={`Tell ${audience.who} after`}
              value={draft.clockNotifyMinutes}
              onChange={(v) => set({ clockNotifyMinutes: v })}
              field="clockNotifyMinutes"
              bad={badFields}
              {...NUMBER_LIMITS.clockNotifyMinutes}
            />
            <NumberRow
              label="Move it to someone at work after"
              hint="It may move before the team is told. The team is told once per ticket, counted from when it first became untouched."
              value={draft.clockMoveMinutes}
              onChange={(v) => set({ clockMoveMinutes: v })}
              field="clockMoveMinutes"
              bad={badFields}
              {...NUMBER_LIMITS.clockMoveMinutes}
            />
            <SwitchRow
              label={'“I’m on it” stops the clock'}
              hint="The person it is with can press it on the ticket page or in the alert (e-mail, Teams, text). Nobody else is told."
              checked={draft.ackEnabled}
              onChange={(v) => set({ ackEnabled: v })}
              testId="urgent-ack-enabled"
            />
            <SwitchRow
              label="Owner viewing counts"
              hint="When the person it is with has the ticket open and in front of them for a minute, the clock waits 30 minutes. It lapses unless they act. Never for anyone else."
              checked={draft.ownerViewAcks}
              onChange={(v) => set({ ownerViewAcks: v })}
              testId="urgent-owner-view-acks"
            />
          </Question>

          <Question
            n={7}
            title="What if it keeps moving?"
            help={clockOn ? 'So a ticket is not passed around for ever.' : 'Only used while “What if nobody touches it?” is on.'}
            meaning={clockOn ? words.moves : null}
            testId="urgent-q-moves"
          >
            <NumberRow
              label="Most moves before the coordinator"
              hint="The coordinator is the ticket’s group coordinator if that group has one at work, else one of the coordinators below."
              value={draft.maxMoves}
              onChange={(v) => set({ maxMoves: v })}
              field="maxMoves"
              bad={badFields}
              unit={draft.maxMoves === 1 ? 'move' : 'moves'}
              step={1}
              {...NUMBER_LIMITS.maxMoves}
            />
            <CoordinatorsEditor value={coordDraft} onChange={setCoordinators} technicians={technicians} techById={techById} />
            <CoordinatorsSaveState dirty={coordDirty} saving={saving} canSave={problems.length === 0} onSave={save} info={coordInfo} timezone={timezone} />
            <GroupCoordinatorList items={groupCoordinators} />
          </Question>

          <Question n={8} title="Who is told, and how?" help="Used by every step that tells people. The requester is never told that a ticket moved." meaning={words.told} testId="urgent-q-told">
            <fieldset>
              <legend className="text-sm font-medium text-foreground">Who</legend>
              <div className="mt-1">
                <Radio name="notify-audience" value="on_shift" current={draft.notifyAudience} onChange={(v) => set({ notifyAudience: v })}>Everyone at work</Radio>
                <Radio name="notify-audience" value="group" current={draft.notifyAudience} onChange={(v) => set({ notifyAudience: v })}>The ticket’s group</Radio>
                <Radio name="notify-audience" value="named" current={draft.notifyAudience} onChange={(v) => set({ notifyAudience: v })}>Named people</Radio>
              </div>
            </fieldset>
            {draft.notifyAudience === 'named' && (
              <div className="pl-6">
                <PeopleChecklist people={namedPeople} selectedIds={draft.notifyTechnicianIds} onChange={(ids) => set({ notifyTechnicianIds: ids })} legend="Named people" />
              </div>
            )}
            <fieldset>
              <legend className="text-sm font-medium text-foreground">How</legend>
              <div className="mt-1 flex flex-wrap items-start gap-x-6 gap-y-1 text-sm text-foreground/85">
                <label className={`inline-flex items-center gap-2 ${teamsEnabled ? 'cursor-pointer' : 'text-muted-foreground'}`}>
                  <input
                    type="checkbox"
                    checked={teamsEnabled && draft.notifyChannels.includes('teams')}
                    disabled={!teamsEnabled}
                    onChange={(e) => set({ notifyChannels: ['teams', 'email'].filter((c) => (c === 'teams' ? e.target.checked : draft.notifyChannels.includes(c))) })}
                    aria-describedby={teamsEnabled ? undefined : 'urgent-teams-off'}
                    className="h-4 w-4 accent-[hsl(var(--primary))]"
                  />
                  Teams
                </label>
                <label className="inline-flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={draft.notifyChannels.includes('email')}
                    onChange={(e) => set({ notifyChannels: ['teams', 'email'].filter((c) => (c === 'email' ? e.target.checked : draft.notifyChannels.includes(c))) })}
                    className="h-4 w-4 accent-[hsl(var(--primary))]"
                  />
                  E-mail
                </label>
              </div>
              {!teamsEnabled && <p id="urgent-teams-off" className="mt-1 text-xs text-muted-foreground">Teams is not available: it is switched off for this workspace.</p>}
              {!draft.notifyChannels.some((c) => c === 'email' || teamsEnabled) && (
                <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">Nothing is ticked that can be sent, so nobody will be told.</p>
              )}
            </fieldset>
          </Question>

          <section aria-label="How the next owner is picked" className="px-4 py-4 sm:px-6">
            <div className="pl-7">
              <h3 className="text-sm font-medium text-foreground">How the next owner is picked</h3>
              <p className="text-xs text-muted-foreground">Always in this order; it cannot be changed. {active.length} {active.length === 1 ? 'person' : 'people'} in this workspace can be picked.</p>
              <ol className="mt-1.5 list-decimal space-y-0.5 pl-5 text-sm text-foreground/85">
                {PICK_STEPS.map((text) => <li key={text}>{text}</li>)}
              </ol>
            </div>
          </section>
        </div>
      </div>

      {problems.length > 0 && (
        <ul role="alert" tabIndex={-1} className="space-y-1 rounded text-sm text-red-700 outline-none dark:text-red-300" data-testid="urgent-rule-problems">
          {problems.map((text) => <li key={text}>{text}</li>)}
        </ul>
      )}

      <div className="sticky bottom-20 z-10 flex flex-wrap items-center justify-end gap-3 rounded-xl border border-border bg-card/95 px-4 py-3 shadow-soft backdrop-blur lg:bottom-4">
        {status && (
          <span role="status" className={`mr-auto text-sm ${status.ok ? 'text-emerald-700 dark:text-emerald-300' : 'text-red-700 dark:text-red-300'}`}>{status.text}</span>
        )}
        {!status && dirty && problems.length === 0 && <span className="mr-auto text-sm text-muted-foreground">Unsaved changes</span>}
        {!status && problems.length > 0 && (
          <span className="mr-auto flex flex-wrap items-center gap-x-1 text-sm text-red-700 dark:text-red-300" data-testid="urgent-save-blocked">
            Can&rsquo;t save yet: {problems.length === 1 ? 'one thing' : `${problems.length} things`} to fix.
            <TextButton onClick={showWhatToFix}>Show what to fix</TextButton>
          </span>
        )}
        <button type="button" disabled={!dirty || saving} onClick={() => { setDraft(saved); setCoordDraft(coordSaved); setStatus(null); }} className="tp-focus-ring rounded-md px-3 py-1.5 text-sm text-muted-foreground hover:bg-muted disabled:opacity-40">Discard</button>
        <button type="button" disabled={!dirty || saving || problems.length > 0} onClick={save} className="tp-focus-ring rounded-md bg-primary px-3.5 py-1.5 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-40">
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>

      <section className={CARD_CLASS} aria-labelledby="urgent-changes-title">
        <h2 id="urgent-changes-title" className="text-sm font-semibold text-foreground">Changes</h2>
        <p className="mb-2 text-xs text-muted-foreground">Every change to these settings: who, when, before → after.</p>
        {changes === null ? <p className="text-sm text-muted-foreground">Loading…</p> : !changes.length ? (
          <p className="text-sm text-muted-foreground">No changes yet. These are the starting settings.</p>
        ) : (
          <ol className="divide-y divide-border" data-testid="urgent-changes">
            {changes.map((c) => (
              <li key={c.id} className="grid gap-x-3 gap-y-0.5 py-2 text-sm sm:grid-cols-[8.5rem_10rem_minmax(0,1fr)]">
                <span className="text-xs text-muted-foreground">{fmtWhen(c.createdAt, timezone)}</span>
                <span className="truncate text-xs text-foreground/85">{c.changedByName || c.changedBy || 'Unknown'}</span>
                <span className="min-w-0">
                  <span className="text-foreground">{changeFieldLabel(c.field)}</span>
                  <span className="text-muted-foreground">: {changeValueLabel(c.field, c.before, { techById })} → </span>
                  <span className="text-foreground">{changeValueLabel(c.field, c.after, { techById })}</span>
                </span>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
