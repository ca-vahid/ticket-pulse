import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronRight, Trash2 } from 'lucide-react';
import { urgentResponseAPI } from '../../../services/api';
import FancySelect from '../../common/FancySelect';
import { Switch } from '../../ui';
import { CARD_CLASS, NumberStepper, PeopleChecklist, TechAvatar, TechPerson, TextButton, techOptions } from './urgentResponseUi';
import {
  HIGH_SCOPES, MAX_COORDINATORS, PICK_STEPS, NUMBER_LIMITS, PRIORITY_LABEL, RULE_STEPS, audienceWords, changeFieldLabel, changeValueLabel, coordinatorsDirty, diffPatch,
  fmtWhen, highScope, invalidFields, listOf, pickCoordinators, pickRules, previewSentence, rulesInPlainWords, setHighScope, togglePriority, validateRules,
} from './urgentResponseFormat';

/**
 * Rules (QA 12-21 #6, the QA mockup): two cards and an estimate.
 *
 *   Basics         Applies to (Urgent always, High by one choice), what "at
 *                  work" means, and who is notified (a summary; Change opens
 *                  the chooser in place).
 *   What happens   a numbered timeline of the four steps an urgent ticket can
 *                  meet: a caption, one bold sentence, the step's switch on
 *                  the right, and its few controls in a quiet box underneath.
 *   Impact         the replay estimate as three big numbers and a short list,
 *                  in a side panel (under the cards on a phone).
 *
 * Kept from 4.4.88: one Save / Discard bar that sends only what changed,
 * plain-word validation that blocks Save, a folded step that holds a bad
 * number stays open ("Show what to fix" focuses it), steppers that announce
 * their unit, fieldsets with legends, and the plain-words sentences (now the
 * small line under each step). The payload is the same per-step fields as
 * before: the High choice maps onto assign/raise/clock priorities.
 */

const SUBTLE_BOX = 'rounded-lg bg-muted/50 px-3 py-3 sm:px-4';
const LABEL_CAPS = 'text-xs font-semibold uppercase tracking-wide text-muted-foreground';
const iconButton = 'tp-focus-ring rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30';

function Radio({ name, value, current, onChange, children }) {
  return (
    <label className="flex cursor-pointer items-start gap-2.5 py-1 text-sm text-foreground/85">
      <input type="radio" name={name} value={value} checked={current === value} onChange={() => onChange(value)} className="mt-0.5 h-4 w-4 shrink-0 accent-[hsl(var(--primary))]" />
      <span className="min-w-0">{children}</span>
    </label>
  );
}

/** Faces side by side, slightly overlapped (no pills). */
function Faces({ people = [], techById, max = 4 }) {
  const shown = people.slice(0, max);
  if (!shown.length) return null;
  return (
    <span className="inline-flex shrink-0 -space-x-1.5" aria-hidden="true">
      {shown.map((p) => (
        <span key={p.id} className="rounded-full ring-2 ring-card">
          <TechAvatar tech={techById?.get(Number(p.id)) || p} size="h-6 w-6" />
        </span>
      ))}
    </span>
  );
}

/** A Basics row: the label on the left (the fieldset's legend for screen readers), the controls on the right. */
function BasicsRow({ label, testId = undefined, children }) {
  return (
    <fieldset className="grid gap-x-6 gap-y-2 py-4 first:pt-3 last:pb-1 sm:grid-cols-[9.5rem_minmax(0,1fr)] sm:items-start" data-testid={testId}>
      <legend className="sr-only">{label}</legend>
      <span aria-hidden="true" className="text-sm font-semibold text-foreground sm:pt-2">{label}</span>
      <div className="min-w-0">{children}</div>
    </fieldset>
  );
}

/** A setting that is on or off inside a step: words on the left, the switch on the right. */
function SwitchLine({ label, hint = null, checked, onChange, testId = undefined }) {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-4" data-testid={testId}>
      <div className="min-w-0">
        <label htmlFor={id} className="cursor-pointer text-sm font-medium text-foreground">{label}</label>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} className="mt-0.5" />
    </div>
  );
}

/**
 * One step of the timeline: its number on the line, a small caption (the
 * region's name), one bold sentence and the step's switch. Off folds the
 * controls and says what is skipped, unless a number in it still has to be
 * fixed (then it stays open, with a line saying so).
 */
function Step({
  n, caption, sentence, toggle = null, offSentence = null, holdOpen = false, keepBody = false, last = false, note = null, testId = undefined, children = null,
}) {
  const captionId = useId();
  const off = Boolean(toggle && !toggle.checked);
  // `keepBody`: the controls under it serve other steps too, so they stay when this one is off.
  const hidden = off && !holdOpen && !keepBody;
  return (
    <li className="relative pb-7 pl-11 last:pb-0" data-testid={testId}>
      {!last && <span aria-hidden="true" className="absolute bottom-0 left-[0.8125rem] top-8 w-px bg-border" />}
      <span
        aria-hidden="true"
        className={`absolute left-0 top-0 flex h-7 w-7 items-center justify-center rounded-full text-xs font-semibold tabular-nums ${off ? 'bg-muted text-muted-foreground' : 'bg-foreground text-background'}`}
      >
        {n}
      </span>
      <section aria-labelledby={captionId}>
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h3 id={captionId} className="text-xs font-medium text-muted-foreground">{caption}</h3>
            <div className={`mt-0.5 text-[15px] font-semibold leading-snug ${off ? 'text-muted-foreground' : 'text-foreground'}`} data-testid={testId ? `${testId}-sentence` : undefined}>
              {off && !holdOpen ? offSentence : sentence}
            </div>
          </div>
          {toggle && (
            <Switch checked={toggle.checked} onCheckedChange={toggle.onChange} aria-label={`${caption}: on or off`} className="mt-1 shrink-0" />
          )}
        </div>
        {off && holdOpen && (
          <p className="mt-2 text-sm text-amber-700 dark:text-amber-300" data-testid={testId ? `${testId}-held-open` : undefined}>
            Off, but a number here still needs fixing before you can save.
          </p>
        )}
        {!off && note && <p className="mt-1.5 text-xs text-muted-foreground">{note}</p>}
        {!hidden && children && <div className="mt-3 space-y-3">{children}</div>}
      </section>
    </li>
  );
}

/**
 * "Adjust per step" (review of QA 12-21, the 4.4.88 matrix): Urgent and High
 * for each step, for lists the High choice cannot say (saved by an older page
 * or the API). Opens by itself when the lists are like that, and cannot close
 * while a step that is on applies to nothing.
 */
function PerStepPriorities({ draft, set, custom }) {
  const listId = useId();
  const [open, setOpen] = useState(custom);
  const mustShow = RULE_STEPS.some(({ key }) => draft[`${key}Enabled`] && !draft[`${key}Priorities`].length);
  const showSteps = open || mustShow;
  return (
    <div className="mt-1">
      <button
        type="button"
        aria-expanded={showSteps}
        aria-controls={listId}
        disabled={mustShow}
        onClick={() => setOpen((o) => !o)}
        className="tp-focus-ring -ml-1 inline-flex items-center gap-1 rounded px-1 py-0.5 text-xs font-medium text-primary hover:underline disabled:cursor-default disabled:no-underline"
      >
        <ChevronRight className={`h-3.5 w-3.5 transition-transform duration-200 motion-off:transition-none ${showSteps ? 'rotate-90' : ''}`} aria-hidden="true" />
        Adjust per step
      </button>
      {showSteps && (
        <div id={listId} className="mt-1 divide-y divide-border border-y border-border" data-testid="urgent-priorities-per-step">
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
  );
}

/** The list editor behind "Edit list": up to three people in order, move up / down, remove, add. */
function CoordinatorList({ value, onChange, technicians, techById }) {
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
    </div>
  );
}

const COORDINATOR_MODE_OPTIONS = [
  { value: 'all', label: 'alert all; first one working owns it' },
  { value: 'first_available', label: 'first one working, in list order' },
];

/**
 * QA 10-26 #5: the coordinators were picked but never stored. Right under the
 * list: "not saved yet" with its own Save while the list is changed, and who
 * saved it last once it is stored.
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

const personName = (p) => (p ? `${p.name}${p.isActive === false ? ' (inactive)' : ''}` : null);

/** Read-only: the groups that have their own coordinator, set in Settings → Groups. */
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

const n0 = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/** "Impact estimate": the replay of past tickets as three big numbers and a short list. */
function ImpactPanel({ preview, mode, problems, onOpenLog }) {
  const p = preview.data;
  const shown = p && (preview.state === 'ok' || preview.state === 'loading');
  const days = p?.days || 30;
  const big = [
    ['redirected', p?.assign?.redirected],
    ['moved', p?.raise?.moved],
    ['to coordinator', p?.clock?.coordinator],
  ];
  const rows = [
    ['Team notices', p?.clock?.teamTold],
    ['Owner-away notices', p?.raise?.told],
    ['Left for review', p?.assign?.held],
    ['Clock moves', p?.clock?.moved],
  ];
  return (
    <div className={`${CARD_CLASS} sm:p-5`} data-testid="urgent-preview">
      <h2 id="urgent-impact-title" className={LABEL_CAPS}>Impact estimate</h2>
      <p className="mt-1 text-sm text-muted-foreground">What these rules would have done in the last {days} days.</p>
      {MODE_NOTE[mode] && <p className="mt-1 text-xs text-muted-foreground">{MODE_NOTE[mode]}</p>}
      {/* The whole estimate as one sentence, for screen readers, as the numbers change. */}
      <p className="sr-only" aria-live="polite" data-testid="urgent-preview-sentence">
        {preview.state === 'blocked' && `Fix the ${problems === 1 ? 'point' : 'points'} below to see what these settings would have done.`}
        {preview.state === 'error' && 'The estimate could not be worked out just now.'}
        {shown && previewSentence(p)}
      </p>
      {!shown && (
        <p className="mt-4 text-sm text-foreground/85" data-testid="urgent-preview-state">
          {preview.state === 'blocked' && `Fix the ${problems === 1 ? 'point' : 'points'} below to see what these settings would have done.`}
          {preview.state === 'error' && 'The estimate could not be worked out just now.'}
          {(preview.state === 'loading' || preview.state === 'idle') && 'Working it out…'}
        </p>
      )}
      {shown && (
        <div aria-hidden="true" className={preview.state === 'loading' ? 'opacity-60' : ''}>
          <dl className="mt-4 grid grid-cols-3 divide-x divide-border" data-testid="urgent-impact-big">
            {big.map(([label, v]) => (
              <div key={label} className="flex flex-col px-3 first:pl-0">
                <dt className="order-2 mt-1 text-xs leading-tight text-muted-foreground">{label}</dt>
                <dd className="order-1 text-2xl font-semibold tabular-nums leading-none text-foreground">{n0(v)}</dd>
              </div>
            ))}
          </dl>
          <dl className="mt-4 divide-y divide-border border-t border-border" data-testid="urgent-impact-list">
            {rows.map(([label, v]) => (
              <div key={label} className="flex items-baseline justify-between gap-3 py-2 text-sm">
                <dt className="text-foreground/85">{label}</dt>
                <dd className="font-medium tabular-nums text-foreground">{n0(v)}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
      <p className="mt-3 text-xs text-muted-foreground">
        Replayed from past tickets{p?.inScopeTickets != null && preview.state !== 'blocked' ? ` (${p.inScopeTickets} in scope)` : ''}. Updates as you edit; not a promise.
      </p>
      <p className="mt-3 border-t border-border pt-3 text-xs text-foreground/85">
        Every action is written to the{' '}
        {onOpenLog ? <TextButton onClick={onOpenLog} className="!p-0 !text-xs underline">Log</TextButton> : 'Log'}
        {' '}and can be undone. Requesters are never told a ticket moved.
      </p>
    </div>
  );
}

/** "Ana, Ben and Cleo". */
const andJoin = (names) => (names.length <= 1 ? names[0] || '' : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);
/** A person's first name, as the mockup shows the coordinators. */
const firstNames = (people) => andJoin(people.map((p) => String(p.name || '').trim().split(/\s+/)[0]).filter(Boolean));

export default function RulesTab({
  settings, technicians, techById, teamsEnabled, onCall = null, timezone = null,
  changesKey = 0, previewDelayMs = 600, onSaved, onOpenOnCall = null, onOpenLog = null, groupCoordinators = [], workspaceCoordinators = null,
}) {
  const saved = useMemo(() => pickRules(settings), [settings]);
  const [draft, setDraft] = useState(saved);
  // The workspace coordinators are their own setting (PUT /coordinators), saved by the same Save.
  const [coordSaved, setCoordSaved] = useState(() => pickCoordinators(workspaceCoordinators, settings));
  const [coordDraft, setCoordDraft] = useState(coordSaved);
  const [coordInfo, setCoordInfo] = useState(() => workspaceCoordinators || null);
  const [status, setStatus] = useState(null);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState({ state: 'idle', data: null });
  const [changes, setChanges] = useState(null);
  const [whoOpen, setWhoOpen] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const previewRun = useRef(0);
  const rootRef = useRef(null);
  const whoId = useId();
  const listId = useId();
  const atWorkHintId = useId();

  const set = (patch) => { setDraft((d) => ({ ...d, ...patch })); setStatus(null); };
  const setCoordinators = (next) => { setCoordDraft(next); setStatus(null); };
  const problems = useMemo(() => validateRules(draft), [draft]);
  const patch = useMemo(() => diffPatch(draft, saved), [draft, saved]);
  const coordDirty = coordinatorsDirty(coordDraft, coordSaved);
  const dirty = Object.keys(patch).length > 0 || coordDirty;
  const words = useMemo(() => rulesInPlainWords(draft, { techById, teamsEnabled }), [draft, techById, teamsEnabled]);
  const audience = audienceWords(draft, techById);

  const active = useMemo(() => technicians.filter((t) => t.isActive !== false), [technicians]);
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

  // QA 10-26 #5: the browser asks before leaving with anything unsaved.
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
   * One Save, two independent stores (the coordinators list and the rules),
   * each saved on its own — the coordinators first — so a refused rules change
   * never keeps the coordinators from being stored (QA 10-26 #5).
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
  const namedEmpty = draft.notifyAudience === 'named' && !draft.notifyTechnicianIds.length;
  // The chooser stays open while it holds the thing to fix.
  const showWho = whoOpen || namedEmpty;
  const showWhatToFix = () => {
    const root = rootRef.current;
    const target = (badFields[0] && root?.querySelector(`[data-field="${badFields[0]}"]`))
      || (namedEmpty && root?.querySelector('[data-testid="urgent-who-chooser"]'))
      || root?.querySelector('[data-testid="urgent-rule-problems"]');
    if (!target) return;
    target.scrollIntoView?.({ block: 'center' });
    target.focus?.();
  };
  const anyStepOn = RULE_STEPS.some(({ key }) => draft[`${key}Enabled`] && draft[`${key}Priorities`].length > 0);
  const scope = highScope(draft);
  const has = (key) => Object.prototype.hasOwnProperty.call(draft, key);

  // Who is notified, in one line: faces + names + channels.
  const channels = draft.notifyChannels.filter((c) => c === 'email' || (c === 'teams' && teamsEnabled));
  const channelWords = channels.length ? `by ${channels.map((c) => (c === 'teams' ? 'Teams' : 'e-mail')).join(' and ')}` : 'but no way to tell them is ticked';
  const namedList = draft.notifyTechnicianIds.map((id) => techById.get(Number(id))).filter(Boolean);
  const whoWords = draft.notifyAudience === 'named'
    ? (namedList.length ? (namedList.length > 3 ? `${namedList.length} named people` : andJoin(namedList.map((p) => p.name))) : 'Nobody picked yet')
    : draft.notifyAudience === 'group' ? 'The ticket’s group' : 'Everyone at work';

  const coordPeople = coordDraft.technicianIds.map((id) => techById.get(id) || { id, name: `Person ${id}` });
  const raiseAction = [
    { value: 'notify', label: 'leave it and notify instead' },
    { value: 'move', label: 'move it anyway' },
  ];
  const nobodyOptions = [
    { value: 'on_call', label: 'give it to on-call and text them' },
    { value: 'hold', label: 'leave it with its owner and tell one person' },
  ];

  return (
    <div ref={rootRef} className="max-w-[76rem] space-y-5">
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_19rem] xl:grid-cols-[minmax(0,1fr)_21rem]">
        <div className="min-w-0 space-y-5" data-testid="urgent-rules-questions">
          {/* ---- Basics */}
          <section aria-labelledby="urgent-basics-title" className={`${CARD_CLASS} sm:px-6 sm:py-5`} data-testid="urgent-basics">
            <h2 id="urgent-basics-title" className={LABEL_CAPS}>Basics</h2>
            <div className="mt-2 divide-y divide-border border-t border-border">
              <BasicsRow label="Applies to" testId="urgent-q-priorities">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-2 text-sm">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-red-700 dark:text-red-300">
                    <span aria-hidden="true" className="h-2 w-2 rounded-full bg-red-500" />Urgent
                  </span>
                  <span className="text-muted-foreground">always, and</span>
                  <span className="font-semibold text-foreground">High</span>
                  <div className="w-full sm:w-56">
                    <FancySelect
                      value={scope}
                      onChange={(v) => { if (v !== 'custom') set(setHighScope(v)); }}
                      options={[...HIGH_SCOPES, ...(scope === 'custom' ? [{ value: 'custom', label: 'set per step', disabled: true }] : [])]}
                      aria-label="High tickets"
                      data-testid="urgent-high-scope"
                    />
                  </div>
                </div>
                <p className="mt-1.5 text-xs text-muted-foreground" data-testid="urgent-priorities-words">
                  {scope === 'custom' ? `Set per step: ${words.priorities} Pick one of the three to set every step at once.` : words.priorities}
                </p>
                <PerStepPriorities draft={draft} set={set} custom={scope === 'custom'} />
              </BasicsRow>

              <BasicsRow label="“At work” means" testId="urgent-q-at-work">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-2 text-sm text-foreground/85">
                  <span>On shift now, or starting within</span>
                  <NumberStepper
                    label="On shift now, or starting within"
                    describedBy={atWorkHintId}
                    value={draft.assignGraceMinutes}
                    onChange={(v) => set({ assignGraceMinutes: v })}
                    field="assignGraceMinutes"
                    invalid={badFields.includes('assignGraceMinutes')}
                    unit="min,"
                    {...NUMBER_LIMITS.assignGraceMinutes}
                  />
                  <span>with at least</span>
                  <NumberStepper
                    label="With at least this much shift left"
                    describedBy={atWorkHintId}
                    value={draft.assignMinShiftLeftMinutes}
                    onChange={(v) => set({ assignMinShiftLeftMinutes: v })}
                    field="assignMinShiftLeftMinutes"
                    invalid={badFields.includes('assignMinShiftLeftMinutes')}
                    unit="min of shift left."
                    {...NUMBER_LIMITS.assignMinShiftLeftMinutes}
                  />
                </div>
                <p id={atWorkHintId} className="mt-1.5 text-xs text-muted-foreground">
                  {anyStepOn ? '0 means on shift right now; 0 shift left turns that check off. Used by every step.' : 'Not used: every step is off.'}
                </p>
              </BasicsRow>

              <BasicsRow label="Who is notified" testId="urgent-q-told">
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                  <p className="flex min-w-0 items-center gap-2.5 text-sm text-foreground" data-testid="urgent-who-summary">
                    {draft.notifyAudience === 'named' && <Faces people={namedList} techById={techById} />}
                    <span className="min-w-0">{whoWords}, {channelWords}</span>
                  </p>
                  <button
                    type="button"
                    aria-expanded={showWho}
                    aria-controls={whoId}
                    disabled={namedEmpty}
                    onClick={() => setWhoOpen((o) => !o)}
                    className="tp-focus-ring inline-flex h-9 items-center rounded-md border border-input bg-card px-3 text-sm font-medium text-primary shadow-subtle hover:bg-muted disabled:cursor-default disabled:opacity-60"
                  >
                    {showWho ? 'Done' : 'Change'}
                  </button>
                </div>
                {showWho && (
                  <div id={whoId} tabIndex={-1} className={`${SUBTLE_BOX} mt-3 space-y-3 outline-none`} data-testid="urgent-who-chooser">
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
                    </fieldset>
                  </div>
                )}
                {!channels.length && (
                  <p className="mt-1.5 text-xs text-amber-700 dark:text-amber-300">Nothing is ticked that can be sent, so nobody will be told.</p>
                )}
                <p className="mt-1.5 text-xs text-muted-foreground">Used by every step that tells people.</p>
              </BasicsRow>
            </div>
          </section>

          {/* ---- What happens to an urgent ticket */}
          <section aria-labelledby="urgent-steps-title" className={`${CARD_CLASS} sm:px-6 sm:py-5`}>
            <h2 id="urgent-steps-title" className={LABEL_CAPS}>What happens to an urgent ticket</h2>
            <ol className="mt-5">
              <Step
                n={1}
                caption="When it is assigned"
                sentence="It goes to the best person at work, even if someone away was picked."
                offSentence="Off: urgent tickets are assigned as usual, even to someone who is away."
                toggle={{ checked: draft.assignEnabled, onChange: (v) => set({ assignEnabled: v }) }}
                keepBody
                testId="urgent-q-assign"
              >
                {anyStepOn && (
                  <div className={`${SUBTLE_BOX} space-y-2`} data-testid="urgent-q-nobody">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                      <span className="text-sm text-muted-foreground">If nobody is at work</span>
                      <div className="w-full sm:w-72">
                        <FancySelect
                          value={draft.nobodyMode}
                          onChange={(v) => set({ nobodyMode: v })}
                          options={nobodyOptions}
                          aria-label="If nobody is at work"
                        />
                      </div>
                    </div>
                    {draft.nobodyMode === 'on_call' && (
                      <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground">
                        {onCallNow ? <>On call now: <span className="font-semibold text-foreground">{onCallNow.name}</span></> : 'Nobody is on call yet.'}
                        {onOpenOnCall && <><span aria-hidden="true">·</span><TextButton onClick={onOpenOnCall} className="!p-0 !text-xs underline">Schedule</TextButton></>}
                      </p>
                    )}
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                      <span className="text-sm text-muted-foreground">{draft.nobodyMode === 'on_call' ? 'Also tell, if on-call is on leave' : 'Person told'}</span>
                      <div className="w-full sm:w-60">
                        <FancySelect
                          value={draft.nobodyContactTechnicianId ? String(draft.nobodyContactTechnicianId) : ''}
                          onChange={(v) => set({ nobodyContactTechnicianId: v ? Number(v) : null })}
                          options={personOptions(draft.nobodyContactTechnicianId, 'Nobody')}
                          aria-label="Person told when nobody is at work"
                        />
                      </div>
                    </div>
                    <p className="text-xs text-muted-foreground">{words.nobody} Used by every step.</p>
                  </div>
                )}
                {has('afterHoursAutoPage') && (
                  <SwitchLine
                    label="After hours, page on-call when the AI rates a ticket Urgent"
                    hint="The after-hours contacts are paged once and the ticket goes to the on-call person. Shadow only records it."
                    checked={draft.afterHoursAutoPage}
                    onChange={(v) => set({ afterHoursAutoPage: v })}
                    testId="urgent-after-hours-auto-page"
                  />
                )}
              </Step>

              <Step
                n={2}
                caption="When it becomes urgent and its owner is away"
                sentence="It moves at once to someone at work."
                offSentence="Off: it stays with its owner, even if they are away."
                toggle={{ checked: draft.raiseEnabled, onChange: (v) => set({ raiseEnabled: v }) }}
                testId="urgent-q-raise"
              >
                <div className={`${SUBTLE_BOX} flex flex-wrap items-center gap-x-3 gap-y-2`}>
                  <span className="text-sm text-muted-foreground">If a person picked that owner by hand</span>
                  <div className="w-full sm:w-60">
                    <FancySelect
                      value={draft.raiseManualAction}
                      onChange={(v) => set({ raiseManualAction: v })}
                      options={raiseAction}
                      aria-label="If a person picked that owner by hand"
                    />
                  </div>
                  <p className="w-full text-xs text-muted-foreground">Not the AI or a workflow: someone chose them. “Notify” tells {audience.who}.</p>
                </div>
              </Step>

              <Step
                n={3}
                caption="When no agent touches it"
                sentence={(
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-2">
                    {/* In the order they happen when move comes first (UI Design, 21 Dec). */}
                    <span>Move it after</span>
                    <NumberStepper label="Move it after" value={draft.clockMoveMinutes} onChange={(v) => set({ clockMoveMinutes: v })} field="clockMoveMinutes" invalid={badFields.includes('clockMoveMinutes')} unit="min;" {...NUMBER_LIMITS.clockMoveMinutes} />
                    <span>tell the people notified after</span>
                    <NumberStepper label="Notify after" value={draft.clockNotifyMinutes} onChange={(v) => set({ clockNotifyMinutes: v })} field="clockNotifyMinutes" invalid={badFields.includes('clockNotifyMinutes')} unit="min." {...NUMBER_LIMITS.clockNotifyMinutes} />
                  </span>
                )}
                offSentence="Off: nobody is chased about an untouched urgent ticket, and it never moves on its own."
                toggle={{ checked: draft.clockEnabled, onChange: (v) => set({ clockEnabled: v }) }}
                holdOpen={badFields.some((k) => k === 'clockNotifyMinutes' || k === 'clockMoveMinutes')}
                note={`Business minutes. Any reply, note or change by an agent resets the clock. ${words.clock}`}
                testId="urgent-q-clock"
              >
                {(has('ackEnabled') || has('ownerViewAcks')) && (
                  <div className={`${SUBTLE_BOX} space-y-3`}>
                    {has('ackEnabled') && (
                      <SwitchLine
                        label="Let the owner say “I’m on it”"
                        hint="On the ticket page or in the alert (e-mail, Teams, text). It stops the clock; nobody else is told."
                        checked={draft.ackEnabled}
                        onChange={(v) => set({ ackEnabled: v })}
                        testId="urgent-ack-enabled"
                      />
                    )}
                    {has('ownerViewAcks') && (
                      <SwitchLine
                        label="Owner having it open counts (assignee only)"
                        hint="A minute with the ticket open and in front of them pauses the clock 30 minutes. It lapses unless they act."
                        checked={draft.ownerViewAcks}
                        onChange={(v) => set({ ownerViewAcks: v })}
                        testId="urgent-owner-view-acks"
                      />
                    )}
                  </div>
                )}
              </Step>

              <Step
                n={4}
                caption="When it keeps moving"
                last
                sentence={(
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-2">
                    <span>After</span>
                    <NumberStepper
                      label="Moves before a coordinator"
                      value={draft.maxMoves}
                      onChange={(v) => set({ maxMoves: v })}
                      field="maxMoves"
                      invalid={badFields.includes('maxMoves')}
                      unit={draft.maxMoves === 1 ? 'move' : 'moves'}
                      step={1}
                      {...NUMBER_LIMITS.maxMoves}
                    />
                    <span>it goes to a coordinator, and the clock stops.</span>
                  </span>
                )}
                note={clockOn ? words.moves : 'Only used while step 3 is on.'}
                testId="urgent-q-moves"
              >
                <div className={`${SUBTLE_BOX} space-y-3`}>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                    <span className="text-sm text-muted-foreground">Coordinators</span>
                    {coordPeople.length ? (
                      <ul className="flex flex-wrap items-center gap-x-3 gap-y-1" aria-label="Coordinators" data-testid="urgent-coordinator-summary">
                        {coordPeople.map((p) => (
                          <li key={p.id} className="inline-flex items-center gap-1.5 text-sm text-foreground">
                            <TechAvatar tech={techById.get(p.id) || p} size="h-6 w-6" />
                            {firstNames([p])}
                          </li>
                        ))}
                      </ul>
                    ) : <span className="text-sm text-foreground/85">Nobody yet</span>}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                    <div className="w-full sm:w-72">
                      <FancySelect
                        value={coordDraft.mode}
                        onChange={(mode) => setCoordinators({ ...coordDraft, mode })}
                        options={COORDINATOR_MODE_OPTIONS}
                        aria-label="When a ticket reaches the coordinators"
                      />
                    </div>
                    <button
                      type="button"
                      aria-expanded={listOpen}
                      aria-controls={listId}
                      onClick={() => setListOpen((o) => !o)}
                      className="tp-focus-ring inline-flex items-center gap-1 rounded px-1 py-0.5 text-sm font-medium text-primary hover:underline"
                    >
                      <ChevronRight className={`h-4 w-4 transition-transform duration-200 motion-off:transition-none ${listOpen ? 'rotate-90' : ''}`} aria-hidden="true" />
                      Edit list
                    </button>
                  </div>
                  <p className="text-xs text-muted-foreground">If none of them is working, the first one still gets it.</p>
                  {listOpen && (
                    <div id={listId} className="space-y-3 border-t border-border pt-3">
                      <CoordinatorList value={coordDraft} onChange={setCoordinators} technicians={technicians} techById={techById} />
                      <GroupCoordinatorList items={groupCoordinators} />
                    </div>
                  )}
                  <CoordinatorsSaveState dirty={coordDirty} saving={saving} canSave={problems.length === 0} onSave={save} info={coordInfo} timezone={timezone} />
                </div>
              </Step>
            </ol>
          </section>

          <details className="group px-1" data-testid="urgent-pick-order">
            <summary className="tp-focus-ring flex w-fit cursor-pointer list-none items-center gap-1.5 rounded text-sm font-medium text-foreground/85 [&::-webkit-details-marker]:hidden">
              <ChevronRight className="h-4 w-4 transition-transform duration-200 group-open:rotate-90 motion-off:transition-none" aria-hidden="true" />
              How the next owner is picked (fixed order)
            </summary>
            <section aria-label="How the next owner is picked" className="mt-2 pl-6">
              <p className="text-xs text-muted-foreground">Always in this order; it cannot be changed. {active.length} {active.length === 1 ? 'person' : 'people'} in this workspace can be picked.</p>
              <ol className="mt-1.5 list-decimal space-y-0.5 pl-5 text-sm text-foreground/85">
                {PICK_STEPS.map((text) => <li key={text}>{text}</li>)}
              </ol>
            </section>
          </details>
        </div>

        <aside aria-labelledby="urgent-impact-title" className="lg:sticky lg:top-4">
          <ImpactPanel preview={preview} mode={settings?.mode || 'off'} problems={problems.length} onOpenLog={onOpenLog} />
        </aside>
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
