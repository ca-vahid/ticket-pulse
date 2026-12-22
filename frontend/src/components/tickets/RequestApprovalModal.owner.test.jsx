/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

// Who the hardware is for (22 Dec 2026): HR's notice files the ticket, the new hire owns the laptop.
vi.mock('./RichTextEditor', () => ({
  default: ({ ariaLabel, onChange }) => <textarea aria-label={ariaLabel || 'editor'} onChange={(e) => onChange?.({ html: `<p>${e.target.value}</p>`, text: e.target.value })} />,
  isRichContent: (h) => typeof h === 'string' && h.includes('<'),
}));
vi.mock('./StagedFileChip', () => ({ default: () => null }));
vi.mock('../../services/api', () => ({
  ticketsAPI: {
    hardwareOwner: vi.fn(), currentLaptops: vi.fn(async () => ({ data: { available: true, laptops: [] } })), requesterSearch: vi.fn(), assetronStatus: vi.fn(async () => ({ data: { configured: true } })),
    assetronDevices: vi.fn(async () => ({ data: { items: [{ id: 'asset-1', make: 'Dell', model: 'Pro 16', serialNumber: 'SN1', location: 'Calgary' }], total: 1 } })),
  },
}));
import { ticketsAPI } from '../../services/api';
import RequestApprovalModal from './RequestApprovalModal';

const categories = [{ id: 4, name: 'New Computer Upgrade', managerEmails: ['nev@x.io'], managerCount: 1, gatesHardware: true }];
const HR = { name: 'HR Notices', email: 'notifications@hr.example.com' };
const owner = (over = {}) => ({ data: { requesterReason: 'hr', name: 'Zoe Tremblay', source: 'new_hire', status: 'matched', person: { email: 'zt@example.com', name: 'Zoe Tremblay' }, candidates: [], ...over } });
const open = (props = {}) => { const onSubmit = vi.fn(); render(<RequestApprovalModal categories={categories} requester={HR} ticketId={7} onSubmit={onSubmit} onClose={vi.fn()} {...props} />); return onSubmit; };
const field = () => screen.getByTestId('recipient-field');
const manual = (text) => {
  fireEvent.click(screen.getByRole('radio', { name: /Manual entry/ }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Hardware item 1' }), { target: { value: text } });
};
const sendIt = () => { fireEvent.click(screen.getByRole('button', { name: /Next/ })); fireEvent.click(screen.getByRole('button', { name: /Send approval request/ })); };

describe('who the hardware is for', () => {
  beforeEach(() => { vi.clearAllMocks(); ticketsAPI.requesterSearch.mockResolvedValue({ data: { requesters: [], directory: [{ name: 'Yan Bell', email: 'yb@example.com' }] } }); });
  afterEach(cleanup);

  test('one exact person is filled in, says where from, and is sent', async () => {
    ticketsAPI.hardwareOwner.mockResolvedValue(owner());
    const onSubmit = open();
    expect(field()).not.toHaveTextContent('HR Notices');
    await waitFor(() => expect(field()).toHaveTextContent('Zoe Tremblay'));
    expect(field()).toHaveTextContent('From the new-hire ticket');
    manual('Two monitors');
    sendIt();
    expect(onSubmit.mock.calls[0][0].requestedFor).toEqual({ email: 'zt@example.com', name: 'Zoe Tremblay' });
  });

  test('nobody certain: amber, no HR name as owner, and a laptop cannot go on until a person is chosen', async () => {
    ticketsAPI.hardwareOwner.mockResolvedValue(owner({ status: 'choose', person: null, candidates: [{ email: 'zt@example.com', name: 'Zoe Tremblay' }, { email: 'zt2@example.com', name: 'Zoe A Tremblay' }] }));
    open();
    await waitFor(() => expect(within(field()).getByRole('status')).toHaveTextContent('Choose who this is for'));
    fireEvent.click(screen.getByRole('radio', { name: /Reserve from Assetron/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Choose Dell Pro 16/ }));
    expect(screen.getByRole('button', { name: /^Next(?! page)/ })).toBeDisabled();
    fireEvent.click(within(field()).getByRole('button', { name: /Zoe A Tremblay/ }));
    expect(within(field()).queryByRole('status')).toBeNull();
    await waitFor(() => expect(screen.getByRole('button', { name: /^Next(?! page)/ })).toBeEnabled());
  });

  test('no account yet: hand-entered hardware goes under the name read from the ticket', async () => {
    ticketsAPI.hardwareOwner.mockResolvedValue(owner({ status: 'no_account', person: null }));
    const onSubmit = open();
    await waitFor(() => expect(field()).toHaveTextContent('no account with that name was found'));
    manual('Dock');
    sendIt();
    expect(onSubmit.mock.calls[0][0].requestedFor).toEqual({ email: null, name: 'Zoe Tremblay' });
  });

  test('a name from the subject that nobody confirmed is never recorded', async () => {
    ticketsAPI.hardwareOwner.mockResolvedValue(owner({ requesterReason: null, name: 'Vancouver Office', source: 'subject', status: 'choose', person: null }));
    const onSubmit = open({ requester: { name: 'Rita Moss', email: 'rm@example.com' } });
    await waitFor(() => expect(within(field()).getByRole('status')).toBeInTheDocument());
    manual('Monitor');
    sendIt();
    expect(onSubmit.mock.calls[0][0].requestedFor).toBeNull();
  });

  test('the directory did not answer: says so, and asks', async () => {
    ticketsAPI.hardwareOwner.mockResolvedValue(owner({ status: 'unavailable', person: null }));
    open({ requester: { name: 'Rita Moss', email: 'rm@example.com' } });
    await waitFor(() => expect(within(field()).getByRole('status')).toHaveTextContent('directory did not answer'));
  });

  test('searching from the amber line picks a person', async () => {
    ticketsAPI.hardwareOwner.mockResolvedValue(owner({ status: 'none', name: null, person: null }));
    open();
    await waitFor(() => expect(within(field()).getByRole('status')).toHaveTextContent('an HR address'));
    fireEvent.change(screen.getByRole('textbox', { name: 'Who is the device for' }), { target: { value: 'yan' } });
    fireEvent.click(await screen.findByRole('button', { name: /Yan Bell/ }));
    expect(field()).toHaveTextContent('Yan Bell');
  });

  test('an ordinary requester keeps the device, also when the lookup fails', async () => {
    ticketsAPI.hardwareOwner.mockRejectedValue(new Error('down'));
    open({ requester: { name: 'Rita Moss', email: 'rm@example.com' } });
    await waitFor(() => expect(field()).toHaveTextContent('Rita Moss'));
    expect(within(field()).queryByRole('status')).toBeNull();
  });
});
