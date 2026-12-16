/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

// Emergency ISP information (QA 12-15 item 3): the On-call page's second tab.
// Synthetic values only (invented providers, 555 numbers, documentation IPs).

const isp = vi.hoisted(() => ({
  access: vi.fn(),
  sites: vi.fn(),
  history: vi.fn(),
  importText: vi.fn(),
  saveSection: vi.fn(),
  saveDetails: vi.fn(),
  verify: vi.fn(),
  scrub: vi.fn(),
}));
const urgent = vi.hoisted(() => ({ getOnCall: vi.fn(), myCoverRequests: vi.fn(), respondCoverRequest: vi.fn() }));
vi.mock('../../../services/ispInfoApi', () => ({ ispInfoAPI: isp, default: isp }));
vi.mock('../../../services/api', () => ({ urgentResponseAPI: urgent }));
vi.mock('../../AppHeader', () => ({ default: () => null }));
vi.mock('../../nav/MobileTabBar', () => ({ default: () => null }));
vi.mock('../../../hooks/useRequesterPhoto', () => ({ useRequesterPhoto: () => null }));

const { default: IspInfoTab } = await import('./IspInfoTab');
const { default: OnCall } = await import('../../../pages/OnCall');

const SITE = (over = {}) => ({
  id: 1,
  slug: 'riverton-bc',
  name: 'Riverton',
  heading: 'Riverton, BC',
  region: 'BC',
  country: 'Canada',
  group: 'canada',
  owner: null,
  pageInfo: { lastVerified: '15 Jan 2026', nextReview: 'YYYY-MM-DD' },
  lastVerifiedAt: '2026-01-15T12:00:00.000Z',
  nextReviewAt: null,
  sections: [
    { id: 's1', kind: 'summary', title: 'Site Summary', blocks: [{ id: 'b1', type: 'fields', title: null, fields: [{ key: 'Address', value: '100 Example St.' }, { key: 'Key holder', value: 'Facilities desk' }] }] },
    {
      id: 's2', kind: 'quicklook', title: 'Outage Quick Look', blocks: [{
        id: 'b2', type: 'fields', title: null, fields: [
          { key: 'Primary ISP (Provider + circuit name)', value: 'Northwind Fibre + NWF-0001' },
          { key: 'Primary ISP support', value: '📞 1-800-555-0199 · https://support.example.com · 🔐 Vault: Northwind portal' },
          { key: 'Secondary ISP (Provider + circuit name)', value: 'Contoso Cable + CC-77' },
          { key: 'Secondary ISP support', value: '📞 1-800-555-0142' },
          { key: 'Failover Internet (SD-WAN)', value: 'Active- Failover' },
          { key: 'Failover STS', value: 'NOT CONFIGURED' },
          { key: 'Known issues / historical flakiness', value: '' },
          { key: 'Demarc location', value: '4th floor server room' },
        ],
      }],
    },
    {
      id: 's3', kind: 'isp', title: 'ISP A (Primary)', blocks: [
        { id: 'b3', type: 'fields', title: 'Provider & Circuit Info', fields: [{ key: 'Account number', value: '000-0000000000-0' }, { key: 'Support PIN / verification info', redacted: true, vault: null }] },
        { id: 'b4', type: 'table', title: 'WAN interface mapping', columns: ['Interface', 'IP / mode'], rows: [['Port #6', '192.0.2.10']], redactedColumns: ['Wi-Fi key'] },
        { id: 'b5', type: 'fields', title: 'Optional / conditional circuit fields', fields: [{ key: 'PPPoE password (only if PPPoE)', redacted: true, vault: 'Northwind PPPoE' }] },
      ],
    },
    { id: 's4', kind: 'attachments', title: 'Attachments & References', blocks: [{ id: 'b6', type: 'list', title: null, items: ['Network diagram'] }] },
  ],
  ...over,
});
const SITES = [SITE(), SITE({ id: 2, slug: 'port-example-aus', name: 'Port Example', heading: 'Port Example, AUS', region: 'AUS', country: 'AUS', group: 'international' })];

function LocationProbe() {
  const loc = useLocation();
  return <span data-testid="location">{loc.search}</span>;
}

function renderTab({ canEdit = false, slug = null } = {}) {
  isp.sites.mockResolvedValue({ data: { sites: SITES, canEdit } });
  const onSelect = vi.fn();
  render(<MemoryRouter><IspInfoTab selectedSlug={slug} onSelect={onSelect} onCount={vi.fn()} /></MemoryRouter>);
  return { onSelect };
}

beforeEach(() => {
  vi.clearAllMocks();
  isp.history.mockResolvedValue({ data: [{ id: 1, action: 'edit', sectionTitle: 'Site Summary', actor: 'Admin Person', at: '2026-12-15T18:00:00Z' }] });
});
afterEach(() => cleanup());

describe('the ISP tab', () => {
  test('lists offices grouped, opens the first, and shows the quick look with call links', async () => {
    renderTab();
    const view = await screen.findByTestId('isp-site');
    expect(within(view).getByRole('heading', { level: 2 })).toHaveTextContent('Riverton');
    const nav = screen.getByRole('navigation', { name: 'Office locations' });
    expect(within(nav).getByText('Canada')).toBeInTheDocument();
    expect(within(nav).getByText('International')).toBeInTheDocument();
    const primary = screen.getByTestId('isp-provider-primary');
    expect(within(primary).getByText('Northwind Fibre')).toBeInTheDocument();
    expect(within(primary).getByRole('link', { name: /Call Northwind Fibre support/ })).toHaveAttribute('href', 'tel:+18005550199');
    expect(within(primary).getByRole('link', { name: /Support portal/ })).toHaveAttribute('href', 'https://support.example.com');
    expect(within(primary).getByText('Northwind portal')).toBeInTheDocument();
    expect(within(screen.getByTestId('isp-provider-secondary')).getByRole('link', { name: /Call Contoso Cable support/ })).toHaveAttribute('href', 'tel:+18005550142');
    expect(screen.getByText('Active- Failover')).toBeInTheDocument();
    expect(screen.getByText('4th floor server room')).toBeInTheDocument();
    expect(screen.getByTestId('isp-no-secrets')).toHaveTextContent('No secrets on this page');
  });

  test('a Copy button beside each support number copies it as written', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderTab();
    await screen.findByTestId('isp-site');
    const primary = screen.getByTestId('isp-provider-primary');
    fireEvent.click(within(primary).getByRole('button', { name: 'Copy 1-800-555-0199' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('1-800-555-0199'));
    expect(await within(primary).findByText('Copied')).toBeInTheDocument();
    expect(within(screen.getByTestId('isp-provider-secondary')).getByRole('button', { name: 'Copy 1-800-555-0142' })).toBeInTheDocument();
  });

  test('every section and row is drawn; credentials show as vault entries', async () => {
    renderTab();
    await screen.findByTestId('isp-site');
    expect(screen.getByText('Facilities desk')).toBeInTheDocument();
    expect(screen.getAllByText('000-0000000000-0').length).toBeGreaterThan(0);
    expect(screen.getAllByText('192.0.2.10').length).toBeGreaterThan(0);
    expect(screen.getByText('Network diagram')).toBeInTheDocument();
    expect(screen.getAllByText('In the vault').length).toBeGreaterThan(0);
    expect(screen.getByText('Northwind PPPoE')).toBeInTheDocument();
    expect(screen.getByText(/Wi-Fi key not shown/)).toBeInTheDocument();
  });

  test('a reader sees no edit, import or verify controls', async () => {
    renderTab({ canEdit: false });
    await screen.findByTestId('isp-site');
    expect(screen.queryByRole('button', { name: /^Edit/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Import from Confluence export/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Mark as verified/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'History' }));
    expect(await screen.findByText('Admin Person', { exact: false })).toBeInTheDocument();
  });

  test('picking an office asks for it', async () => {
    const { onSelect } = renderTab();
    await screen.findByTestId('isp-site');
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Office locations' })).getByText('Port Example'));
    expect(onSelect).toHaveBeenCalledWith('port-example-aus');
  });

  test('an admin edits a section; a refused save shows the server message', async () => {
    renderTab({ canEdit: true });
    await screen.findByTestId('isp-site');
    expect(screen.getAllByRole('button', { name: /Import from Confluence export/ }).length).toBeGreaterThan(0);
    isp.saveSection.mockRejectedValueOnce(new Error("Passwords, PINs and keys stay in the vault. Put the vault entry's name instead, then save again (Notes)."));
    fireEvent.click(screen.getByRole('button', { name: 'Edit Site Summary' }));
    const value = await screen.findByLabelText('Value of Key holder');
    fireEvent.change(value, { target: { value: 'Night guard' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByTestId('isp-editor-error')).toHaveTextContent('stay in the vault');
    const saved = SITE();
    saved.sections[0].blocks[0].fields[1].value = 'Night guard';
    isp.saveSection.mockResolvedValueOnce({ data: saved });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByTestId('isp-note')).toHaveTextContent('Saved Site Summary.'));
    expect(isp.saveSection).toHaveBeenLastCalledWith(1, 's1', expect.objectContaining({ title: 'Site Summary' }));
    expect(screen.getByText('Night guard')).toBeInTheDocument();
  });

  test('the editor offers a vault-name box, not a value box, for a credential field', async () => {
    renderTab({ canEdit: true });
    await screen.findByTestId('isp-site');
    fireEvent.click(screen.getByRole('button', { name: 'Edit ISP A (Primary)' }));
    expect(await screen.findByLabelText('Vault entry for Support PIN / verification info')).toBeInTheDocument();
    expect(screen.queryByLabelText('Value of Support PIN / verification info')).toBeNull();
  });

  test('import: preview first (names of left-out fields only), then import', async () => {
    renderTab({ canEdit: true });
    await screen.findByTestId('isp-site');
    isp.importText.mockResolvedValueOnce({
      data: {
        dryRun: true, sites: 2, contents: 2, sections: 10, rows: 40, creates: 0, replaces: 2, missingFromContents: [], notInFile: [],
        perSite: [{ slug: 'riverton-bc', name: 'Riverton, BC', sections: 6, rows: 30, existing: true }, { slug: 'port-example-aus', name: 'Port Example, AUS', sections: 4, rows: 10, existing: true }],
        dropped: { count: 3, fieldNames: ['PPPoE password (only if PPPoE)', 'Support PIN / verification info'] },
      },
    });
    fireEvent.click(screen.getAllByRole('button', { name: /Import from Confluence export/ })[0]);
    const file = new File(['# synthetic export'], 'isp.md', { type: 'text/markdown' });
    fireEvent.change(await screen.findByLabelText('Confluence export file'), { target: { files: [file] } });
    const preview = await screen.findByTestId('isp-import-preview');
    expect(preview).toHaveTextContent('2 sites');
    expect(preview).toHaveTextContent('PPPoE password (only if PPPoE), Support PIN / verification info');
    expect(isp.importText).toHaveBeenCalledWith('# synthetic export', { dryRun: true, extraSecrets: [], forgetSecrets: [], overwriteEdited: false });
    isp.importText.mockResolvedValueOnce({ data: { dryRun: false, imported: true, sites: 2 } });
    fireEvent.click(screen.getByRole('button', { name: 'Import 2 sites' }));
    expect(await screen.findByTestId('isp-import-done')).toHaveTextContent('Imported 2 sites');
    expect(isp.importText).toHaveBeenLastCalledWith('# synthetic export', { dryRun: false, extraSecrets: [], forgetSecrets: [], overwriteEdited: false });
  });

  test('an empty workspace invites the admin to import', async () => {
    isp.sites.mockResolvedValue({ data: { sites: [], canEdit: true } });
    render(<MemoryRouter><IspInfoTab selectedSlug={null} onSelect={vi.fn()} onCount={vi.fn()} /></MemoryRouter>);
    expect(await screen.findByText('No ISP information yet')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Import from Confluence export/ })).toBeInTheDocument();
  });
});

describe('review 15 Dec', () => {
  test('import: "also treat as secret" re-runs the preview with the ticked name and shows what it matched; edited sites need an explicit overwrite', async () => {
    renderTab({ canEdit: true });
    await screen.findByTestId('isp-site');
    const base = {
      dryRun: true, sites: 1, contents: 1, sections: 2, rows: 5, creates: 0, replaces: 0, missingFromContents: [], notInFile: [], headingWarnings: [{ heading: 'Riverton Annex', mergedInto: 'Riverton, BC' }],
      perSite: [{ slug: 'riverton-bc', name: 'Riverton, BC', sections: 2, rows: 5, existing: true, editedSinceImport: true, willSkip: true }],
      dropped: { count: 0, fieldNames: [] }, editedSinceImport: ['Riverton, BC'], extraSecrets: [],
      fieldsBySite: [{ slug: 'riverton-bc', name: 'Riverton, BC', sections: [{ title: 'ISP A – Northwind (Failover)', fields: ['Provider', 'Service ID'] }] }],
    };
    isp.importText.mockResolvedValueOnce({ data: base });
    fireEvent.click(screen.getAllByRole('button', { name: /Import from Confluence export/ })[0]);
    fireEvent.change(await screen.findByLabelText('Confluence export file'), { target: { files: [new File(['# synthetic'], 'isp.md')] } });
    await screen.findByTestId('isp-import-preview');
    expect(screen.getByTestId('isp-import-heading-warnings')).toHaveTextContent('Riverton Annex');
    expect(screen.getByRole('button', { name: /^Import/ })).toBeDisabled(); // the only site would be skipped
    isp.importText.mockResolvedValueOnce({ data: { ...base, extraSecrets: [{ siteSlug: 'riverton-bc', section: 'isp a – northwind (failover)', field: 'service id', matched: 1 }] } });
    fireEvent.click(screen.getByLabelText('Treat Service ID in Riverton, BC, ISP A – Northwind (Failover) as secret'));
    await waitFor(() => expect(screen.getByTestId('isp-import-extra-applied')).toHaveTextContent('left out (1)'));
    expect(isp.importText).toHaveBeenLastCalledWith('# synthetic', { dryRun: true, extraSecrets: [{ siteSlug: 'riverton-bc', section: 'ISP A – Northwind (Failover)', field: 'Service ID' }], forgetSecrets: [], overwriteEdited: false });
    isp.importText.mockResolvedValueOnce({ data: { ...base, perSite: [{ ...base.perSite[0], willSkip: false }] } });
    fireEvent.click(screen.getByLabelText(/Overwrite edited sites too/));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Import 1 site' })).toBeEnabled());
    isp.importText.mockResolvedValueOnce({ data: { dryRun: false, imported: true, sites: 1, importedSites: 1, skipped: [] } });
    fireEvent.click(screen.getByRole('button', { name: 'Import 1 site' }));
    await screen.findByTestId('isp-import-done');
    expect(isp.importText).toHaveBeenLastCalledWith('# synthetic', expect.objectContaining({ dryRun: false, overwriteEdited: true, extraSecrets: [expect.objectContaining({ field: 'Service ID' })] }));
  });

  test('the table editor shows a secret cell as "will be removed" with Clear, and empties it on save', async () => {
    const site = SITE();
    site.sections[2].blocks[1] = { id: 'b4', type: 'table', title: 'Wi-Fi', columns: ['Name', 'Value'], rows: [['Guest password', 'typed-SYNTH'], ['Staff password', '🔐 Vault: Staff Wi-Fi']] };
    isp.sites.mockResolvedValue({ data: { sites: [site], canEdit: true } });
    render(<MemoryRouter><IspInfoTab selectedSlug={null} onSelect={vi.fn()} onCount={vi.fn()} /></MemoryRouter>);
    await screen.findByTestId('isp-site');
    fireEvent.click(screen.getByRole('button', { name: 'Edit ISP A (Primary)' }));
    const cell = await screen.findByTestId('isp-secret-cell');
    expect(cell).toHaveTextContent('Secret — will be removed on save');
    expect(screen.queryByDisplayValue('typed-SYNTH')).toBeNull();
    expect(screen.getByDisplayValue('🔐 Vault: Staff Wi-Fi')).toBeInTheDocument();
    isp.saveSection.mockResolvedValueOnce({ data: site });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(isp.saveSection).toHaveBeenCalled());
    const sent = isp.saveSection.mock.calls[0][2];
    expect(JSON.stringify(sent)).not.toContain('typed-SYNTH');
    expect(sent.blocks[1].rows[1][1]).toBe('🔐 Vault: Staff Wi-Fi');
  });

  test('admins can remove a value everywhere from the History sheet', async () => {
    renderTab({ canEdit: true });
    await screen.findByTestId('isp-site');
    fireEvent.click(screen.getByRole('button', { name: 'History' }));
    isp.scrub.mockResolvedValueOnce({ data: { site: SITE(), removed: 1, historyRows: 2, historyValues: 3 } });
    fireEvent.change(await screen.findByLabelText('Field name to remove'), { target: { value: 'Service ID' } });
    fireEvent.click(screen.getByRole('button', { name: 'Remove everywhere' }));
    expect(await screen.findByText(/Removed 1 from the sheet and 3 from 2 history entries/)).toBeInTheDocument();
    expect(isp.scrub).toHaveBeenCalledWith(1, { field: 'Service ID', section: null });
  });

  test('tel: links only in phone-ish fields; not in lists', async () => {
    const site = SITE();
    site.sections[3].blocks[0].items = ['Call 1-800-555-0123 for the LOA'];
    isp.sites.mockResolvedValue({ data: { sites: [site], canEdit: false } });
    render(<MemoryRouter><IspInfoTab selectedSlug={null} onSelect={vi.fn()} onCount={vi.fn()} /></MemoryRouter>);
    await screen.findByTestId('isp-site');
    expect(screen.getByText('Call 1-800-555-0123 for the LOA').closest('a')).toBeNull();
  });
});

describe('review round 2', () => {
  test('a remembered scrub starts ticked; unticking it sends forgetSecrets', async () => {
    renderTab({ canEdit: true });
    await screen.findByTestId('isp-site');
    const base = {
      dryRun: true, sites: 1, contents: 1, sections: 1, rows: 2, creates: 0, replaces: 1, missingFromContents: [], notInFile: [], headingWarnings: [],
      perSite: [{ slug: 'riverton-bc', name: 'Riverton, BC', sections: 1, rows: 2, existing: true }], dropped: { count: 1, fieldNames: ['Service ID'] },
      editedSinceImport: [], extraSecrets: [], fieldsBySite: [],
      rememberedSecrets: [{ siteSlug: 'riverton-bc', section: 'ISP A', field: 'Service ID', applied: true }],
    };
    isp.importText.mockResolvedValue({ data: base });
    fireEvent.click(screen.getAllByRole('button', { name: /Import from Confluence export/ })[0]);
    fireEvent.change(await screen.findByLabelText('Confluence export file'), { target: { files: [new File(['# synthetic'], 'isp.md')] } });
    const box = await screen.findByLabelText('Keep Service ID out of riverton-bc, ISP A');
    expect(box).toBeChecked();
    fireEvent.click(box);
    await waitFor(() => expect(isp.importText).toHaveBeenLastCalledWith('# synthetic', {
      dryRun: true, extraSecrets: [], forgetSecrets: [expect.objectContaining({ field: 'Service ID' })], overwriteEdited: false,
    }));
  });

  test('the History sheet names fields marked secret at import', async () => {
    isp.history.mockResolvedValueOnce({ data: [{ id: 3, action: 'import', actor: 'Admin Person', at: '2026-12-15T18:00:00Z', extraSecrets: [{ section: 'ISP A', field: 'Service ID', matched: 1 }] }] });
    renderTab();
    await screen.findByTestId('isp-site');
    fireEvent.click(screen.getByRole('button', { name: 'History' }));
    expect(await screen.findByTestId('isp-history-extras')).toHaveTextContent('Marked secret at import: Service ID (1)');
  });
});

describe('on the On-call page', () => {
  beforeEach(() => {
    urgent.getOnCall.mockResolvedValue({ data: { now: '2026-12-15T18:00:00.000Z', timezone: 'America/Vancouver', handoverDay: 1, handoverTime: '17:00', current: {}, weeks: [], order: [], me: {} } });
    urgent.myCoverRequests.mockResolvedValue({ data: [] });
  });

  const renderPage = (path) => render(
    <MemoryRouter initialEntries={[path]}>
      <Routes><Route path="/on-call" element={<><OnCall /><LocationProbe /></>} /></Routes>
    </MemoryRouter>,
  );

  test('readers get the tab with its count, and it opens', async () => {
    isp.access.mockResolvedValue({ data: { canRead: true, canEdit: false, count: 22 } });
    isp.sites.mockResolvedValue({ data: { sites: SITES, canEdit: false } });
    renderPage('/on-call');
    const tab = await screen.findByRole('tab', { name: /Emergency ISP information/ });
    expect(tab).toHaveTextContent('22 sites');
    expect(screen.getByRole('tab', { name: 'Rotation' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(tab);
    expect(await screen.findByTestId('isp-site')).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent('tab=isp');
  });

  test('a failed access check says so and asks again instead of hiding the tab', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      isp.access.mockRejectedValueOnce(Object.assign(new Error('Busy'), { status: 503 }));
      isp.access.mockResolvedValueOnce({ data: { canRead: true, canEdit: false, count: 3 } });
      renderPage('/on-call');
      expect(await screen.findByTestId('isp-access-retry')).toHaveTextContent('Retrying');
      await vi.advanceTimersByTimeAsync(30100);
      expect(await screen.findByRole('tab', { name: /Emergency ISP information/ })).toHaveTextContent('3 sites');
      expect(screen.queryByTestId('isp-access-retry')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  test('a refusal (403) hides the tab quietly: no retry line, no second ask', async () => {
    isp.access.mockRejectedValueOnce(Object.assign(new Error('No'), { status: 403 }));
    renderPage('/on-call');
    expect(await screen.findByText('No on-call rotation yet')).toBeInTheDocument();
    await waitFor(() => expect(isp.access).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('isp-access-retry')).toBeNull();
    expect(screen.queryByRole('tab')).toBeNull();
  });

  test('everyone else sees the rotation alone, even with ?tab=isp', async () => {
    isp.access.mockResolvedValue({ data: { canRead: false, canEdit: false, count: null } });
    renderPage('/on-call?tab=isp');
    expect(await screen.findByText('No on-call rotation yet')).toBeInTheDocument();
    expect(screen.queryByRole('tab')).toBeNull();
    expect(isp.sites).not.toHaveBeenCalled();
  });
});
