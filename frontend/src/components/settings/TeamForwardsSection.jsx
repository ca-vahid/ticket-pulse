import { useCallback, useEffect, useState } from 'react';
import { Check, Forward, Activity, Plus, Trash2 } from 'lucide-react';
import { settingsAPI } from '../../services/api';
import { Switch } from '../ui/switch';
import { parseMemberEmails } from '../../utils/handOver';

/**
 * Team forwards (QA 09-25 item 6): "Forward to <team>" destinations — e.g.
 * Digital Solutions Team in IT. Each row shows up in the ticket page's More
 * menu once it is enabled and has an address; a row without one waits here
 * until the team has an inbox.
 *
 * DS hand-over relay (Dec 2026): a hand-over row also lists its members' own
 * e-mail addresses (one per line or comma-separated). On a ticket handed over
 * to the team, their replies count as the team's and they get no requester
 * notice; the server validates and lowercases the list.
 */

const toRow = (r) => ({
  ...r,
  email: r.email || '',
  membersText: (Array.isArray(r.memberEmails) ? r.memberEmails : []).join('\n'),
});

export default function TeamForwardsSection() {
  const [rows, setRows] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState(null);
  const [dirty, setDirty] = useState(false);

  const load = useCallback(() => {
    // Promise.resolve().then: a partial API mock (panel tests) must not throw.
    Promise.resolve().then(() => settingsAPI.getTeamForwards())
      .then((res) => setRows((res?.data || []).map(toRow)))
      .catch(() => setRows([]))
      .finally(() => { setLoaded(true); setDirty(false); });
  }, []);
  useEffect(() => { load(); }, [load]);

  const update = (i, patch) => {
    setRows((list) => list.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
    setDirty(true);
  };
  const add = () => {
    setRows((list) => [...list, { id: null, label: '', email: '', enabled: true, handoverEnabled: false, showInAssignee: false, notifyRequester: true, membersText: '' }]);
    setDirty(true);
  };
  const remove = (i) => { setRows((list) => list.filter((_, idx) => idx !== i)); setDirty(true); };

  const save = async () => {
    setBusy(true); setError(null); setSaved(false);
    try {
      const res = await settingsAPI.saveTeamForwards(rows.map((r) => ({
        id: r.id || undefined,
        label: r.label,
        email: r.email || null,
        enabled: r.enabled !== false,
        handoverEnabled: r.handoverEnabled === true,
        showInAssignee: r.handoverEnabled === true && r.showInAssignee === true,
        notifyRequester: r.notifyRequester !== false,
        // Kept as saved when hand-over is off (the field is only shown for hand-over rows).
        memberEmails: parseMemberEmails(r.membersText),
      })));
      setRows((res?.data || []).map(toRow));
      setDirty(false);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (err) {
      setError(err.response?.data?.message || err.message || 'Could not save');
    }
    setBusy(false);
  };

  return (
    <section className="tp-card rounded-xl p-4" aria-labelledby="team-forwards-title">
      <div className="flex items-center gap-2 mb-1">
        <Forward className="w-4 h-4 text-blue-500" aria-hidden="true" />
        <h3 id="team-forwards-title" className="text-sm font-bold text-foreground">Team forwards</h3>
      </div>
      <p className="text-xs text-muted-foreground/75 mb-3">
        Other teams a ticket can be handed to by e-mail. Each enabled team with an address appears as &ldquo;Forward to &hellip;&rdquo; in the ticket&rsquo;s More menu.
        With hand-over on it reads &ldquo;Hand over to &hellip;&rdquo; instead: the request and its files go to the team, the requester is told, and the ticket closes here.
        Mail from a hand-over team never gets an acknowledgement, and its replies never reopen a ticket handed over to it.
      </p>

      {!loaded ? (
        <p className="text-xs text-muted-foreground"><Activity className="inline h-3.5 w-3.5 animate-spin" aria-hidden="true" /> Loading…</p>
      ) : (
        <div className="space-y-2">
          {rows.length === 0 && <p className="text-xs italic text-muted-foreground/75">No teams yet.</p>}
          {rows.map((r, i) => (
            <div key={r.id ?? `new-${i}`} className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={r.label}
                onChange={(e) => update(i, { label: e.target.value })}
                placeholder="Digital Solutions Team"
                aria-label="Team name"
                maxLength={120}
                className="tp-focus-ring h-9 w-56 rounded-lg border border-input bg-card px-3 text-sm"
              />
              <input
                type="email"
                value={r.email}
                onChange={(e) => update(i, { email: e.target.value })}
                placeholder="team inbox (leave empty until it exists)"
                aria-label={`${r.label || 'Team'} e-mail address`}
                className="tp-focus-ring h-9 w-72 rounded-lg border border-input bg-card px-3 text-sm"
              />
              <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                <input
                  type="checkbox"
                  checked={r.enabled !== false}
                  onChange={(e) => update(i, { enabled: e.target.checked })}
                  className="tp-focus-ring h-3.5 w-3.5 accent-primary"
                />
                Enabled
              </label>
              {!r.email && <span className="text-[11px] text-muted-foreground/75">Hidden on tickets until it has an address</span>}
              <button
                type="button"
                onClick={() => remove(i)}
                aria-label={`Remove ${r.label || 'team'}`}
                className="tp-focus-ring ml-auto rounded-md p-1.5 text-muted-foreground/75 hover:text-red-600 dark:hover:text-red-300"
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
              </button>
              {/* DS hand-over (Nov 2026): the row's hand-over switches. */}
              <div className="flex w-full flex-wrap items-center gap-x-5 gap-y-1.5 pb-2 pl-0.5" data-testid="team-forward-handover">
                <span className="inline-flex items-center gap-2">
                  <Switch
                    id={`tf-handover-${i}`}
                    checked={r.handoverEnabled === true}
                    onCheckedChange={(on) => update(i, { handoverEnabled: on, ...(on ? {} : { showInAssignee: false }) })}
                  />
                  <label htmlFor={`tf-handover-${i}`} className="cursor-pointer text-xs text-foreground">Hand over (forward, tell the requester, close)</label>
                </span>
                <span className="inline-flex items-center gap-2">
                  <Switch
                    id={`tf-assignee-${i}`}
                    checked={r.handoverEnabled === true && r.showInAssignee === true}
                    disabled={r.handoverEnabled !== true}
                    onCheckedChange={(on) => update(i, { showInAssignee: on })}
                  />
                  <label htmlFor={`tf-assignee-${i}`} className={`text-xs ${r.handoverEnabled === true ? 'cursor-pointer text-foreground' : 'cursor-not-allowed text-muted-foreground/75'}`}>Show in assignee list</label>
                </span>
                {r.handoverEnabled === true && (
                  <span className="inline-flex items-center gap-2">
                    <Switch
                      id={`tf-notify-${i}`}
                      checked={r.notifyRequester !== false}
                      onCheckedChange={(on) => update(i, { notifyRequester: on })}
                    />
                    <label htmlFor={`tf-notify-${i}`} className="cursor-pointer text-xs text-foreground">Tell the requester</label>
                  </span>
                )}
                {r.handoverEnabled === true && !r.email && (
                  <span className="text-[11px] text-destructive">Hand-over needs the team&rsquo;s address</span>
                )}
              </div>
              {r.handoverEnabled === true && (
                <div className="w-full pb-3 pl-0.5" data-testid="team-forward-members">
                  <label htmlFor={`tf-members-${i}`} className="block text-xs font-medium text-foreground">
                    Team members&rsquo; e-mail addresses
                  </label>
                  <p id={`tf-members-help-${i}`} className="mt-0.5 text-[11px] text-muted-foreground">
                    Replies from these people on a handed-over ticket count as the team&rsquo;s, and they don&rsquo;t get the requester notice.
                    One per line, or separated by commas.
                  </p>
                  <textarea
                    id={`tf-members-${i}`}
                    value={r.membersText || ''}
                    onChange={(e) => update(i, { membersText: e.target.value })}
                    aria-describedby={`tf-members-help-${i}`}
                    rows={2}
                    placeholder="first.last@example.com"
                    className="tp-focus-ring mt-1.5 w-full max-w-xl rounded-lg border border-input bg-card px-3 py-1.5 text-sm text-foreground placeholder:text-muted-foreground/75"
                  />
                </div>
              )}
            </div>
          ))}
          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              onClick={add}
              className="tp-focus-ring inline-flex h-8 items-center gap-1 rounded-lg px-2 text-xs text-muted-foreground hover:bg-muted"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Add team
            </button>
            <button
              type="button"
              onClick={save}
              disabled={busy || !dirty}
              className="tp-focus-ring ml-auto inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
            >
              {busy && <Activity className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />} Save
            </button>
            {saved && <span className="inline-flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-300"><Check className="h-3.5 w-3.5" aria-hidden="true" /> Saved</span>}
          </div>
          {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
        </div>
      )}
    </section>
  );
}
