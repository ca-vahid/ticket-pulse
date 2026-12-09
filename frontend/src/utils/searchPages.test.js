import { describe, it, expect } from 'vitest';
import { buildSearchPages, matchSearchPages } from './searchPages';
import { ALL_SETTINGS_NAV_ITEMS } from '../pages/settingsNav';

const superAdmin = { role: 'admin' };
const member = { role: 'user' };
const agent = { role: 'agent' };

const isSection = (p) => p.group.startsWith('Settings ›');
const ids = (pages) => pages.filter((p) => !isSection(p)).map((p) => p.id).sort();
const settingsIds = (pages) => pages.filter(isSection).map((p) => p.path.replace('/settings#', '')).sort();

const EVERYONE = ['approvals', 'availability', 'mail-alerts', 'mail-review', 'oncall', 'profile', 'tickets'];
const VIEW = ['analytics', 'dashboard', 'knowledge', 'timeline'];
const ADMIN_ONLY = ['assignments', 'map', 'onboarding', 'settings', 'workflows'];

describe('buildSearchPages', () => {
  it('super admin sees every page and every settings section', () => {
    const pages = buildSearchPages({ user: superAdmin, wsRole: 'admin', canSeeDashboard: false });
    expect(ids(pages)).toEqual([...EVERYONE, ...VIEW, ...ADMIN_ONLY].sort());
    expect(settingsIds(pages)).toEqual(ALL_SETTINGS_NAV_ITEMS.map((i) => i.id).sort());
  });

  it('workspace admin sees the same pages but not global-only settings', () => {
    const pages = buildSearchPages({ user: member, wsRole: 'admin', canSeeDashboard: false });
    expect(ids(pages)).toEqual([...EVERYONE, ...VIEW, ...ADMIN_ONLY].sort());
    expect(settingsIds(pages)).toEqual(ALL_SETTINGS_NAV_ITEMS.filter((i) => i.minRole !== 'global').map((i) => i.id).sort());
    expect(settingsIds(pages)).not.toContain('freshservice');
  });

  it('reviewer gets the ticket surface only', () => {
    const pages = buildSearchPages({ user: member, wsRole: 'reviewer', canSeeDashboard: false });
    expect(ids(pages)).toEqual(EVERYONE);
  });

  it('standard (viewer) gets the ticket surface only, no Knowledge', () => {
    const pages = buildSearchPages({ user: member, wsRole: 'viewer', canSeeDashboard: false });
    expect(ids(pages)).toEqual(EVERYONE);
    expect(ids(pages)).not.toContain('knowledge');
  });

  it('read-only gets the watch pages but no Settings or admin pages', () => {
    const pages = buildSearchPages({ user: member, wsRole: 'readonly', canSeeDashboard: false });
    expect(ids(pages)).toEqual([...EVERYONE, ...VIEW].sort());
    expect(settingsIds(pages)).toEqual([]);
  });

  it('agent without the Dashboard grant', () => {
    const pages = buildSearchPages({ user: agent, wsRole: null, canSeeDashboard: false });
    expect(ids(pages)).toEqual([...EVERYONE, 'competencies'].sort());
    expect(ids(pages)).not.toContain('dashboard');
  });

  it('agent with the Dashboard grant sees the Dashboard only', () => {
    const pages = buildSearchPages({ user: agent, wsRole: null, canSeeDashboard: true });
    expect(ids(pages)).toEqual([...EVERYONE, 'competencies', 'dashboard'].sort());
    expect(ids(pages)).not.toContain('analytics');
  });

  it('standard member with the Dashboard grant sees the Dashboard', () => {
    const pages = buildSearchPages({ user: member, wsRole: 'viewer', canSeeDashboard: true });
    expect(ids(pages)).toContain('dashboard');
    expect(ids(pages)).not.toContain('timeline');
  });

  it('settings only for workspace admins', () => {
    for (const [user, wsRole] of [[member, 'viewer'], [member, 'reviewer'], [member, 'readonly'], [agent, null], [member, null]]) {
      expect(settingsIds(buildSearchPages({ user, wsRole, canSeeDashboard: true }))).toEqual([]);
    }
    expect(settingsIds(buildSearchPages({ user: member, wsRole: 'admin', canSeeDashboard: false })).length).toBeGreaterThan(0);
  });

  it('settings rows deep link with a hash and a Settings group', () => {
    const pages = buildSearchPages({ user: superAdmin, wsRole: 'admin', canSeeDashboard: false });
    const row = pages.find((p) => p.path === '/settings#ticket-mailboxes');
    expect(row.group).toBe('Settings › Integrations');
    expect(row.label).toBe('Ticket Mailboxes');
    expect(row.icon).toBeTruthy();
  });

  it('returns nothing without a user', () => {
    expect(buildSearchPages({ user: null, wsRole: null, canSeeDashboard: false })).toEqual([]);
  });
});

describe('matchSearchPages', () => {
  const pages = buildSearchPages({ user: superAdmin, wsRole: 'admin', canSeeDashboard: false });

  it('"mailbox" ranks Ticket mailboxes first', () => {
    const out = matchSearchPages(pages, 'mailbox');
    expect(out[0].label).toBe('Ticket Mailboxes');
  });

  it('empty q returns []', () => {
    expect(matchSearchPages(pages, '')).toEqual([]);
    expect(matchSearchPages(pages, '   ')).toEqual([]);
  });

  it('scores label prefix above word prefix above keyword above contains', () => {
    const sample = [
      { id: 'a', label: 'Zeta Report', group: 'Pages', keywords: [] },
      { id: 'b', label: 'Report Zeta', group: 'Pages', keywords: [] },
      { id: 'c', label: 'Other', group: 'Pages', keywords: ['reports'] },
      { id: 'd', label: 'Xreport', group: 'Pages', keywords: [] },
      { id: 'e', label: 'Other two', group: 'Reports area', keywords: [] },
    ];
    const out = matchSearchPages(sample, 'report');
    expect(out.map((p) => [p.id, p.score])).toEqual([['b', 100], ['a', 80], ['c', 60], ['d', 40], ['e', 20]]);
  });

  it('ties break by label and the limit applies', () => {
    const sample = [
      { id: '1', label: 'Beta', group: 'g', keywords: [] },
      { id: '2', label: 'Alpha', group: 'g', keywords: [] },
    ];
    expect(matchSearchPages(sample, 'a', 50).map((p) => p.label)).toEqual(['Alpha', 'Beta']);
    expect(matchSearchPages(sample, 'a', 1)).toHaveLength(1);
  });
});
