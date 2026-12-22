import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, CalendarClock, Route, ScrollText, ShieldAlert } from 'lucide-react';
import { urgentResponseAPI } from '../../../services/api';
import { useWorkspace } from '../../../contexts/WorkspaceContext';
import { setUrgentResponseStatus } from '../../../hooks/useUrgentResponseStatus';
import LightTabBar from '../../common/LightTabBar';
import { ConfirmDialog } from '../../knowledge/knowledgeUi';
import { StatusDot } from '../../onboarding/onboardingUi';
import { StatusBanner } from '../SettingsLayoutPrimitives';
import UrgentEscalationPanel from '../UrgentEscalationPanel';
import RulesTab from './RulesTab';
import OnCallTab from './OnCallTab';
import LogTab from './LogTab';
import { MODES, MODE_INFO } from './urgentResponseFormat';

/**
 * Settings → Urgent Response (plans/URGENT_RESPONSE_PLAN.md): an Urgent
 * ticket always has an owner who is at work, and somebody touches it within
 * N minutes. Four tabs — Rules, On-call, Log and the older Requester
 * escalation settings — under one mode (Off / Shadow / Live).
 *
 * The mode is saved the moment it is picked (Live asks first); each tab saves
 * its own fields. A tab stays mounted once opened, so an unsaved draft
 * survives a look at another tab.
 */

const TABS = [
  { id: 'rules', label: 'Rules', icon: Route },
  { id: 'oncall', label: 'On-call', icon: CalendarClock },
  { id: 'log', label: 'Log', icon: ScrollText },
  { id: 'escalation', label: 'Requester escalation', icon: ShieldAlert },
];
const tabOrDefault = (id) => (TABS.some((t) => t.id === id) ? id : 'rules');

/**
 * QA 12-21 (the mockup): Off / Shadow / Live as one quiet segmented control at
 * the top right, and under it the picked mode's meaning in one line. Still
 * three radios in a fieldset, so arrow keys move between them.
 */
function ModeControl({ mode, onPick, disabled }) {
  const info = MODE_INFO[mode] || MODE_INFO.off;
  return (
    <fieldset className="min-w-0 sm:max-w-[20rem]" disabled={disabled}>
      <legend className="sr-only">Mode for this workspace</legend>
      <div className="inline-flex rounded-lg border border-border bg-muted/60 p-1" data-testid="urgent-mode-control">
        {MODES.map((m) => {
          const on = mode === m;
          return (
            <label
              key={m}
              className={`cursor-pointer rounded-md px-3.5 py-1.5 text-sm font-medium has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring ${on ? 'bg-card text-foreground shadow-subtle' : 'text-muted-foreground hover:text-foreground'}`}
            >
              <input type="radio" name="urgent-response-mode" value={m} checked={on} onChange={() => onPick(m)} className="sr-only" />
              <span className="inline-flex items-center gap-1.5">
                {on && <StatusDot tone={MODE_INFO[m].tone} label="" className="text-sm" />}
                {MODE_INFO[m].label}
              </span>
            </label>
          );
        })}
      </div>
      <p className="mt-1.5 text-xs text-muted-foreground" data-testid="urgent-mode-meaning">{info.label}: {info.hint.charAt(0).toLowerCase()}{info.hint.slice(1)}</p>
    </fieldset>
  );
}

/** The order is only a suggestion (from the old escalation settings) until it is saved. */
const isSuggested = (d) => d?.onCallOrderSuggested === true || d?.settings?.onCallOrderSuggested === true;

export default function UrgentResponsePanel({ initialTab = 'rules', previewDelayMs = 600 }) {
  const { currentWorkspace } = useWorkspace();
  const workspaceId = currentWorkspace?.id || null;
  const [tab, setTab] = useState(() => tabOrDefault(initialTab));
  const [opened, setOpened] = useState(() => new Set([tabOrDefault(initialTab)]));
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [onCall, setOnCall] = useState(null);
  const [onCallError, setOnCallError] = useState(null);
  const [changesKey, setChangesKey] = useState(0);
  const [askLive, setAskLive] = useState(false);
  const [modeSaving, setModeSaving] = useState(false);
  const [modeStatus, setModeStatus] = useState(null);
  const dataRef = useRef(null);
  dataRef.current = data;

  const selectTab = useCallback((id) => {
    const next = tabOrDefault(id);
    setTab(next);
    setOpened((prev) => (prev.has(next) ? prev : new Set([...prev, next])));
  }, []);
  // An old #urgent-escalation link followed while the panel is already open.
  useEffect(() => { selectTab(initialTab); }, [initialTab, selectTab]);

  const loadSettings = useCallback(() => {
    setLoadError(null);
    return urgentResponseAPI.getSettings()
      .then((res) => setData(res?.data || null))
      .catch((err) => setLoadError(err?.message || 'Could not load the urgent response settings'));
  }, []);
  // The schedule also carries the time zone, for a server that does not send it with the settings.
  const loadOnCall = useCallback(() => urgentResponseAPI.getOnCall(8)
    .then((res) => { setOnCall(res?.data || null); setOnCallError(null); })
    .catch((err) => setOnCallError(err?.message || 'Could not load the on-call schedule')), []);
  useEffect(() => { loadSettings(); loadOnCall(); }, [loadSettings, loadOnCall]);

  /** A tab saved: keep its answer, and let the Changes list reload. */
  const onSaved = useCallback((settings, { orderSaved = false, coordinators = null } = {}) => {
    const d = dataRef.current;
    if (d) {
      const suggested = orderSaved ? false : isSuggested({ ...d, settings: { ...d.settings, onCallOrderSuggested: settings?.onCallOrderSuggested ?? d.settings?.onCallOrderSuggested } });
      const next = {
        ...d,
        settings: { ...d.settings, ...settings, onCallOrderSuggested: suggested },
        onCallOrderSuggested: suggested,
        ...(coordinators ? { workspaceCoordinators: { ...(d.workspaceCoordinators || {}), ...coordinators, fromLegacy: false, saved: true } } : {}),
      };
      dataRef.current = next;
      setData(next);
      // The "On-call" nav entry follows the mode and the saved order without a reload.
      setUrgentResponseStatus(workspaceId, { mode: next.settings.mode || 'off', onCall: !suggested && (next.settings.onCallOrder || []).length > 0 });
    }
    setChangesKey((n) => n + 1);
  }, [workspaceId]);

  const mode = data?.settings?.mode || 'off';
  const saveMode = async (next) => {
    setAskLive(false);
    setModeSaving(true);
    setModeStatus(null);
    try {
      const res = await urgentResponseAPI.updateSettings({ mode: next });
      onSaved(res?.data?.settings || { mode: next });
      setModeStatus({ ok: true, text: `Mode is now ${MODE_INFO[next].label}.` });
    } catch (err) {
      setModeStatus({ ok: false, text: err?.message || 'Could not change the mode' });
    } finally {
      setModeSaving(false);
    }
  };
  const pickMode = (next) => {
    if (next === mode) return;
    if (next === 'live') setAskLive(true);
    else saveMode(next);
  };

  const technicians = useMemo(() => data?.technicians || [], [data?.technicians]);
  const techById = useMemo(() => new Map(technicians.map((t) => [t.id, t])), [technicians]);
  const timezone = data?.timezone || onCall?.timezone || null;
  const orderSuggested = isSuggested(data);

  return (
    <div data-testid="urgent-response-panel">
      <div className="space-y-4 px-4 pt-4 sm:px-6 sm:pt-6">
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
          <div className="min-w-[14rem] flex-1">
            <h2 className="text-xl font-semibold tracking-tight text-foreground sm:text-2xl">Urgent response</h2>
            <p className="mt-1 max-w-xl text-sm text-muted-foreground">
              Urgent tickets always have an owner who is at work, and get touched on time.
            </p>
          </div>
          {data && <ModeControl mode={mode} onPick={pickMode} disabled={modeSaving} />}
        </div>
        {modeStatus && (
          <p role="status" className={`text-sm ${modeStatus.ok ? 'text-emerald-700 dark:text-emerald-300' : 'text-red-700 dark:text-red-300'}`}>{modeStatus.text}</p>
        )}

        <LightTabBar tabs={TABS} activeId={tab} onSelect={selectTab} ariaLabel="Urgent response" idPrefix="urgent" className="!mb-0" />
      </div>

      {TABS.filter((t) => opened.has(t.id)).map((t) => (
        <div key={t.id} role="tabpanel" id={`urgent-panel-${t.id}`} aria-labelledby={`urgent-tab-${t.id}`} hidden={tab !== t.id}>
          {t.id === 'escalation' ? (
            <UrgentEscalationPanel onOpenOnCall={() => selectTab('oncall')} />
          ) : (
            <div className="px-4 pb-8 pt-5 sm:px-6">
              {loadError && (
                <StatusBanner type="error">
                  {loadError}{' '}
                  <button type="button" onClick={loadSettings} className="tp-focus-ring rounded font-medium underline">Try again</button>
                </StatusBanner>
              )}
              {!data && !loadError && (
                <p className="flex items-center gap-2 text-sm text-muted-foreground"><Activity className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading…</p>
              )}
              {data && t.id === 'rules' && (
                <RulesTab
                  settings={data.settings}
                  technicians={technicians}
                  techById={techById}
                  teamsEnabled={data.teamsEnabled !== false}
                  onCall={onCall}
                  timezone={timezone}
                  changesKey={changesKey}
                  previewDelayMs={previewDelayMs}
                  onSaved={onSaved}
                  onOpenOnCall={() => selectTab('oncall')}
                  onOpenLog={() => selectTab('log')}
                  groupCoordinators={data.groupCoordinators || []}
                  workspaceCoordinators={data.workspaceCoordinators || null}
                />
              )}
              {data && t.id === 'oncall' && (
                <OnCallTab
                  settings={data.settings}
                  orderSuggested={orderSuggested}
                  timezone={timezone}
                  technicians={technicians}
                  techById={techById}
                  onCall={onCall}
                  onCallError={onCallError}
                  reloadOnCall={loadOnCall}
                  onSaved={onSaved}
                />
              )}
              {data && t.id === 'log' && <LogTab timezone={timezone} />}
            </div>
          )}
        </div>
      ))}

      <ConfirmDialog
        open={askLive}
        title="Switch urgent response to Live?"
        confirmLabel="Switch to Live"
        onConfirm={() => saveMode('live')}
        onCancel={() => setAskLive(false)}
        testId="urgent-live-confirm"
      >
        Tickets are redirected, moved and people are told. Until you switch back, this is real: nothing is only recorded any more.
      </ConfirmDialog>
    </div>
  );
}
