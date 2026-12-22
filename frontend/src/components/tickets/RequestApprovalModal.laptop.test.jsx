/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

// Approval redesign (29 Sep 2026): a hardware category adds a Hardware step
// with up to 5 items — each "Reserve from Assetron" (device finder) or
// "Manual entry" (a full editor; pasted lists and tables welcome).
vi.mock('./RichTextEditor', () => ({
  default: ({ ariaLabel, onChange }) => <textarea aria-label={ariaLabel || 'editor'} onChange={(e) => onChange?.({ html: `<p>${e.target.value}</p>`, text: e.target.value })} />,
  isRichContent: (h) => typeof h === 'string' && h.includes('<'),
}));
vi.mock('./StagedFileChip', () => ({ default: ({ file }) => <li>{file.name}</li> }));
vi.mock('../../services/api', () => ({ ticketsAPI: { currentLaptops: vi.fn(async () => ({ data: { available: true, laptops: [] } })) } }));
let pickSeq = 0;
vi.mock('./LaptopPicker', () => ({
  assetTitle: (a) => [a?.make, a?.model].filter(Boolean).join(' '),
  RecipientField: ({ recipient, onRecipient }) => (
    <span>
      <span>for {recipient?.email}</span>
      <button type="button" onClick={() => onRecipient({ email: 'other@x.io', name: 'Other' })}>stub other person</button>
      <button type="button" onClick={() => onRecipient({ email: 'rita@x.io', name: 'Rita' })}>stub first person</button>
    </span>
  ),
  default: ({ onChange, onLoaded, excludeIds }) => (
    <div>
      <span data-testid="excluded">{(excludeIds || []).join(',')}</span>
      <button type="button" onClick={() => onLoaded?.(12)}>stub loaded</button>
      <button type="button" onClick={() => { pickSeq += 1; onChange({ id: `asset-${pickSeq}`, make: 'Dell', model: 'Pro 16', serialNumber: `SN${pickSeq}` }); }}>stub pick</button>
    </div>
  ),
}));

import { ticketsAPI } from '../../services/api';
import RequestApprovalModal from './RequestApprovalModal';

const categories = [
  { id: 4, name: 'New Computer Upgrade', managerEmails: ['nev@x.io'], managerCount: 1, gatesHardware: true },
  { id: 9, name: 'AI Premium License Request', managerEmails: ['bob@x.io'], managerCount: 1 },
];
const requester = { name: 'Rita', email: 'Rita@X.io' };
const next = () => screen.getByRole('button', { name: /Next/ });
const send = () => screen.getByRole('button', { name: /Send approval request/ });
const items = () => screen.getAllByTestId('hardware-item');
const openHw = (onSubmit = vi.fn()) => render(<RequestApprovalModal categories={[categories[0]]} requester={requester} onSubmit={onSubmit} onClose={vi.fn()} />);

describe('RequestApprovalModal — steps and hardware items', () => {
  afterEach(() => { cleanup(); pickSeq = 0; });

  test('picking a category moves on: What → Details, or What → Hardware → Details for hardware', () => {
    render(<RequestApprovalModal categories={categories} requester={requester} onSubmit={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByRole('list', { name: 'Steps' })).toHaveTextContent(/What.*Details/);
    fireEvent.click(screen.getByRole('option', { name: /AI Premium License Request/ }));
    expect(screen.queryByTestId('hardware-step')).toBeNull();
    expect(send()).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    fireEvent.click(screen.getByRole('option', { name: /New Computer Upgrade/ }));
    expect(screen.getByRole('list', { name: 'Steps' })).toHaveTextContent(/What.*Hardware.*Details/);
    expect(items()).toHaveLength(1);
  });

  test('Next stays off until every item is complete; the recipient shows once for Assetron items', async () => {
    openHw();
    expect(next()).toBeDisabled();
    fireEvent.click(within(items()[0]).getByRole('radio', { name: /Reserve from Assetron/ }));
    expect(screen.getByText('for rita@x.io')).toBeInTheDocument();
    fireEvent.click(screen.getByText('stub loaded'));
    expect(within(items()[0]).getByRole('radio', { name: /Reserve from Assetron/ })).toHaveTextContent('12 new devices in stock');
    fireEvent.click(screen.getByText('stub pick'));
    await waitFor(() => expect(next()).toBeEnabled());
    fireEvent.click(screen.getByTestId('add-hardware'));
    expect(items()).toHaveLength(2);
    expect(next()).toBeDisabled();
  });

  test('a device and a manual item together: the device is reserved, the manual item leads the note', async () => {
    const onSubmit = vi.fn();
    openHw(onSubmit);
    fireEvent.click(within(items()[0]).getByRole('radio', { name: /Reserve from Assetron/ }));
    fireEvent.click(screen.getByText('stub pick'));
    fireEvent.click(screen.getByTestId('add-hardware'));
    const second = items()[1];
    fireEvent.click(within(second).getByRole('radio', { name: /Manual entry/ }));
    fireEvent.change(within(second).getByRole('textbox', { name: 'Hardware item 2' }), { target: { value: 'USB-C dock and two 27-inch monitors' } });
    await waitFor(() => expect(next()).toBeEnabled());
    fireEvent.click(next());
    expect(screen.getByTestId('hardware-summary')).toHaveTextContent(/1\..*Dell Pro 16.*SN1.*held in Assetron for Rita.*2\..*Manual entry: USB-C dock and two 27-inch monitors/);
    fireEvent.change(screen.getByRole('textbox', { name: 'Approval context' }), { target: { value: 'New hire in Calgary' } });
    fireEvent.click(send());
    const payload = onSubmit.mock.calls[0][0];
    expect(payload.hardware).toEqual([{ assetId: 'asset-1', recipient: { email: 'rita@x.io', name: 'Rita' } }]);
    expect(payload.note.startsWith('Hardware requested (manual entry):')).toBe(true);
    expect(payload.note).toContain('USB-C dock and two 27-inch monitors');
    expect(payload.note.endsWith('New hire in Calgary')).toBe(true);
    expect(payload.noteHtml).toContain('<strong>Hardware requested (manual entry)</strong>');
    expect(payload.noteHtml).toContain('<p>USB-C dock and two 27-inch monitors</p>');
  });

  test('two devices: each item hides the device picked on the other; both are sent', async () => {
    const onSubmit = vi.fn();
    openHw(onSubmit);
    fireEvent.click(within(items()[0]).getByRole('radio', { name: /Reserve from Assetron/ }));
    fireEvent.click(screen.getByText('stub pick'));
    fireEvent.click(screen.getByTestId('add-hardware'));
    fireEvent.click(within(items()[1]).getByRole('radio', { name: /Reserve from Assetron/ }));
    expect(within(items()[1]).getByTestId('excluded')).toHaveTextContent('asset-1');
    fireEvent.click(within(items()[1]).getByText('stub pick'));
    await waitFor(() => expect(next()).toBeEnabled());
    fireEvent.click(next());
    fireEvent.click(send());
    expect(onSubmit.mock.calls[0][0].hardware.map((h) => h.assetId)).toEqual(['asset-1', 'asset-2']);
  });

  test('manual entry warns: only for what Assetron does not have', () => {
    openHw();
    const manual = within(items()[0]).getByRole('radio', { name: /Manual entry/ });
    expect(manual).toHaveTextContent('Only if it isn’t in Assetron');
    expect(screen.queryByTestId('manual-warning')).toBeNull();
    fireEvent.click(manual);
    expect(screen.getByTestId('manual-warning')).toHaveTextContent('Nothing is reserved');
  });

  test('a lone item shows no heading, also once it is filled in, so the editor does not move', () => {
    openHw();
    const header = () => items()[0].firstElementChild;
    expect(header()).toHaveClass('hidden');
    fireEvent.click(within(items()[0]).getByRole('radio', { name: /Manual entry/ }));
    fireEvent.change(within(items()[0]).getByRole('textbox'), { target: { value: 'Two monitors' } });
    expect(header()).toHaveClass('hidden');
  });

  test('up to 5 items; − removes one', () => {
    openHw();
    for (let i = 0; i < 4; i += 1) fireEvent.click(screen.getByTestId('add-hardware'));
    expect(items()).toHaveLength(5);
    expect(screen.queryByTestId('add-hardware')).toBeNull();
    expect(screen.getByText('Up to 5 items on one request.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove item 3' }));
    expect(items()).toHaveLength(4);
    expect(screen.getByTestId('add-hardware')).toBeInTheDocument();
  });

  describe('the old laptop', () => {
    const OLD = { id: 'old-1', make: 'Dell', model: 'Latitude 7450', serialNumber: 'OLD1', location: 'Calgary' };
    const pickDevice = () => {
      fireEvent.click(within(items()[0]).getByRole('radio', { name: /Reserve from Assetron/ }));
      fireEvent.click(screen.getByText('stub pick'));
    };

    test('laptops found: Next waits for an answer, and the last step repeats it', async () => {
      ticketsAPI.currentLaptops.mockResolvedValue({ data: { available: true, laptops: [OLD] } });
      const onSubmit = vi.fn();
      openHw(onSubmit);
      pickDevice();
      const old = await screen.findByRole('checkbox', { name: /Latitude 7450/ });
      expect(next()).toBeDisabled();
      expect(screen.getByText('Say which laptop comes back first')).toBeInTheDocument();
      fireEvent.click(old);
      fireEvent.click(next());
      expect(screen.getByTestId('coming-back')).toHaveTextContent('Dell Latitude 7450 · S/N OLD1 comes back once this is approved');
      fireEvent.click(send());
      expect(onSubmit.mock.calls[0][0].returnAssetIds).toEqual(['old-1']);
    });

    test('"Nothing comes back" is an answer too, and a tick replaces it', async () => {
      ticketsAPI.currentLaptops.mockResolvedValue({ data: { available: true, laptops: [OLD] } });
      const onSubmit = vi.fn();
      openHw(onSubmit);
      pickDevice();
      const none = await screen.findByRole('checkbox', { name: /Nothing comes back/ });
      fireEvent.click(none);
      expect(next()).toBeEnabled();
      fireEvent.click(screen.getByRole('checkbox', { name: /Latitude 7450/ }));
      expect(none).not.toBeChecked();
      fireEvent.click(none);
      expect(screen.getByRole('checkbox', { name: /Latitude 7450/ })).not.toBeChecked();
      fireEvent.click(next());
      expect(screen.getByTestId('coming-back')).toHaveTextContent('No old laptop comes back');
      fireEvent.click(send());
      expect(onSubmit.mock.calls[0][0].returnAssetIds).toBeNull();
    });

    test.each([
      ['none', { available: true, laptops: [] }, 'No laptops found for Rita in Assetron. Nothing to collect.', 'No old laptop to collect'],
      ['unknown person', { available: false, unknown: true, laptops: [] }, 'Assetron does not know Rita', 'No old laptop to collect'],
      ['returns closed', { available: false, laptops: [] }, 'Assetron is not sharing the laptops Rita has now', 'Old laptop not checked'],
    ])('%s: says so and does not hold anybody up', async (_n, data, line, summary) => {
      ticketsAPI.currentLaptops.mockResolvedValue({ data });
      openHw();
      pickDevice();
      await waitFor(() => expect(screen.getByTestId('old-laptops-status')).toHaveTextContent(line));
      fireEvent.click(next());
      expect(screen.getByTestId('coming-back')).toHaveTextContent(summary);
    });

    test('manual entry: not required, and the last step does not claim there was none', async () => {
      ticketsAPI.currentLaptops.mockResolvedValue({ data: { available: true, laptops: [OLD] } });
      openHw();
      fireEvent.click(within(items()[0]).getByRole('radio', { name: /Manual entry/ }));
      fireEvent.change(screen.getByRole('textbox', { name: 'Hardware item 1' }), { target: { value: 'Dock' } });
      await screen.findByRole('checkbox', { name: /Latitude 7450/ });
      fireEvent.click(next());
      expect(screen.getByTestId('coming-back')).toHaveTextContent('No old laptop chosen to come back');
    });

    test('a ticked laptop that meanwhile comes back in another ticket is neither shown as ticked nor sent', async () => {
      const onSubmit = vi.fn();
      ticketsAPI.currentLaptops.mockResolvedValue({ data: { available: true, laptops: [OLD] } });
      const ui = (who) => <RequestApprovalModal categories={[categories[0]]} requester={who} onSubmit={onSubmit} onClose={vi.fn()} />;
      render(ui(requester));
      pickDevice();
      fireEvent.click(await screen.findByRole('checkbox', { name: /Latitude 7450/ }));
      ticketsAPI.currentLaptops.mockResolvedValue({ data: { available: true, laptops: [{ ...OLD, waitingIn: 'TP-9' }] } });
      fireEvent.click(screen.getByText('stub other person'));
      await waitFor(() => expect(ticketsAPI.currentLaptops).toHaveBeenLastCalledWith('other@x.io'));
      fireEvent.click(screen.getByText('stub first person'));
      await waitFor(() => expect(ticketsAPI.currentLaptops).toHaveBeenLastCalledWith('rita@x.io'));
      expect(await screen.findByRole('checkbox', { name: /Latitude 7450/ })).not.toBeChecked();
      await waitFor(() => expect(next()).toBeEnabled());
      fireEvent.click(next());
      expect(screen.getByTestId('coming-back')).toHaveTextContent('already coming back in another ticket');
      fireEvent.click(send());
      expect(onSubmit.mock.calls[0][0].returnAssetIds).toBeNull();
    });

    test('Assetron did not answer: Try again asks once more', async () => {
      ticketsAPI.currentLaptops.mockRejectedValueOnce(new Error('down')).mockResolvedValue({ data: { available: true, laptops: [OLD] } });
      openHw();
      pickDevice();
      await waitFor(() => expect(screen.getByTestId('old-laptops-status')).toHaveTextContent('could not be read'));
      expect(next()).toBeEnabled();
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByRole('checkbox', { name: /Latitude 7450/ })).toBeInTheDocument();
      expect(next()).toBeDisabled();
    });
  });
});
