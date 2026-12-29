import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  useReactTable, getCoreRowModel, getSortedRowModel, flexRender, createColumnHelper,
} from '@tanstack/react-table';
import { dashboardViewersAPI, settingsAPI, workspaceAPI } from '../../services/api';
import { useWorkspace } from '../../contexts/WorkspaceContext';
import { useAuth } from '../../contexts/AuthContext';
import {
  Users, Loader, Cloud, Home, Power, PowerOff, Pencil, Check, X,
  AlertCircle, CheckCircle2, MapPin, Search, UserPlus, Brain,
  ArrowUpDown, ArrowUp, ArrowDown, KeyRound, Camera, UserCheck, Activity, LayoutDashboard,
} from 'lucide-react';
import PhotoUploadDialog from './PhotoUploadDialog';
import AccessHistory from './AccessHistory';
import { Switch } from '../ui/switch';
import { isWorkspaceAdmin, useWorkspaceRole } from '../nav/navDestinations';

// QA 11-19 item 2: the per-agent Dashboard view grant.
const DASHBOARD_GRANT_HELP = "Lets this agent open the Dashboard (read only). It doesn't change anything else they can do.";

const COMMON_TIMEZONES = [
  'America/Vancouver', 'America/Edmonton', 'America/Toronto', 'America/Halifax',
  'America/Los_Angeles', 'America/Denver', 'America/Chicago', 'America/New_York', 'UTC',
];

function Avatar({ name, photoUrl, size = 'h-8 w-8', dim = false }) {
  return (
    <div className={`${size} rounded-full bg-muted overflow-hidden flex items-center justify-center shrink-0 ${dim ? 'grayscale opacity-60' : ''}`}>
      {photoUrl
        ? <img src={photoUrl} alt="" className="w-full h-full object-cover" />
        : <span className="text-[10px] font-semibold text-muted-foreground">{(name || '?').split(' ').map((p) => p[0]).join('').slice(0, 2).toUpperCase()}</span>}
    </div>
  );
}

/** Entra (GAL) typeahead — search the directory, click a person to add them. */
function DirectoryAdd({ onAdded, onError, mode = 'member', onGrant }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [open, setOpen] = useState(false);
  const [addingEmail, setAddingEmail] = useState(null);
  const debounceRef = useRef(null);
  const rootRef = useRef(null);

  useEffect(() => {
    const onDoc = (e) => { if (!rootRef.current?.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);

  const doSearch = useCallback(async (q) => {
    if (q.trim().length < 2) { setResults([]); setSearching(false); return; }
    setSearching(true);
    try {
      const res = await settingsAPI.searchDirectory(q.trim());
      setResults(res.data || []);
      setOpen(true);
    } catch (err) {
      onError?.(err.response?.data?.message || err.message);
      setResults([]);
    } finally {
      setSearching(false);
    }
  }, [onError]);

  // App-only grants key on e-mail, so a fully typed address is always addable
  // even when the directory has no match (or is locked for this caller).
  const typedEmail = mode !== 'member' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(query.trim())
    && !results.some((r) => String(r.email || '').toLowerCase() === query.trim().toLowerCase())
    ? query.trim().toLowerCase() : null;

  const handleChange = (v) => {
    setQuery(v);
    setOpen(true);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (v.trim().length < 2) { setResults([]); setSearching(false); return; }
    setSearching(true);
    debounceRef.current = setTimeout(() => doSearch(v), 300);
  };

  const add = async (person) => {
    if (mode === 'member' && person.alreadyMemberActive) return;
    setAddingEmail(person.email);
    onError?.(null);
    try {
      if (mode === 'member') {
        await settingsAPI.createLocalAgent({
          name: person.name,
          email: person.email,
          photoUrl: person.photoUrl || undefined,
        });
      } else {
        // Unified roster (v3.8.94): app-only = sign-in with a role, never in a pool.
        await onGrant?.(person.email, mode);
      }
      setQuery(''); setResults([]); setOpen(false);
      onAdded?.(person.name || person.email, mode);
    } catch (err) {
      onError?.(err.response?.data?.message || err.message);
    } finally {
      setAddingEmail(null);
    }
  };

  return (
    <div ref={rootRef} className="relative">
      <div className="relative">
        <Search className="w-4 h-4 text-muted-foreground/75 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
        <input
          value={query}
          onChange={(e) => handleChange(e.target.value)}
          onFocus={() => { if (results.length) setOpen(true); }}
          placeholder="Search your company directory by name or email…"
          className="w-full pl-10 pr-9 py-2.5 border border-input rounded-lg text-sm tp-focus-ring"
        />
        {searching && <Loader className="w-4 h-4 text-muted-foreground/75 animate-spin absolute right-3 top-1/2 -translate-y-1/2" />}
      </div>

      {open && query.trim().length >= 2 && (
        <div className="absolute z-30 mt-1 w-full tp-card rounded-xl shadow-soft p-1.5 max-h-80 overflow-y-auto settings-scrollbar animate-scaleIn">
          {searching && results.length === 0 && (
            <div className="px-3 py-4 text-sm text-muted-foreground/75 flex items-center gap-2"><Loader className="w-4 h-4 animate-spin" /> Searching directory…</div>
          )}
          {!searching && results.length === 0 && !typedEmail && (
            <div className="px-3 py-4 text-sm text-muted-foreground/75">No one in the directory matches “{query}”.</div>
          )}
          {typedEmail && (
            <button
              type="button"
              onClick={() => add({ email: typedEmail, name: null })}
              disabled={addingEmail === typedEmail}
              className="w-full flex items-center gap-3 px-2.5 py-2 rounded-lg text-left tp-focus-ring hover:bg-blue-50 dark:hover:bg-blue-500/15"
            >
              <span className="h-9 w-9 rounded-full bg-blue-50 dark:bg-blue-500/15 border border-blue-100 dark:border-blue-500/20 inline-flex items-center justify-center shrink-0">
                <KeyRound className="w-4 h-4 text-blue-500" aria-hidden="true" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-foreground truncate">Use this email address</span>
                <span className="block text-xs text-muted-foreground truncate">{typedEmail} · {ACCESS_OPTIONS.find((o) => o.value === mode)?.label || mode} access, no tickets</span>
              </span>
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-600 dark:text-blue-300 shrink-0"><UserPlus className="w-3.5 h-3.5" /> Add</span>
            </button>
          )}
          {results.map((p) => {
            const busy = addingEmail === p.email;
            const disabled = (mode === 'member' && p.alreadyMemberActive) || busy;
            return (
              <button
                key={p.email}
                type="button"
                onClick={() => add(p)}
                disabled={disabled}
                className={`w-full flex items-center gap-3 px-2.5 py-2 rounded-lg text-left tp-focus-ring ${
                  p.alreadyMemberActive ? 'opacity-60 cursor-default' : 'hover:bg-blue-50 dark:hover:bg-blue-500/15'
                }`}
              >
                <Avatar name={p.name} photoUrl={p.photoUrl} size="h-9 w-9" />
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium text-foreground truncate">{p.name}</div>
                  <div className="text-xs text-muted-foreground truncate">
                    {p.email}{p.jobTitle ? ` · ${p.jobTitle}` : ''}
                  </div>
                </div>
                {mode === 'member' && p.alreadyMemberActive ? (
                  <span className="text-[11px] font-medium text-muted-foreground/75 shrink-0">Already added</span>
                ) : busy ? (
                  <Loader className="w-4 h-4 text-blue-500 animate-spin shrink-0" />
                ) : (
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-600 dark:text-blue-300 shrink-0">
                    {mode !== 'member' ? <><KeyRound className="w-3.5 h-3.5" /> Grant</> : p.alreadyMember ? <><Power className="w-3.5 h-3.5" /> Re-add</> : <><UserPlus className="w-3.5 h-3.5" /> Add</>}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * Members panel, rebuilt as ONE sortable/filterable table (QA 07-29).
 *
 * The old layout was two alphabetical columns snaking left→right (unscannable),
 * with a shouting red DISABLED badge + red rail on most rows (46 of 68 members
 * are disabled — that's a normal state, not an alarm) and no search or filter.
 *
 * Now: TanStack Table (headless — logic only, all styling is ours) drives a
 * single dense table with sortable Name / Type / Location / Status columns,
 * a search box, and count-labelled filter chips. The default view is ACTIVE
 * members only, which removes ~⅔ of the rows an admin never cares about.
 * Disabled rows (in their filter) are dimmed with a quiet slate pill.
 */
const FILTERS = [
  { key: 'active', label: 'Active' },
  { key: 'disabled', label: 'Disabled' },
  { key: 'local', label: 'Local' },
  { key: 'fs', label: 'FreshService' },
  { key: 'app', label: 'App-only' },
  { key: 'all', label: 'All' },
];

const columnHelper = createColumnHelper();

/**
 * Labels for the App-access dropdown. '' = no workspace_access row. The
 * descriptions are the v3.7.02 role model (QA 08-24 #3) and double as the
 * option tooltips.
 */
const ACCESS_OPTIONS = [
  // "No access" was misleading (QA 09-09 #7): a technician with no app grant
  // can still sign in and work their own queue, which is not "no access".
  { value: '', label: 'Basic access', description: 'No app grant. Technicians can still sign in for their own queue (agent self-service); anyone else cannot open the app.' },
  { value: 'readonly', label: 'Read-only', description: 'Observer: Dashboard, Analytics and tickets in view mode. Cannot change anything — except deciding approvals addressed to them.' },
  { value: 'viewer', label: 'Standard', description: 'Works tickets + approvals. Sees AI suggestions, unless the workspace hides them, but cannot approve them. (Formerly called "Viewer".)' },
  { value: 'reviewer', label: 'Reviewer', description: 'Standard + approves/dismisses AI suggestions and manages approval categories.' },
  { value: 'admin', label: 'Admin', description: 'Everything — Dashboard, Analytics, Assignment Review, Mail Workflows, Agent Maps, Settings.' },
];

export default function MembersPanel() {
  const { currentWorkspace } = useWorkspace();
  const { user } = useAuth();
  const isGlobalAdmin = user?.role === 'admin';
  const [members, setMembers] = useState(null);
  // FreshService exit: off here → its members can be made local (the last step).
  const [freshServiceOff, setFreshServiceOff] = useState(false);
  const [askMakeLocal, setAskMakeLocal] = useState(false);
  const [makingLocal, setMakingLocal] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [successMsg, setSuccessMsg] = useState(null);
  const [editingId, setEditingId] = useState(null);
  const [editForm, setEditForm] = useState({ name: '', location: '', timezone: 'America/Vancouver' });
  const [togglingId, setTogglingId] = useState(null);
  const [saving, setSaving] = useState(false);
  const [filter, setFilter] = useState('active');
  const [searchQ, setSearchQ] = useState('');
  const [sorting, setSorting] = useState([{ id: 'name', desc: false }]);
  // App-access map (QA 08-19 #1): lowercased email → 'viewer'|'reviewer'|'admin'.
  // null = not loaded / not permitted → the column stays hidden.
  const [accessByEmail, setAccessByEmail] = useState(null);
  // Super admins see everything whatever their role here says (QA 10-08 #1).
  const [superAdmins, setSuperAdmins] = useState(() => new Set());
  const [accessBusyEmail, setAccessBusyEmail] = useState(null);
  const [appOnly, setAppOnly] = useState([]);
  // Unified roster (v3.8.94): the single "Add a person" box adds a local
  // member (assignable) or grants app-only access with a role (never assignable).
  const [addMode, setAddMode] = useState('member');

  const wsId = currentWorkspace?.id;

  // QA 09-22 #7: an admin sets a photo for anyone on the roster.
  const [photoFor, setPhotoFor] = useState(null);
  const [photoBusy, setPhotoBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const res = await settingsAPI.getTechnicians();
      setMembers(res.data || []);
      setFreshServiceOff(res.freshServiceOff === true);
    } catch (err) {
      setError(err.message || 'Failed to load members');
    } finally {
      setLoading(false);
    }
  }, []);

  // Access roles load separately and best-effort: a 403 (not an admin of this
  // workspace) simply hides the App access column instead of erroring the panel.
  const loadAccess = useCallback(async () => {
    if (!wsId) return;
    try {
      const res = await workspaceAPI.getMembers(wsId);
      const map = {};
      const appOnlyRows = [];
      const supers = new Set();
      for (const m of res?.data || []) {
        if (m.email && m.isSuperAdmin) supers.add(String(m.email).toLowerCase());
        if (m.email && m.accessRole) map[String(m.email).toLowerCase()] = m.accessRole;
        // App-only people (Sep 2026 merge): grants with no technician row —
        // observers, execs, service accounts. This replaces the separate
        // Workspace Access page as the single people surface.
        if (m.email && m.accessRole && !m.technicianId) appOnlyRows.push(m);
      }
      setAccessByEmail(map);
      setSuperAdmins(supers);
      setAppOnly(appOnlyRows.sort((a, b) => String(a.email).localeCompare(String(b.email))));
    } catch {
      setAccessByEmail(null);
      setAppOnly([]);
    }
  }, [wsId]);

  // Dashboard view grant (QA 11-19 item 2): technician ids an admin let open
  // the Dashboard read-only. Best-effort like the access map: null (not
  // loaded / refused) hides the column.
  const wsRole = useWorkspaceRole();
  const canEditDashboardGrant = isWorkspaceAdmin(user, wsRole);
  const [dashboardViewerIds, setDashboardViewerIds] = useState(null);
  const [dashboardBusyId, setDashboardBusyId] = useState(null);
  const loadDashboardViewers = useCallback(async () => {
    if (!wsId) return;
    try {
      const res = await Promise.resolve().then(() => dashboardViewersAPI.list(wsId));
      const ids = res?.data?.technicianIds;
      setDashboardViewerIds(Array.isArray(ids) ? new Set(ids.map(Number)) : null);
    } catch {
      setDashboardViewerIds(null);
    }
  }, [wsId]);

  useEffect(() => { load(); }, [load, currentWorkspace?.id]);
  useEffect(() => { loadAccess(); }, [loadAccess]);
  useEffect(() => { loadDashboardViewers(); }, [loadDashboardViewers]);

  const flash = (msg) => { setSuccessMsg(msg); setTimeout(() => setSuccessMsg(null), 4000); };

  // (counts are computed below, after the app-only rows are derived)

  // App-only people, render-time view (Sep 9 fix): a grant counts as
  // app-only only when its email has no ACTIVE technician row — disabled
  // technicians with grants (a retired local agent, an old FS record) would
  // otherwise show in BOTH lists. Disabled roster rows still exist under the
  // Disabled/All filters as history; the app-only section is the living view.
  const visibleAppOnly = useMemo(() => {
    const activeEmails = new Set((members || [])
      .filter((t) => t.isActive)
      .map((t) => String(t.email || '').toLowerCase()));
    return appOnly.filter((r) => !activeEmails.has(String(r.email || '').toLowerCase()));
  }, [appOnly, members]);

  // Unified roster (v3.8.94): app-only people are rows like everyone else —
  // type "App-only", always active while the grant exists, never assignable.
  const appRows = useMemo(() => visibleAppOnly.map((r) => ({
    id: `app:${String(r.email).toLowerCase()}`,
    name: r.name && String(r.name).toLowerCase() !== String(r.email).toLowerCase() ? r.name : String(r.email).toLowerCase(),
    email: String(r.email).toLowerCase(),
    photoUrl: r.photoUrl || null,
    location: '',
    isActive: true,
    origin: 'app',
    accessRole: r.accessRole,
  })), [visibleAppOnly]);

  const counts = useMemo(() => {
    const list = members || [];
    return {
      all: list.length + appRows.length,
      active: list.filter((t) => t.isActive).length + appRows.length,
      disabled: list.filter((t) => !t.isActive).length,
      local: list.filter((t) => t.origin === 'local').length,
      fs: list.filter((t) => t.origin !== 'local').length,
      app: appRows.length,
    };
  }, [members, appRows]);

  const rows = useMemo(() => {
    let list = members || [];
    if (filter === 'active') list = [...list.filter((t) => t.isActive), ...appRows];
    else if (filter === 'disabled') list = list.filter((t) => !t.isActive);
    else if (filter === 'local') list = list.filter((t) => t.origin === 'local');
    else if (filter === 'fs') list = list.filter((t) => t.origin !== 'local');
    else if (filter === 'app') list = appRows;
    else list = [...list, ...appRows];
    const q = searchQ.trim().toLowerCase();
    if (q) {
      list = list.filter((t) => [t.name, t.email, t.location]
        .some((v) => String(v || '').toLowerCase().includes(q)));
    }
    return list;
  }, [members, appRows, filter, searchQ]);

  const saveEdit = useCallback(async (id) => {
    if (!editForm.name.trim()) { setError('Name is required.'); return; }
    setSaving(true); setError(null);
    try {
      await settingsAPI.updateTechnician(id, {
        name: editForm.name.trim(),
        location: editForm.location.trim(),
        timezone: editForm.timezone,
      });
      flash('Member updated.');
      setEditingId(null);
      await load();
    } catch (err) { setError(err.message || 'Failed to update member'); }
    finally { setSaving(false); }
  }, [editForm, load]);

  // QA 09-25 item 6: another team's people (e.g. Digital Solutions in IT) can
  // own tickets without joining the team numbers. Only meaningful when disabled.
  const [assignableBusyId, setAssignableBusyId] = useState(null);
  const toggleAssignableOnly = useCallback(async (t) => {
    setAssignableBusyId(t.id); setError(null);
    try {
      await settingsAPI.setTechnicianAssignableOnly(t.id, !t.assignableOnly);
      flash(t.assignableOnly
        ? `${t.name} can no longer be assigned tickets.`
        : `${t.name} can now own tickets — still not counted in team numbers.`);
      await load();
    } catch (err) { setError(err.response?.data?.message || err.message || 'Failed to change assignable-only'); }
    finally { setAssignableBusyId(null); }
  }, [load]);

  const makeLocal = useCallback(async () => {
    setMakingLocal(true); setError(null);
    try {
      const res = await settingsAPI.makeMembersLocal();
      const n = Number(res?.data?.changed) || 0;
      setAskMakeLocal(false);
      setFilter((f) => (f === 'fs' ? 'active' : f));
      flash(`${n} member${n === 1 ? ' is' : 's are'} now local.`);
      await load();
    } catch (err) { setError(err.response?.data?.message || err.message || 'Failed to make the members local'); }
    finally { setMakingLocal(false); }
  }, [load]);

  const toggleActive = useCallback(async (t) => {
    setTogglingId(t.id); setError(null);
    try {
      await settingsAPI.setTechnicianActive(t.id, !t.isActive);
      flash(`${t.name} ${t.isActive ? 'disabled' : 're-enabled'}.`);
      await load();
    } catch (err) { setError(err.message || 'Failed to change status'); }
    finally { setTogglingId(null); }
  }, [load]);

  // App-access change (QA 08-19 #1): optimistic dropdown write-through to the
  // hardened grant/revoke routes, rolled back on error.
  const changeAccess = useCallback(async (t, newRole) => {
    const email = String(t.email || '').toLowerCase();
    if (!email || !wsId) return;
    const prev = accessByEmail?.[email] || '';
    if (prev === newRole) return;
    setAccessBusyEmail(email);
    setError(null);
    setAccessByEmail((m) => {
      const next = { ...(m || {}) };
      if (newRole) next[email] = newRole;
      else delete next[email];
      return next;
    });
    try {
      if (newRole) {
        await workspaceAPI.grantAccess(wsId, email, newRole);
        const label = ACCESS_OPTIONS.find((o) => o.value === newRole)?.label || newRole;
        flash(superAdmins.has(email)
          ? `${t.name} is a super admin, so ${label} changes nothing for them: a super admin sees everything. Remove them under Settings → Super admins for this role to apply — or use View as in the profile menu to see what ${label} sees.`
          : `${t.name} can now sign in as ${label} — it applies on their next page load.`);
      } else {
        await workspaceAPI.revokeAccess(wsId, email);
        flash(`App access removed for ${t.name}.`);
      }
      await loadAccess();
    } catch (err) {
      // Roll the optimistic update back and surface the refusal.
      setAccessByEmail((m) => {
        const next = { ...(m || {}) };
        if (prev) next[email] = prev;
        else delete next[email];
        return next;
      });
      setError(err.response?.data?.message || err.message || 'Failed to change app access');
    } finally {
      setAccessBusyEmail(null);
    }
  }, [wsId, accessByEmail, loadAccess, superAdmins]);

  // "Can see the Dashboard" (QA 11-19 item 2): optimistic, rolled back on error.
  const toggleDashboardViewer = useCallback(async (t, enabled) => {
    if (!wsId || typeof t.id !== 'number' || !canEditDashboardGrant) return;
    setDashboardBusyId(t.id);
    setError(null);
    const before = dashboardViewerIds;
    setDashboardViewerIds((s) => {
      const next = new Set(s || []);
      if (enabled) next.add(t.id); else next.delete(t.id);
      return next;
    });
    try {
      const res = await dashboardViewersAPI.set(wsId, t.id, enabled);
      const ids = res?.data?.technicianIds;
      if (Array.isArray(ids)) setDashboardViewerIds(new Set(ids.map(Number)));
      flash(enabled
        ? `${t.name} can now open the Dashboard (read only). It applies on their next page load.`
        : `${t.name} can no longer open the Dashboard.`);
    } catch (err) {
      setDashboardViewerIds(before);
      setError(err.response?.data?.message || err.message || 'Could not change Dashboard access');
    } finally {
      setDashboardBusyId(null);
    }
  }, [wsId, canEditDashboardGrant, dashboardViewerIds]);

  // AI routing guidance (QA 07-14): a standing instruction the assignment AI
  // reads whenever this person is a candidate — e.g. reduced capacity.
  const [guidanceId, setGuidanceId] = useState(null);
  const [guidanceDraft, setGuidanceDraft] = useState('');
  const [guidanceSaving, setGuidanceSaving] = useState(false);
  const openGuidance = useCallback((t) => {
    setGuidanceId(t.id);
    setGuidanceDraft(t.routingGuidance || '');
  }, []);
  const saveGuidance = useCallback(async () => {
    setGuidanceSaving(true); setError(null);
    try {
      await settingsAPI.updateTechnician(guidanceId, { routingGuidance: guidanceDraft });
      flash(guidanceDraft.trim() ? 'AI routing note saved — it applies from the next run.' : 'AI routing note removed.');
      setGuidanceId(null);
      await load();
    } catch (err) { setError(err.message || 'Failed to save routing note'); }
    finally { setGuidanceSaving(false); }
  }, [guidanceId, guidanceDraft, load]);

  const columns = useMemo(() => [
    columnHelper.accessor('name', {
      id: 'name',
      header: 'Member',
      cell: ({ row }) => {
        const t = row.original;
        return (
          <div className="flex items-center gap-2.5 min-w-0">
            <Avatar name={t.name} photoUrl={t.photoUrl} dim={!t.isActive && !t.assignableOnly} />
            <div className="min-w-0">
              <div className={`text-sm font-medium truncate ${t.isActive ? 'text-foreground' : 'text-muted-foreground'}`}>
                {t.name}
                {t.routingGuidance && (
                  <Brain className="inline-block w-3.5 h-3.5 ml-1.5 -mt-0.5 text-violet-500" aria-label="Has an AI routing note" title={t.routingGuidance} />
                )}
              </div>
              <div className="text-xs text-muted-foreground truncate">{t.email || '—'}</div>
            </div>
          </div>
        );
      },
    }),
    columnHelper.accessor((t) => (t.origin === 'app' ? 'App-only' : t.origin === 'local' ? 'Local' : 'FreshService'), {
      id: 'type',
      header: 'Type',
      cell: ({ getValue }) => (getValue() === 'App-only' ? (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-violet-50 dark:bg-violet-500/15 text-violet-700 dark:text-violet-200 border border-violet-200 dark:border-violet-500/30" title="Sign-in only: not in any assignment pool, not in stats, invisible to the AI">
          <KeyRound className="w-3 h-3" aria-hidden="true" /> App-only
        </span>
      ) : getValue() === 'Local' ? (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-blue-50 dark:bg-blue-500/15 text-blue-700 dark:text-blue-200 border border-blue-200 dark:border-blue-500/30">
          <Home className="w-3 h-3" aria-hidden="true" /> Local
        </span>
      ) : (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-muted/50 text-muted-foreground border border-border">
          <Cloud className="w-3 h-3" aria-hidden="true" /> FreshService
        </span>
      )),
    }),
    columnHelper.accessor((t) => t.location || '', {
      id: 'location',
      header: 'Location',
      cell: ({ getValue }) => (getValue() ? (
        <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
          <MapPin className="w-3 h-3 text-muted-foreground/75" aria-hidden="true" />{getValue()}
        </span>
      ) : <span className="text-xs text-muted-foreground/50">—</span>),
    }),
    columnHelper.accessor((t) => (t.isActive ? 0 : 1), {
      id: 'status',
      header: 'Status',
      cell: ({ row }) => (row.original.isActive ? (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-200">
          <span className="inline-block w-1.5 h-1.5 rounded-full bg-emerald-500" aria-hidden="true" /> Active
        </span>
      ) : row.original.assignableOnly ? (
        <span
          className="inline-flex items-center gap-1 text-xs text-muted-foreground"
          title="Can own tickets here, but not counted in the dashboard, analytics or AI assignment"
        >
          <UserCheck className="w-3.5 h-3.5 text-primary" aria-hidden="true" /> Assignable only
        </span>
      ) : (
        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-muted text-muted-foreground border border-border">
          Disabled
        </span>
      )),
    }),
    // App access column (QA 08-19 #1) — only when the caller could load the
    // access map (workspace admin+). Sortable like the rest (alphabetical on
    // the role label, no-access rows group together).
    ...(accessByEmail ? [columnHelper.accessor((t) => accessByEmail[String(t.email || '').toLowerCase()] || '', {
      id: 'access',
      header: 'App access',
      cell: ({ row }) => {
        const t = row.original;
        const email = String(t.email || '').toLowerCase();
        if (!email) return <span className="text-xs text-muted-foreground/50" title="No email — app access is keyed by email">—</span>;
        const value = accessByEmail[email] || '';
        const busy = accessBusyEmail === email;
        // Ceiling: a workspace admin cannot touch an existing admin's grant.
        const lockedAdminRow = value === 'admin' && !isGlobalAdmin;
        return (
          <div className="inline-flex items-center gap-1.5">
            <select
              value={value}
              onChange={(e) => changeAccess(t, e.target.value)}
              disabled={busy || lockedAdminRow}
              aria-label={`App access for ${t.name}`}
              title={lockedAdminRow ? 'Global admin only' : 'App access role for this person'}
              className={`px-2 py-1 rounded-lg border text-xs bg-card tp-focus-ring disabled:opacity-60 ${
                value ? 'border-blue-200 dark:border-blue-500/30 text-blue-700 dark:text-blue-200 font-medium' : 'border-border text-muted-foreground'
              }`}
            >
              {ACCESS_OPTIONS.map((o) => (
                <option
                  key={o.value || 'none'}
                  value={o.value}
                  disabled={o.value === 'admin' && !isGlobalAdmin}
                  title={o.value === 'admin' && !isGlobalAdmin ? 'Global admin only' : o.description}
                >
                  {o.label}{o.value === 'admin' && !isGlobalAdmin ? ' (global admin only)' : ''}
                </option>
              ))}
            </select>
            {busy && <Loader className="w-3.5 h-3.5 text-blue-500 animate-spin" aria-hidden="true" />}
            {superAdmins.has(email) && (
              <span
                className="whitespace-nowrap text-xs font-medium text-amber-700 dark:text-amber-300"
                title="A super admin sees every workspace and every setting. The role on the left is stored but not applied while they are a super admin (Settings → Super admins)."
              >
                Super admin · role not applied
              </span>
            )}
          </div>
        );
      },
    })] : []),
    // "Can see the Dashboard" (QA 11-19 item 2): agents only (active roster
    // rows). People whose access already includes the Dashboard say so in
    // words; app-only and disabled rows have nothing to switch.
    ...(dashboardViewerIds ? [columnHelper.accessor((t) => (typeof t.id === 'number' && dashboardViewerIds.has(t.id) ? 1 : 0), {
      id: 'dashboard',
      header: 'Can see the Dashboard',
      cell: ({ row }) => {
        const t = row.original;
        if (t.origin === 'app' || !t.isActive || typeof t.id !== 'number') {
          return <span className="text-xs text-muted-foreground/50" title="Only active agents can be given Dashboard view">—</span>;
        }
        const email = String(t.email || '').toLowerCase();
        const role = accessByEmail?.[email] || '';
        if (superAdmins.has(email) || role === 'admin' || role === 'readonly') {
          return <span className="text-xs text-muted-foreground" title="Their access already includes the Dashboard">Already sees it</span>;
        }
        const busy = dashboardBusyId === t.id;
        return (
          <div className="inline-flex items-center gap-1.5">
            <Switch
              checked={dashboardViewerIds.has(t.id)}
              onCheckedChange={(v) => toggleDashboardViewer(t, v === true)}
              disabled={busy || !canEditDashboardGrant}
              aria-label={`${t.name} can see the Dashboard`}
              title={canEditDashboardGrant ? DASHBOARD_GRANT_HELP : 'Only an admin can change this'}
            />
            {busy && <Loader className="w-3.5 h-3.5 text-muted-foreground animate-spin" aria-hidden="true" />}
          </div>
        );
      },
    })] : []),
  ], [accessByEmail, accessBusyEmail, isGlobalAdmin, changeAccess, superAdmins,
    dashboardViewerIds, dashboardBusyId, canEditDashboardGrant, toggleDashboardViewer]);

  const table = useReactTable({
    data: rows,
    columns,
    state: { sorting },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  const colSpanAll = columns.length + 1; // + actions column
  // Nobody from FreshService left and it is off: the page stops talking about it.
  const showFs = !freshServiceOff || counts.fs > 0;

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center gap-3">
        <div className="p-2 bg-blue-100 dark:bg-blue-500/20 rounded-lg">
          <Users className="w-5 h-5 text-blue-600 dark:text-blue-300" />
        </div>
        <div>
          <h3 className="text-lg font-semibold text-foreground">Members</h3>
          <p className="text-sm text-muted-foreground max-w-2xl">
            Everyone who can be assigned a ticket or sign in, in one list.
            {showFs ? (
              <>
                {' '}<strong>FreshService</strong> members {freshServiceOff ? 'came from FreshService' : 'sync automatically'};
                <strong> Local</strong> members are staff without a FreshService licence{freshServiceOff ? '' : ' (Ticket Pulse tickets only)'};
              </>
            ) : <><strong> Local</strong> members can be assigned tickets;</>}
            <strong> App-only</strong> people can sign in — observers, execs, admin accounts — and never receive tickets.
          </p>
        </div>
      </div>

      {/* One roster (v3.8.94): technicians AND app-only people, each with a
          type and an App access level. The old "App-only people" card is gone. */}
      {accessByEmail && (
        <p className="flex items-start gap-1.5 text-xs text-muted-foreground max-w-3xl">
          <KeyRound className="w-3.5 h-3.5 mt-0.5 text-muted-foreground/75 shrink-0" aria-hidden="true" />
          <span>
            <strong className="font-semibold text-muted-foreground">Type</strong> says where a person comes from:
            {showFs && <><strong className="font-semibold text-muted-foreground"> FreshService</strong> and</>} <strong className="font-semibold text-muted-foreground">Local</strong> members can be assigned tickets;
            <strong className="font-semibold text-muted-foreground"> App-only</strong> people can sign in but are never in an assignment pool, never in stats, and invisible to the AI.
            <strong className="font-semibold text-muted-foreground"> App access</strong> says what they can open:
            <strong className="font-semibold text-muted-foreground"> Read-only</strong> — Dashboard, Analytics and tickets in view mode, and deciding approvals addressed to them;
            <strong className="font-semibold text-muted-foreground"> Standard</strong> — works tickets and approvals, sees AI suggestions;
            <strong className="font-semibold text-muted-foreground"> Reviewer</strong> — also approves AI suggestions and manages approval categories;
            <strong className="font-semibold text-muted-foreground"> Admin</strong> — everything, including Settings.
            Technicians with Basic access can still sign in for their own queue.
          </span>
        </p>
      )}
      {dashboardViewerIds && (
        <p className="flex items-start gap-1.5 text-xs text-muted-foreground max-w-3xl" data-testid="dashboard-grant-help">
          <LayoutDashboard className="w-3.5 h-3.5 mt-0.5 text-muted-foreground/75 shrink-0" aria-hidden="true" />
          <span>
            <strong className="font-semibold text-muted-foreground">Can see the Dashboard</strong>: {DASHBOARD_GRANT_HELP}
            {!canEditDashboardGrant && ' Only an admin can change it.'}
          </span>
        </p>
      )}

      {/* Alerts */}
      {error && (
        <div className="flex items-start gap-2 p-3 bg-red-50 dark:bg-red-500/15 border border-red-200 dark:border-red-500/30 rounded-lg text-sm text-red-700 dark:text-red-200">
          <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" /><span>{error}</span>
        </div>
      )}
      {successMsg && (
        <div className="flex items-start gap-2 p-3 bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/30 rounded-lg text-sm text-emerald-700 dark:text-emerald-200">
          <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" /><span>{successMsg}</span>
        </div>
      )}

      {/* FreshService exit, last step: nobody left to sync, so its members become our own. */}
      {freshServiceOff && counts.fs > 0 && (
        <div className="tp-card p-3.5 flex flex-wrap items-center gap-3" data-testid="make-local">
          <p className="min-w-0 flex-1 basis-72 text-sm text-foreground/85">
            FreshService is off for this workspace, but {counts.fs} member{counts.fs === 1 ? ' is' : 's are'} still listed as FreshService.
            <span className="block text-xs text-muted-foreground mt-0.5">
              Making them local lets you edit their details here. Tickets, sign-in, access and who is disabled stay as they are.
            </span>
          </p>
          {askMakeLocal ? (
            <div className="flex items-center gap-2">
              <button type="button" onClick={makeLocal} disabled={makingLocal} className="tp-focus-ring rounded-lg bg-primary px-3 py-1.5 text-sm font-semibold text-primary-foreground disabled:opacity-60">
                {makingLocal ? 'Working…' : `Yes, make ${counts.fs} local`}
              </button>
              <button type="button" onClick={() => setAskMakeLocal(false)} disabled={makingLocal} className="tp-focus-ring rounded-lg px-3 py-1.5 text-sm font-medium text-muted-foreground hover:bg-muted">Cancel</button>
            </div>
          ) : (
            <button type="button" onClick={() => setAskMakeLocal(true)} className="tp-focus-ring rounded-lg border border-input bg-card px-3 py-1.5 text-sm font-semibold text-foreground hover:bg-muted">
              Make them local
            </button>
          )}
        </div>
      )}

      {/* Add a person (v3.8.94): one box for both kinds of people. */}
      <div className="tp-card p-3.5 space-y-2">
        <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-foreground">
          <UserPlus className="w-4 h-4 text-blue-600 dark:text-blue-300" /> Add a person
          {currentWorkspace?.name && <span className="text-xs font-normal text-muted-foreground">to {currentWorkspace.name}</span>}
          <label className="ml-auto inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            Add as
            <select
              value={addMode}
              onChange={(e) => setAddMode(e.target.value)}
              aria-label="Add as"
              className="tp-focus-ring rounded-lg border border-input bg-card px-2 py-1 text-xs font-semibold text-foreground"
            >
              <option value="member">Local member — can be assigned Ticket Pulse tickets</option>
              {accessByEmail && ACCESS_OPTIONS.filter((o) => o.value).map((o) => (
                <option key={o.value} value={o.value} disabled={o.value === 'admin' && !isGlobalAdmin} title={o.description}>
                  App-only · {o.label}{o.value === 'admin' && !isGlobalAdmin ? ' (global admin only)' : ''}
                </option>
              ))}
            </select>
          </label>
        </div>
        <p className="text-[11px] text-muted-foreground">
          {addMode === 'member'
            ? 'They join the roster, can be assigned Ticket Pulse tickets and sign in with their Microsoft account.'
            : `Sign-in only with ${ACCESS_OPTIONS.find((o) => o.value === addMode)?.label || addMode} access — observers, execs, admin accounts. Not in any assignment pool, not in stats, invisible to the AI. You can also type a full e-mail address.`}
        </p>
        <DirectoryAdd
          mode={addMode}
          onGrant={(email, role) => workspaceAPI.grantAccess(wsId, email, role)}
          onAdded={(name, mode) => {
            if (mode && mode !== 'member') { flash(`${name} can now sign in (${ACCESS_OPTIONS.find((o) => o.value === mode)?.label || mode}).`); loadAccess(); }
            else { flash(`${name} added from the directory.`); load(); }
          }}
          onError={setError}
        />
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-12 text-muted-foreground/75">
          <Loader className="w-5 h-5 animate-spin mr-2" /> Loading members…
        </div>
      ) : (
        <div className="tp-card rounded-xl overflow-hidden">
          {/* Toolbar: search + filter chips with live counts */}
          <div className="flex flex-wrap items-center gap-2 border-b border-border bg-muted/30 px-3 py-2.5">
            <div className="relative w-full sm:w-64">
              <Search className="w-4 h-4 text-muted-foreground/75 absolute left-2.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
              <input
                value={searchQ}
                onChange={(e) => setSearchQ(e.target.value)}
                placeholder="Search name, email, location…"
                aria-label="Search members"
                className="w-full pl-8 pr-3 py-1.5 border border-input rounded-lg text-sm bg-card tp-focus-ring"
              />
            </div>
            <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Filter members">
              {FILTERS.filter(({ key }) => key !== 'fs' || showFs).map(({ key, label }) => (
                <button
                  key={key}
                  onClick={() => setFilter(key)}
                  aria-pressed={filter === key}
                  className={`tp-focus-ring px-2.5 py-1 rounded-full text-xs font-semibold border transition-colors ${
                    filter === key
                      ? 'bg-blue-600 text-white border-blue-600'
                      : 'bg-card text-muted-foreground border-border hover:border-input hover:bg-muted/50'
                  }`}
                >
                  {label} <span className={filter === key ? 'opacity-80' : 'text-muted-foreground/75'}>{counts[key]}</span>
                </button>
              ))}
            </div>
            <span className="ml-auto hidden md:inline text-xs text-muted-foreground/75">
              {rows.length} shown · click a column to sort
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-muted/50 text-[11px] font-bold uppercase tracking-wide text-muted-foreground">
                {table.getHeaderGroups().map((hg) => (
                  <tr key={hg.id}>
                    {hg.headers.map((header) => {
                      const sorted = header.column.getIsSorted();
                      const hideOnMobile = header.column.id === 'type' ? 'hidden md:table-cell'
                        : header.column.id === 'location' ? 'hidden lg:table-cell' : '';
                      return (
                        <th key={header.id} className={`px-3 py-2 ${hideOnMobile}`}>
                          <button
                            type="button"
                            onClick={header.column.getToggleSortingHandler()}
                            className="tp-focus-ring inline-flex items-center gap-1 rounded uppercase tracking-wide hover:text-foreground/85"
                          >
                            {flexRender(header.column.columnDef.header, header.getContext())}
                            {sorted === 'asc' ? <ArrowUp className="w-3 h-3" aria-hidden="true" />
                              : sorted === 'desc' ? <ArrowDown className="w-3 h-3" aria-hidden="true" />
                                : <ArrowUpDown className="w-3 h-3 opacity-40" aria-hidden="true" />}
                          </button>
                        </th>
                      );
                    })}
                    <th className="px-3 py-2 text-right">Actions</th>
                  </tr>
                ))}
              </thead>
              <tbody className="divide-y divide-border/60 bg-card">
                {table.getRowModel().rows.length === 0 && (
                  <tr>
                    <td colSpan={colSpanAll} className="px-3 py-8 text-center text-sm text-muted-foreground/75">
                      {searchQ ? `No members match “${searchQ}” in this filter.` : 'No members in this filter.'}
                    </td>
                  </tr>
                )}
                {table.getRowModel().rows.map((row) => {
                  const t = row.original;
                  const isLocal = t.origin === 'local';
                  const editing = editingId === t.id;
                  const guidanceOpen = guidanceId === t.id;
                  return (
                    <MemberTableRow
                      key={t.id}
                      row={row}
                      t={t}
                      colSpanAll={colSpanAll}
                      editing={editing}
                      editForm={editForm}
                      setEditForm={setEditForm}
                      onStartEdit={isLocal ? () => { setEditingId(t.id); setEditForm({ name: t.name || '', location: t.location || '', timezone: t.timezone || 'America/Vancouver' }); setError(null); } : null}
                      onCancelEdit={() => { setEditingId(null); setError(null); }}
                      onSaveEdit={() => saveEdit(t.id)}
                      saving={saving}
                      onToggle={() => toggleActive(t)}
                      onToggleAssignable={() => toggleAssignableOnly(t)}
                      assignableBusy={assignableBusyId === t.id}
                      onPhoto={() => setPhotoFor(t)}
                      toggling={togglingId === t.id}
                      onRevoke={t.origin === 'app' ? () => changeAccess(t, '') : null}
                      revoking={t.origin === 'app' && accessBusyEmail === t.email}
                      guidanceOpen={guidanceOpen}
                      guidanceDraft={guidanceDraft}
                      setGuidanceDraft={setGuidanceDraft}
                      onOpenGuidance={() => openGuidance(t)}
                      onCloseGuidance={() => setGuidanceId(null)}
                      onSaveGuidance={saveGuidance}
                      guidanceSaving={guidanceSaving}
                    />
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {photoFor && (
        <PhotoUploadDialog
          title={`Photo for ${photoFor.name}`}
          initialPhotoUrl={photoFor.photoUrl || null}
          busy={photoBusy}
          onSave={async (dataUrl) => {
            setPhotoBusy(true);
            try {
              await settingsAPI.uploadTechnicianPhoto(photoFor.id, dataUrl);
              setPhotoFor(null);
              await load();
            } catch (err) {
              setError(err.response?.data?.message || err.message || 'Could not save the photo');
            } finally {
              setPhotoBusy(false);
            }
          }}
          onRevert={async () => {
            setPhotoBusy(true);
            try {
              await settingsAPI.revertTechnicianPhoto(photoFor.id);
              setPhotoFor(null);
              await load();
            } catch (err) {
              setError(err.response?.data?.message || err.message || 'Could not revert the photo');
            } finally {
              setPhotoBusy(false);
            }
          }}
          onClose={() => setPhotoFor(null)}
        />
      )}
      {canEditDashboardGrant && wsId && <AccessHistory workspaceId={wsId} />}
    </div>
  );
}

function MemberTableRow({
  row, t, colSpanAll, editing, editForm, setEditForm, onStartEdit, onCancelEdit, onSaveEdit, saving,
  onToggle, toggling, guidanceOpen, guidanceDraft, setGuidanceDraft, onOpenGuidance, onCloseGuidance, onSaveGuidance, guidanceSaving,
  onRevoke = null, revoking = false, onPhoto = null, onToggleAssignable = null, assignableBusy = false,
}) {
  const appOnly = t.origin === 'app';
  return (
    <>
      <tr className={`transition-colors hover:bg-muted/35 ${t.isActive || t.assignableOnly ? '' : 'opacity-70'}`}>
        {row.getVisibleCells().map((cell) => {
          const hideOnMobile = cell.column.id === 'type' ? 'hidden md:table-cell'
            : cell.column.id === 'location' ? 'hidden lg:table-cell' : '';
          return (
            <td key={cell.id} className={`px-3 py-2 ${hideOnMobile}`}>
              {flexRender(cell.column.columnDef.cell, cell.getContext())}
            </td>
          );
        })}
        <td className="px-3 py-2">
          <div className="flex items-center justify-end gap-0.5">
            {appOnly && (
              <button onClick={onRevoke} disabled={revoking} title="Remove app access" aria-label={`Remove app access for ${t.name}`}
                className="p-1.5 rounded-lg tp-focus-ring text-muted-foreground/75 hover:text-red-600 dark:hover:text-red-300 hover:bg-red-50 dark:hover:bg-red-500/15">
                {revoking ? <Loader className="w-4 h-4 animate-spin" /> : <PowerOff className="w-4 h-4" />}
              </button>
            )}
            {!appOnly && t.isActive && onPhoto && (
              <button onClick={onPhoto} title="Upload a photo for this person (replaces the directory photo)"
                className="p-1.5 rounded-lg tp-focus-ring text-muted-foreground/75 hover:text-blue-600 dark:hover:text-blue-300 hover:bg-blue-50 dark:hover:bg-blue-500/10">
                <Camera className="w-4 h-4" />
              </button>
            )}
            {!appOnly && t.isActive && !guidanceOpen && (
              <button onClick={onOpenGuidance} title={t.routingGuidance ? 'Edit AI routing note' : 'Add AI routing note (e.g. reduced capacity)'}
                className={`p-1.5 rounded-lg tp-focus-ring ${t.routingGuidance ? 'text-violet-600 dark:text-violet-300 hover:text-violet-800 dark:hover:text-violet-200' : 'text-muted-foreground/75 hover:text-violet-600 dark:hover:text-violet-300'}`}>
                <Brain className="w-4 h-4" />
              </button>
            )}
            {!appOnly && onStartEdit && t.isActive && !editing && (
              <button onClick={onStartEdit} title="Edit name / location / timezone" className="p-1.5 text-muted-foreground/75 hover:text-blue-600 dark:hover:text-blue-300 rounded-lg tp-focus-ring">
                <Pencil className="w-4 h-4" />
              </button>
            )}
            {!appOnly && !t.isActive && onToggleAssignable && (
              <button
                onClick={onToggleAssignable}
                disabled={assignableBusy}
                aria-pressed={t.assignableOnly === true}
                aria-label={`Assignable only for ${t.name}`}
                title={t.assignableOnly
                  ? 'Assignable only is on — can own tickets, not counted in team numbers. Click to turn off.'
                  : 'Assignable only — can own tickets, not counted in team numbers'}
                className={`p-1.5 rounded-lg tp-focus-ring ${t.assignableOnly ? 'text-primary hover:bg-primary/10' : 'text-muted-foreground/75 hover:text-primary'}`}
              >
                {assignableBusy ? <Activity className="w-4 h-4 animate-spin" aria-hidden="true" /> : <UserCheck className="w-4 h-4" aria-hidden="true" />}
              </button>
            )}
            {!appOnly && <button onClick={onToggle} disabled={toggling} title={t.isActive ? 'Disable' : 'Re-enable'}
              className={`p-1.5 rounded-lg tp-focus-ring ${t.isActive ? 'text-muted-foreground/75 hover:text-red-600 dark:hover:text-red-300' : 'text-emerald-600 dark:text-emerald-300 hover:text-emerald-700 dark:hover:text-emerald-200'}`}>
              {toggling ? <Loader className="w-4 h-4 animate-spin" /> : t.isActive ? <PowerOff className="w-4 h-4" /> : <Power className="w-4 h-4" />}
            </button>}
          </div>
        </td>
      </tr>

      {/* Expanded editors render as a full-width row directly under the member */}
      {editing && (
        <tr className="bg-blue-50/40 dark:bg-blue-500/10">
          <td colSpan={colSpanAll} className="px-3 py-3">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input value={editForm.name} onChange={(e) => setEditForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="Name" className="px-3 py-2 border border-input rounded-lg text-sm tp-focus-ring" />
              <input value={editForm.location} onChange={(e) => setEditForm((f) => ({ ...f, location: e.target.value }))}
                placeholder="Location" className="px-3 py-2 border border-input rounded-lg text-sm tp-focus-ring" />
              <select value={editForm.timezone} onChange={(e) => setEditForm((f) => ({ ...f, timezone: e.target.value }))}
                className="px-3 py-2 border border-input rounded-lg text-sm bg-card tp-focus-ring">
                {COMMON_TIMEZONES.map((tz) => <option key={tz} value={tz}>{tz}</option>)}
              </select>
            </div>
            <div className="flex items-center gap-2 mt-2.5">
              <button onClick={onSaveEdit} disabled={saving}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-primary text-primary-foreground rounded-lg text-xs font-medium hover:bg-primary/90 disabled:opacity-60 tp-focus-ring">
                {saving ? <Loader className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />} Save
              </button>
              <button onClick={onCancelEdit} className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground tp-focus-ring rounded-lg">
                <X className="w-3.5 h-3.5" /> Cancel
              </button>
            </div>
          </td>
        </tr>
      )}
      {guidanceOpen && (
        <tr className="bg-violet-50/40 dark:bg-violet-500/10">
          <td colSpan={colSpanAll} className="px-3 py-3">
            <textarea
              value={guidanceDraft}
              onChange={(e) => setGuidanceDraft?.(e.target.value)}
              rows={2}
              maxLength={500}
              placeholder="e.g. Reduced ticket capacity — only recommend for a significantly stronger skill match or their specialty categories."
              className="w-full px-2.5 py-1.5 border border-violet-200 dark:border-violet-500/30 rounded-lg text-xs tp-focus-ring"
              autoFocus
            />
            <div className="flex items-center gap-2 mt-1.5">
              <button onClick={onSaveGuidance} disabled={guidanceSaving}
                className="inline-flex items-center gap-1 px-2.5 py-1 bg-violet-600 text-white rounded-lg text-[11px] font-semibold hover:bg-violet-700 disabled:opacity-60 tp-focus-ring">
                {guidanceSaving ? <Loader className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" />} Save note
              </button>
              <button onClick={onCloseGuidance} className="text-[11px] text-muted-foreground hover:text-foreground tp-focus-ring rounded px-1.5 py-1">Cancel</button>
              <span className="ml-auto text-[10px] text-muted-foreground/75">The AI treats this as a standing instruction from the team lead</span>
            </div>
          </td>
        </tr>
      )}
    </>
  );
}
