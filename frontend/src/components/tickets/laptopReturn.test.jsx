/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('../../services/api', () => ({
  ticketsAPI: {
    currentLaptops: vi.fn(), assetronLocations: vi.fn(), laptopReturn: vi.fn(), startLaptopReturn: vi.fn(), decideLaptopReturn: vi.fn(), skipLaptopReturn: vi.fn(), requesterSearch: vi.fn(),
  },
}));

import { useState } from 'react';
import { ticketsAPI } from '../../services/api';
import OldLaptops, { tickedFor } from './OldLaptops';
import LaptopReturnCard from './LaptopReturnCard';
import LaptopReturnDialog from './LaptopReturnDialog';

const ZOE = { email: 'zoe@example.com', name: 'Zoe Tremblay' };
const MAX = { email: 'max@example.com', name: 'Max Roy' };
const A = { id: 'a1', make: 'Dell', model: 'Latitude 7450', assetTag: 'BGC1', serialNumber: 'SN1', location: 'Toronto HQ' };
const B = { id: 'b1', make: 'Dell', model: 'Precision 5680', serialNumber: 'SN2', location: null };
const item = (asset, status = 'PENDING', extra = {}) => ({ asset, status, ...extra });
const ret = (extra = {}) => ({ state: 'open', reason: 'OFFBOARDING', person: ZOE, candidates: [], items: [item(A), item(B)], others: [], error: null, ...extra });

beforeEach(() => {
  vi.clearAllMocks();
  ticketsAPI.assetronLocations.mockResolvedValue({ data: ['Calgary Office', 'Toronto HQ'] });
  ticketsAPI.laptopReturn.mockResolvedValue({ data: ret() });
  ticketsAPI.decideLaptopReturn.mockResolvedValue({ data: ret({ state: 'completed', items: [] }) });
  ticketsAPI.startLaptopReturn.mockResolvedValue({ data: ret() });
});
afterEach(() => cleanup());

function Form({ person }) {
  const [pick, setPick] = useState(null);
  return <><OldLaptops person={person} pick={pick} onPick={setPick} /><output>{tickedFor(pick, person).join(',')}</output></>;
}

describe('old laptops on the approval form', () => {
  test('ticks belong to the person: another person starts with none', async () => {
    ticketsAPI.currentLaptops.mockImplementation(async (email) => ({ data: { available: true, laptops: email === ZOE.email ? [A, { ...B, waitingIn: 'TP-9' }] : [{ ...A, id: 'c1' }] } }));
    const { rerender } = render(<Form person={ZOE} />);
    fireEvent.click(await screen.findByRole('checkbox', { name: /Latitude 7450/ }));
    expect(screen.getByRole('status')).toHaveTextContent('a1');
    expect(screen.getByRole('checkbox', { name: /already coming back in TP-9/ })).toBeDisabled();
    rerender(<Form person={MAX} />);
    await waitFor(() => expect(screen.getByRole('checkbox')).not.toBeChecked());
    expect(screen.getByRole('status')).toHaveTextContent('');
  });

  test.each([['Assetron has not opened returns', { available: false, laptops: [] }], ['they have no laptop', { available: true, laptops: [] }]])('nothing is shown when %s', async (_n, data) => {
    ticketsAPI.currentLaptops.mockResolvedValue({ data });
    render(<Form person={ZOE} />);
    await waitFor(() => expect(ticketsAPI.currentLaptops).toHaveBeenCalled());
    expect(screen.queryByTestId('old-laptops')).not.toBeInTheDocument();
  });
});

describe('the closing popup', () => {
  test('every laptop needs an answer; the office is filled in, a reason is asked for Retire', async () => {
    const onSaved = vi.fn();
    render(<LaptopReturnDialog ticketId={5} laptopReturn={ret()} closing onSaved={onSaved} onClose={vi.fn()} />);
    const go = screen.getByRole('button', { name: 'Record and close ticket' });
    await screen.findByRole('radiogroup', { name: /Latitude/ });
    await waitFor(() => expect(ticketsAPI.assetronLocations).toHaveBeenCalled());
    fireEvent.click(screen.getAllByRole('radio', { name: /^Spare/ })[0]);
    await waitFor(() => expect(screen.getByLabelText('Where is it now?')).toHaveValue('Toronto HQ'));
    expect(go).toBeDisabled();
    fireEvent.click(screen.getAllByRole('radio', { name: /^Retire/ })[1]);
    expect(go).toBeDisabled();
    fireEvent.change(screen.getAllByLabelText('Where is it now?')[1], { target: { value: 'Calgary Office' } });
    fireEvent.change(screen.getByLabelText('Why is it retired?'), { target: { value: 'Stolen' } });
    expect(go).toBeEnabled();
    fireEvent.click(go);
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(ticketsAPI.decideLaptopReturn).toHaveBeenCalledWith(5, [
      { assetId: 'a1', outcome: 'SPARE', location: 'Toronto HQ' },
      { assetId: 'b1', outcome: 'RETIRE', location: 'Calgary Office', note: 'Stolen' },
    ]);
  });

  test('it cannot be cancelled while the answer is on its way', async () => {
    let answer;
    ticketsAPI.decideLaptopReturn.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    const onClose = vi.fn(); const onSaved = vi.fn();
    const one = ret({ items: [item(A)] });
    ticketsAPI.laptopReturn.mockResolvedValue({ data: one });
    render(<LaptopReturnDialog ticketId={5} laptopReturn={one} closing onSaved={onSaved} onClose={onClose} />);
    fireEvent.click(screen.getByRole('radio', { name: /Not coming back/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Record and close ticket' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled());
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).not.toHaveBeenCalled();
    answer({ data: ret({ state: 'completed', items: [] }) });
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
  });

  test('a conflict shows what Assetron says and the laptops as they are now', async () => {
    const onSaved = vi.fn();
    ticketsAPI.decideLaptopReturn.mockRejectedValue({ response: { status: 409, data: { message: 'Assetron: already retired' } } });
    render(<LaptopReturnDialog ticketId={5} laptopReturn={ret({ items: [item(A)] })} onSaved={onSaved} onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getAllByRole('radiogroup')).toHaveLength(2));
    ticketsAPI.laptopReturn.mockResolvedValue({ data: ret({ state: 'completed', items: [item(A, 'RETIRED')] }) });
    fireEvent.click(screen.getAllByRole('radio', { name: /Not coming back/ })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Record in Assetron' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('already retired');
    expect(await screen.findByText(/Every laptop is already recorded/)).toBeInTheDocument();
    expect(onSaved).not.toHaveBeenCalled();
  });
});

describe('the card on the ticket', () => {
  const card = (r, props = {}) => render(<LaptopReturnCard ticketId={5} laptopReturn={r} onChanged={vi.fn()} onRecord={vi.fn()} {...props} />);

  test('nothing without a return', () => { const { container } = card(null); expect(container).toBeEmptyDOMElement(); });

  test('laptops to collect, and "check for a missing laptop" sends the return again', async () => {
    card(ret());
    expect(screen.getByRole('heading')).toHaveTextContent('Laptops to collect from Zoe Tremblay');
    fireEvent.click(screen.getByRole('button', { name: 'Check for a missing laptop' }));
    await waitFor(() => expect(ticketsAPI.startLaptopReturn).toHaveBeenCalledWith(5, { email: ZOE.email, name: ZOE.name, assetIds: null }));
  });

  test('several people: the agent chooses, nothing is chosen for them', async () => {
    card(ret({ state: 'needs_person', person: null, askedName: 'Zoe Tremblay', items: [], candidates: [ZOE, MAX] }));
    expect(screen.getByRole('button', { name: 'Start the return' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /max@example.com/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Start the return' }));
    await waitFor(() => expect(ticketsAPI.startLaptopReturn).toHaveBeenCalledWith(5, { email: MAX.email, name: MAX.name, assetIds: null }));
  });

  test('an upgrade moved to another person needs their laptop ticked', async () => {
    ticketsAPI.currentLaptops.mockResolvedValue({ data: { available: true, laptops: [{ ...A, id: 'c1' }] } });
    card(ret({ reason: 'UPGRADE', candidates: [MAX] }));
    fireEvent.click(screen.getByRole('button', { name: 'Wrong person?' }));
    fireEvent.click(screen.getByRole('button', { name: /max@example.com/ }));
    fireEvent.click(await screen.findByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Start the return' }));
    await waitFor(() => expect(ticketsAPI.startLaptopReturn).toHaveBeenCalledWith(5, { email: MAX.email, name: MAX.name, assetIds: ['c1'] }));
  });

  test('every laptop cancelled: the ticket can still move to the right person', async () => {
    card(ret({ state: 'completed', items: [item(A, 'CANCELLED')] }));
    expect(screen.getByRole('button', { name: 'Wrong person?' })).toBeInTheDocument();
    cleanup();
    card(ret({ state: 'completed', items: [item(A, 'CANCELLED'), item(B, 'SPARE')] }));
    expect(screen.queryByRole('button', { name: 'Wrong person?' })).not.toBeInTheDocument();
  });

  test('an upgrade: a cancelled laptop can be ticked again only once every laptop is cancelled', async () => {
    const C = { ...B, id: 'c1', model: 'XPS 13' };
    ticketsAPI.currentLaptops.mockResolvedValue({ data: { available: true, laptops: [A, C] } });
    card(ret({ state: 'completed', reason: 'UPGRADE', items: [item(A, 'CANCELLED')] }));
    fireEvent.click(screen.getByRole('button', { name: 'Check for a missing laptop' }));
    expect(await screen.findByRole('checkbox', { name: /Latitude 7450/ })).toBeInTheDocument();
    cleanup();
    card(ret({ state: 'open', reason: 'UPGRADE', items: [item(A, 'CANCELLED'), item(B)] }));
    fireEvent.click(screen.getByRole('button', { name: 'Check for a missing laptop' }));
    expect(await screen.findByRole('checkbox', { name: /XPS 13/ })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /Latitude 7450/ })).not.toBeInTheDocument();
  });

  test('a closed ticket only shows what happened', () => {
    card(ret({ state: 'completed', items: [item(A, 'SPARE', { location: 'Toronto HQ' })] }), { closed: true });
    expect(screen.getByText('Spare, Toronto HQ')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});