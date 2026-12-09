import { useEffect, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { searchAPI } from '../../services/api';
import { Switch } from '../ui/switch';
import { clearSearchSettingsCache } from '../search/useSearchSettings';

/**
 * Settings → Search. Which areas the header search and the results page look
 * through in this workspace, and where the results page starts (history).
 * Saves straight away on every change; a failed save rolls the control back.
 * Tickets are always searched, so they have no switch.
 */
const AREAS = [
  { id: 'conversations', label: 'In conversations', help: 'Words inside replies, internal notes and descriptions' },
  { id: 'similar', label: 'Similar meaning', help: 'AI match by meaning, for when the words differ' },
  { id: 'knowledge', label: 'Knowledge', help: 'Published articles (shown to people who can open them)' },
  { id: 'pages', label: 'Pages & settings', help: 'Quick links to app pages and settings sections' },
  { id: 'requesters', label: 'Requesters', help: 'People who raise tickets' },
  { id: 'agents', label: 'Agents', help: 'Technicians in this workspace' },
  { id: 'tasks', label: 'Tasks', help: 'Tasks on tickets' },
  { id: 'departments', label: 'Departments', help: 'Departments from the directory' },
];

export default function SearchSettingsSection() {
  const [settings, setSettings] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [saved, setSaved] = useState(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    Promise.resolve()
      .then(() => searchAPI.getSettings())
      .then((res) => {
        const d = res?.data?.data ?? res?.data ?? {};
        if (alive.current) setSettings({ areas: { ...(d.areas || {}) }, defaultHistory: d.defaultHistory === 'all' ? 'all' : 'recent' });
      })
      .catch((e) => { if (alive.current) setError(e.response?.data?.message || e.message); });
    return () => { alive.current = false; };
  }, []);

  const save = async (next) => {
    if (busy) return;
    const previous = settings;
    setSettings(next);
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const res = await searchAPI.updateSettings(next);
      clearSearchSettingsCache();
      if (!alive.current) return;
      const d = res?.data?.data ?? res?.data;
      if (d?.areas) setSettings({ areas: { ...d.areas }, defaultHistory: d.defaultHistory === 'all' ? 'all' : 'recent' });
      setSaved(true);
    } catch (e) {
      if (!alive.current) return;
      setSettings(previous);
      setError(e.response?.data?.message || e.message);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const loading = settings === null;

  return (
    <section className="tp-card rounded-xl p-4" aria-label="Search">
      <div className="flex items-center gap-2 mb-1">
        <Search className="w-4 h-4 text-primary" aria-hidden="true" />
        <h3 className="text-sm font-bold text-foreground">Search</h3>
        {saved && <span className="ml-auto text-xs text-muted-foreground animate-fadeIn" role="status">Saved</span>}
      </div>
      <p className="text-xs text-muted-foreground mb-3">
        What the header search and the results page look through in this workspace. Tickets are always searched.
      </p>

      <ul className="divide-y divide-border">
        {AREAS.map((a) => {
          const on = settings?.areas?.[a.id] !== false;
          return (
            <li key={a.id} className="flex items-start justify-between gap-3 py-2.5">
              <div className="min-w-0">
                <label htmlFor={`search-area-${a.id}`} className="block cursor-pointer text-sm font-semibold text-foreground/85">{a.label}</label>
                <p className="text-xs text-muted-foreground mt-0.5">{a.help}</p>
              </div>
              <Switch
                id={`search-area-${a.id}`}
                checked={on}
                aria-label={`${a.label} ${on ? 'on' : 'off'}`}
                onCheckedChange={(v) => save({ ...settings, areas: { ...settings.areas, [a.id]: v } })}
                disabled={loading || busy}
              />
            </li>
          );
        })}
      </ul>

      <div className="mt-3 pt-3 border-t border-border flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <label htmlFor="search-default-history" className="block text-sm font-semibold text-foreground/85">Results page starts on</label>
          <p className="text-xs text-muted-foreground mt-0.5">People can still widen or narrow it on the page.</p>
        </div>
        <select
          id="search-default-history"
          value={settings?.defaultHistory || 'recent'}
          onChange={(e) => save({ ...settings, defaultHistory: e.target.value })}
          disabled={loading || busy}
          className="tp-focus-ring h-9 rounded-md border border-input bg-card px-2 text-sm text-foreground"
        >
          <option value="recent">Open tickets + last 12 months</option>
          <option value="all">All history</option>
        </select>
      </div>

      {error && <p className="text-xs text-red-600 dark:text-red-300 mt-2" role="alert">{error}</p>}
    </section>
  );
}
