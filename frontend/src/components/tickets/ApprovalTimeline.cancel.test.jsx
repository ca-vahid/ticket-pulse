/** @vitest-environment jsdom */
// 22 Dec 2026: "Cancel request" asks first; one stray click cancelled a request and let its laptop go.
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({ holds: {} }));
vi.mock('../../services/api', () => ({ ticketsAPI: { approvalMessages: vi.fn(async () => ({ data: [] })), assetronHolds: vi.fn(async () => ({ data: h.holds })) } }));
vi.mock('../../hooks/useRequesterPhoto', () => ({ useRequesterPhoto: () => null }));
vi.mock('./RichTextEditor', () => ({ default: () => <textarea />, isRichContent: () => false }));
import ApprovalTimeline from './ApprovalTimeline';

afterEach(() => { cleanup(); h.holds = {}; });
const row = (id, email, name) => ({ id, requestGroupId: 'g1', status: 'pending', tier: 1, approverEmail: email, approverName: name, requestedBy: 'theo@x.io', requestedByName: 'Theo Tech', approvalCategory: { name: 'New Computer Upgrade', tiers: [{ name: 'Tier 1', managerEmails: ['vera@x.io', 'omar@x.io'] }] }, clarificationLog: [], escalationLog: [], createdAt: '2026-12-22T15:00:00Z' });
const mount = (onCancel = vi.fn(async () => true), rows = [row(1, 'vera@x.io', 'Vera Lead'), row(2, 'omar@x.io', 'Omar Bell')]) => {
  render(<ApprovalTimeline approvals={rows} ticketId={65} requester={{ name: 'Rita', email: 'rita@x.io' }}
    meta={{ actor: { email: 'theo@x.io', name: 'Theo Tech', kind: 'agent', workspaceRole: 'technician' }, technicians: [], members: [] }}
    onDecide={vi.fn()} onResubmit={vi.fn()} onCancel={onCancel} onDeleteRequest={vi.fn()} onAsk={vi.fn()} onAnswer={vi.fn()} />);
  return onCancel;
};
const press = () => fireEvent.click(screen.getByRole('button', { name: 'Cancel request' }));

describe('cancelling an approval request', () => {
  test('the first click only asks, says who and which laptop, and starts on "Keep it"', async () => {
    h.holds = { g1: [{ state: 'reserved', asset: { make: 'Dell', model: 'Pro 16', serialNumber: 'SN1' } }, { state: 'released', asset: { make: 'Dell', model: 'Old hold' } }] };
    const onCancel = mount();
    await screen.findByTestId('approval-laptop').catch(() => screen.findAllByTestId('approval-laptop'));
    press();
    const box = screen.getByRole('alertdialog', { name: 'Cancel this approval request?' });
    expect(onCancel).not.toHaveBeenCalled();
    expect(box).toHaveTextContent(/New Computer Upgrade will no longer wait for Vera Lead and Omar Bell/);
    expect(box).toHaveTextContent('Dell Pro 16 (S/N SN1) goes back to Assetron’s stock');
    expect(box).not.toHaveTextContent('Old hold');
    expect(screen.getByRole('button', { name: 'Keep it' })).toHaveFocus();
  });

  test.each([['Keep it', () => fireEvent.click(screen.getByRole('button', { name: 'Keep it' }))], ['Escape', () => fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' })]])('%s leaves the request alone', (_n, leave) => {
    const onCancel = mount();
    press();
    expect(screen.getByRole('alertdialog')).not.toHaveTextContent('Assetron');
    leave();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onCancel).not.toHaveBeenCalled();
  });

  test('a forwarded request: names the person it waits on now, and cancels that row', async () => {
    const onCancel = mount(undefined, [{ ...row(1, 'vera@x.io', 'Vera Lead'), status: 'forwarded' }, row(2, 'omar@x.io', 'Omar Bell')]);
    press();
    expect(screen.getByRole('alertdialog')).toHaveTextContent(/will no longer wait for Omar Bell\./);
    fireEvent.click(screen.getAllByRole('button', { name: 'Cancel request' }).at(-1));
    await waitFor(() => expect(onCancel).toHaveBeenCalledWith(2));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  test('confirming cancels once and closes, also while it is being saved', async () => {
    let done;
    const onCancel = mount(vi.fn(() => new Promise((r) => { done = r; })));
    press();
    const yes = screen.getAllByRole('button', { name: 'Cancel request' }).at(-1);
    fireEvent.click(yes); fireEvent.click(yes);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledWith(1);
    done(true);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });
});
