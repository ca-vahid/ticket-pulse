import { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, AlertTriangle, BellOff, Send, ShieldAlert } from 'lucide-react';
import { agentAPI } from '../../services/api';
import TeamsEventGrid from './TeamsEventGrid';
import TeamsAssistantPersonal from './TeamsAssistantPersonal';
import { TEAMS_ADMIN_STEPS, blockedDetail, statusOf } from './teamsStatus';
import { SwitchRow } from '../ui/switch';
import { digestTimeLabel } from './digestTimes';

/**
 * My Teams notifications (plans/TEAMS_NOTIFICATIONS_PLAN.md): connection,
 * what I am told about, when to stay quiet, muted tickets, recent deliveries.
 * Changes save on their own (debounced) — no Save button to forget.
 */
const REASON = {
  on_leave: 'you were on leave',
  off_shift: 'outside your work hours',
  quiet_hours: 'quiet hours',
  muted: 'ticket muted',
  disconnected: 'disconnected',
  blocked_backoff: 'paused after Teams blocked the last cards',
  nothing_new: 'nothing new since your earlier digest',
};
const EVENT_WORD = {
  assigned: 'Assigned to you', requester_replied: 'Requester replied', teammate_update: 'New note or reply',
  status_changed: 'Status changed', reopened: 'Reopened', park_woke: 'Parked ticket woke up',
  unassigned_from_me: 'Reassigned away', sla_pre_breach: 'SLA about to breach', sla_breach: 'SLA breached',
  approval_waiting: 'Approval waiting', approval_question: 'Approval question for you', survey_response: 'Survey response', group_unassigned: 'New unassigned ticket', test: 'Test message', digest: 'Daily digest', agent_alert: 'My alert',
  av_submitted: 'Time away booked', av_decided: 'Time away decided', av_reminder: 'Time away reminder', av_approval_waiting: 'Time-away approval waiting',
  survey_result: 'Survey result', on_call_start: 'On call this week',
};
const SCOPES = [{ key: 'mine', label: 'Mine' }, { key: 'all', label: 'Everyone’s' }];
// QA 11-19 #1: rows that are gone ("The requester rates my ticket in the
// survey" is now "A survey result comes in"). Hidden even if a server that
// has not been updated yet still lists them; their history still reads.
const RETIRED_ROWS = new Set(['survey_response']);
const PRIORITIES = [{ v: 4, l: 'Urgent only' }, { v: 3, l: 'High and above' }, { v: 2, l: 'Medium and above' }, { v: 1, l: 'Any priority' }];

const ago = (d) => {
  const m = Math.round((Date.now() - new Date(d).getTime()) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  if (m < 1440) return `${Math.round(m / 60)}h ago`;
  return `${Math.round(m / 1440)}d ago`;
};

export default function TeamsNotificationsPanel({ workspaceId }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null);
  const [saved, setSaved] = useState(false);
  const saveTimer = useRef(null);
  const ws = workspaceId ? { workspaceId } : {};

  const load = useCallback(async () => {
    try {
      const res = await agentAPI.getTeams(ws);
      setData(res.data || res);
      setError(null);
    } catch (err) {
      setError(err.response?.data?.message || err.message);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- ws is derived from workspaceId
  }, [workspaceId]);

  useEffect(() => { load(); }, [load]);

  const persist = (next) => {
    setData(next);
    setSaved(false);
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(async () => {
      try {
        const events = Object.fromEntries(next.events.map((e) => [e.key, e.mode]));
        const res = await agentAPI.saveTeamsPreferences({ ...ws, events, options: next.options });
        setData(res.data || res);
        setSaved(true);
      } catch (err) {
        setError(err.response?.data?.message || err.message);
      }
    }, 500);
  };

  const run = async (key, fn) => {
    setBusy(key);
    setError(null);
    try {
      const res = await fn();
      setData(res.data || res);
    } catch (err) {
      setError(err.response?.data?.message || err.message);
    } finally {
      setBusy(null);
    }
  };

  if (!data && !error) {
    return <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground"><Activity className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading Teams notifications…</div>;
  }

  const setMode = (key, mode) => persist({ ...data, events: data.events.map((e) => (e.key === key ? { ...e, mode } : e)) });
  const setOpt = (patch) => persist({ ...data, options: { ...data.options, ...patch } });
  // QA 11-17 #2: the first workspace time is the daily digest; the rest are opt-in.
  const extraTimes = Array.isArray(data?.digestTimes) ? data.digestTimes.slice(1) : [];
  const slots = Array.isArray(data?.options?.digestSlots) ? data.options.digestSlots : [];
  const connected = data?.connection?.connected;
  // Part C: the server's status; older servers only send the two flags.
  const status = data?.connection?.status || (data?.connection?.disconnected ? 'disconnected' : connected ? 'connected' : 'not_connected');
  const STATUS_WORDS = {
    connected: 'Connected — you have a chat with Ticket Pulse in Teams',
    blocked: 'Blocked by Teams policy',
    disconnected: data?.connection?.disconnectedByAdmin === false
      ? 'Disconnected — press Connect Teams to start again'
      : 'Disconnected by an admin — Ticket Pulse won’t message you in Teams until you connect again',
    not_connected: 'Not connected yet',
  };

  return (
    <section className="tp-card rounded-xl border border-border p-4 sm:p-5" aria-labelledby="teams-notifications-heading">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <img src="/brand/logo-mark.png" alt="" className="mt-0.5 h-8 w-8 flex-shrink-0 object-contain" />
          <div>
            <h3 id="teams-notifications-heading" className="text-base font-bold text-foreground">Microsoft Teams</h3>
            <p className="text-xs text-muted-foreground">Ticket Pulse messages you in Teams about your tickets. Take a ticket, add a note, reply or snooze straight from the message.</p>
            {data?.workspace?.name && (
              <p className="mt-0.5 text-xs text-muted-foreground">Settings for {data.workspace.name}</p>
            )}
          </div>
        </div>
        {data && (
          <div className="flex flex-wrap items-center gap-2">
            {!connected && (
              <button type="button" disabled={!!busy || !data.configured} onClick={() => run('connect', () => agentAPI.connectTeams(ws))} className="tp-focus-ring inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground hover:bg-blue-700 disabled:opacity-50">
                {busy === 'connect' ? <Activity className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
                Connect Teams
              </button>
            )}
            {connected && (
              <button type="button" disabled={!!busy || !data.enabled} onClick={() => run('test', () => agentAPI.sendTeamsTest(ws))} className="tp-focus-ring inline-flex items-center gap-1.5 rounded-lg border border-input bg-card px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-muted disabled:opacity-50">
                {busy === 'test' ? <Activity className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Send className="h-3.5 w-3.5" aria-hidden="true" />}
                Send me a test
              </button>
            )}
          </div>
        )}
      </div>

      {error && <div role="alert" className="mt-3 rounded-lg border border-red-200 dark:border-red-500/30 bg-red-50 dark:bg-red-500/15 px-3 py-2 text-xs text-red-700 dark:text-red-200">{error}</div>}

      {data && (
        <>
          {status === 'blocked' && (
            // MEGA 11-14 Part C: say what is wrong and what to ask for, plainly.
            <div className="mt-3 flex items-start gap-2 text-sm" role="status" data-testid="teams-blocked-note">
              <ShieldAlert className="mt-0.5 h-4 w-4 flex-shrink-0 text-red-600 dark:text-red-300" aria-hidden="true" />
              <div className="min-w-0 space-y-1">
                <p className="font-semibold text-foreground">Teams blocks the Ticket Pulse app for you</p>
                <p className="text-xs text-muted-foreground">Your organisation&apos;s Teams settings don&apos;t allow the app for your account, so Ticket Pulse can&apos;t send you cards. This isn&apos;t something you did.</p>
                <p className="text-xs text-foreground">
                  <span className="font-semibold">Ask your Teams admin:</span> &ldquo;Please allow the Ticket Pulse app for me in Teams.&rdquo; <span className="text-muted-foreground">{TEAMS_ADMIN_STEPS} Then press Connect Teams here.</span>
                </p>
                <p className="text-xs text-muted-foreground">Until then, time-away requests waiting for you come by e-mail.{blockedDetail(data.connection) ? ` ${blockedDetail(data.connection)}.` : ''}</p>
              </div>
            </div>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
            <span className="inline-flex items-center gap-1.5" data-testid="teams-my-status">
              <span className={`h-2 w-2 rounded-full ${statusOf(status).dot}`} aria-hidden="true" />
              <span className="text-foreground">{STATUS_WORDS[status] || STATUS_WORDS.not_connected}</span>
            </span>
            {data.notAgentIn && (
              <span className="inline-flex items-start gap-1 text-amber-700 dark:text-amber-200">
                <AlertTriangle className="mt-px h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
                <span>You&apos;re not an active agent in {data.notAgentIn.name || 'this workspace'}, so these don&apos;t apply there. Switch workspace to change yours.</span>
              </span>
            )}
            {!data.enabled && <span className="text-amber-700 dark:text-amber-200">Teams notifications are off in this workspace — an admin turns them on in Settings → Teams.</span>}
            {!data.configured && <span className="text-amber-700 dark:text-amber-200">The Teams app is not set up on the server yet.</span>}
            {data.connection?.lastError && !connected && status !== 'blocked' && <span className="text-red-700 dark:text-red-200">{data.connection.lastError}</span>}
            {saved && <span className="text-muted-foreground">Saved</span>}
          </div>

          <div className="mt-5">
            <TeamsEventGrid
              events={data.events.filter((e) => !RETIRED_ROWS.has(e.key))}
              onChange={setMode}
              extra={(e) => {
                if (e.key === 'group_unassigned' && e.mode !== 'off') {
                  return (
                    <label className="mt-1 inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
                      Priority
                      <select value={data.options.groupMinPriority} onChange={(ev) => setOpt({ groupMinPriority: Number(ev.target.value) })} className="tp-focus-ring rounded border border-input bg-card px-1.5 py-0.5 text-[11px] text-foreground">
                        {PRIORITIES.map((p) => <option key={p.v} value={p.v}>{p.l}</option>)}
                      </select>
                    </label>
                  );
                }
                // QA 11-17 #3: what this one message does differently.
                if (e.key === 'on_call_start') {
                  return <div className="text-[11px] text-muted-foreground/75">One message when your on-call period starts. It comes through quiet hours and outside your work hours.</div>;
                }
                // QA 11-17 #4 / 11-19 #1: admins choose whose results; everyone
                // else (and a stored "Everyone's" that no longer counts) sees Mine.
                if (e.key === 'survey_result' && e.mode !== 'off') {
                  const scope = data.options.surveyScope === 'all' && data.surveyScopeChoice ? 'all' : 'mine';
                  return (
                    <div className="mt-1 space-y-1">
                      <div className="text-[11px] text-muted-foreground/75">One result per message, from the Ticket Pulse survey or FreshService CSAT{data.surveyScopeChoice ? '' : ', for tickets you handled'}.</div>
                      {data.surveyScopeChoice && (
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                          <span id="teams-survey-scope-label">Whose results</span>
                          <div role="radiogroup" aria-labelledby="teams-survey-scope-label" className="inline-flex overflow-hidden rounded-md border border-input">
                            {SCOPES.map((s, i) => {
                              const on = scope === s.key;
                              return (
                                <button
                                  key={s.key}
                                  type="button"
                                  role="radio"
                                  aria-checked={on}
                                  onClick={() => !on && setOpt({ surveyScope: s.key })}
                                  className={`tp-focus-ring px-2 py-0.5 text-[11px] font-semibold ${on ? 'bg-primary text-primary-foreground' : 'bg-card text-muted-foreground hover:bg-muted hover:text-foreground'} ${i > 0 ? 'border-l border-input' : ''}`}
                                >
                                  {s.label}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                }
                return null;
              }}
            />
          </div>

          <div className="mt-5 space-y-2 text-sm">
            <div className="text-xs font-semibold text-muted-foreground">When to stay quiet</div>
            <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-0.5" checked={data.options.respectAway} onChange={(e) => setOpt({ respectAway: e.target.checked })} />
              <span className="text-foreground">While I&apos;m on leave or outside my work hours <span className="text-muted-foreground">— urgent tickets and SLA breaches still come through</span></span>
            </label>
            <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-0.5" checked={data.options.urgentBypassesQuiet} onChange={(e) => setOpt({ urgentBypassesQuiet: e.target.checked })} />
              <span className="text-foreground">Urgent tickets come through my quiet hours <span className="text-muted-foreground">(quiet hours are set under My alerts below)</span></span>
            </label>
            <label className="flex flex-wrap items-center gap-2">
              <input type="checkbox" checked={data.options.dailyDigest} onChange={(e) => setOpt({ dailyDigest: e.target.checked })} />
              <span className="text-foreground">Send me a daily digest of my open tickets at</span>
              <input type="time" value={data.options.digestTime} onChange={(e) => setOpt({ digestTime: e.target.value })} className="tp-focus-ring rounded border border-input bg-card px-1.5 py-0.5 text-xs text-foreground" />
              <span className="text-xs text-muted-foreground">(weekdays; anything set to Digest is listed there too)</span>
            </label>
            {/* QA 11-17 #2: the workspace's extra digest times, each one a personal switch. */}
            {extraTimes.length > 0 && (
              <div className="ml-6 border-l border-border pl-3" data-testid="teams-extra-digests">
                {extraTimes.map((t) => (
                  <SwitchRow
                    key={t}
                    className="py-1.5"
                    label={`Also send my digest at ${digestTimeLabel(t)}`}
                    checked={slots.includes(t)}
                    onCheckedChange={(on) => setOpt({ digestSlots: on ? [...new Set([...slots, t])].sort() : slots.filter((x) => x !== t) })}
                  />
                ))}
                <p className="pb-1 text-xs text-muted-foreground">A later digest lists only what&apos;s new since your earlier one that day, and isn&apos;t sent when nothing is new. It goes out when your daily digest is on or anything is set to Digest.</p>
              </div>
            )}
          </div>

          {/* QA 10-15 #5: a plain Teams chat link, not the bot, so it works without connecting. */}
          <div className="mt-5 space-y-2 text-sm">
            <div className="text-xs font-semibold text-muted-foreground">Requesters</div>
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={data.options.requesterTeamsChat === true}
                onChange={(e) => setOpt({ requesterTeamsChat: e.target.checked })}
              />
              <span>
                <span className="text-foreground">Let requesters start a Teams chat with me from the urgency page</span>
                <span className="block text-xs text-muted-foreground">When someone raises the urgency of a ticket assigned to you, the page offers a button to message you in Teams. Off until you turn it on.</span>
              </span>
            </label>
          </div>

          <TeamsAssistantPersonal />

          {data.mutes?.length > 0 && (
            <div className="mt-5">
              <div className="mb-1 text-xs font-semibold text-muted-foreground">Muted tickets</div>
              <ul className="divide-y divide-border border-y border-border">
                {data.mutes.map((m) => (
                  <li key={m.ticketId} className="flex items-center justify-between gap-3 py-1.5 text-sm">
                    <span className="min-w-0 truncate"><BellOff className="mr-1.5 inline h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" /><span className="text-muted-foreground">{m.ref}</span> {m.subject}<span className="ml-2 text-xs text-muted-foreground">{m.forever ? 'until you unmute' : `until ${new Date(m.until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`}</span></span>
                    <button type="button" onClick={() => run(`unmute-${m.ticketId}`, () => agentAPI.unmuteTeamsTicket(m.ticketId, ws))} className="tp-focus-ring flex-shrink-0 rounded px-2 py-0.5 text-xs font-semibold text-primary hover:bg-muted">Unmute</button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {data.recent?.length > 0 && (
            <div className="mt-5">
              <div className="mb-1 text-xs font-semibold text-muted-foreground">Recent</div>
              <ul className="space-y-1 text-xs">
                {data.recent.map((r, i) => (
                  <li key={i} className="flex gap-2">
                    <span className={`mt-1 h-1.5 w-1.5 flex-shrink-0 rounded-full ${r.status === 'sent' || r.status === 'emailed' ? 'bg-emerald-500' : r.status === 'failed' ? 'bg-red-500' : 'bg-muted-foreground/40'}`} aria-hidden="true" />
                    <span className="min-w-0 truncate text-foreground">
                      {EVENT_WORD[r.eventKey] || r.eventKey}
                      <span className="text-muted-foreground"> · {r.status === 'sent' ? 'sent' : r.status === 'emailed' ? 'sent by e-mail instead' : r.status === 'digest' ? 'held for the digest' : r.status === 'failed' ? `failed${r.reason ? ` (${/blocked by (the )?app permission polic/i.test(r.reason) ? 'blocked by Teams policy' : r.reason})` : ''}` : `not sent — ${REASON[r.reason] || r.reason}`}{r.summary ? ` · ${r.summary}` : ''}</span>
                    </span>
                    <span className="ml-auto flex-shrink-0 text-muted-foreground">{ago(r.createdAt)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </section>
  );
}
