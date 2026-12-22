/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

// QA 12-21: the "I'm on it" link page. Opening it marks nothing; the press does.

const api = vi.hoisted(() => ({ get: vi.fn(), submit: vi.fn() }));
vi.mock('../services/api', () => ({ publicUrgentAckAPI: api }));

import PublicUrgentAck from './PublicUrgentAck';

const renderAt = (token = 'abc-b-c-ABCDEFGHIJKLMNOP') => render(
  <MemoryRouter initialEntries={[`/ack/${token}`]}>
    <Routes><Route path="/ack/:token" element={<PublicUrgentAck />} /><Route path="/login" element={<p>Login page</p>} /></Routes>
  </MemoryRouter>,
);

beforeEach(() => {
  vi.clearAllMocks();
  api.get.mockResolvedValue({ success: true, data: { state: 'ready', ticket: { ref: 'TP-1042', subject: 'Backup job failed', ownerFirstName: 'Rowan' } } });
  api.submit.mockResolvedValue({ success: true, data: { state: 'done', acknowledged: true } });
});
afterEach(() => cleanup());

describe('PublicUrgentAck', () => {
  test('opening shows the ticket and a button; nothing is marked until it is pressed', async () => {
    renderAt();
    expect(await screen.findByRole('heading', { name: 'Rowan, are you on it?' })).toBeInTheDocument();
    expect(screen.getByText('TP-1042')).toBeInTheDocument();
    expect(api.submit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: "I'm on it" }));
    expect(await screen.findByTestId('urgent-ack-done')).toHaveTextContent('The clock has stopped. The ticket stays with you and nobody else was told.');
    expect(api.submit).toHaveBeenCalledWith('abc-b-c-ABCDEFGHIJKLMNOP');
  });

  test('somebody else: "Only the person it\'s assigned to can mark this", no button', async () => {
    api.get.mockResolvedValue({ success: true, data: { state: 'not_owner', message: "Only the person it's assigned to can mark this.", ticket: { ref: 'TP-1042' } } });
    renderAt();
    expect(await screen.findByTestId('urgent-ack-refused')).toHaveTextContent("Only the person it's assigned to can mark this.");
    expect(screen.queryByRole('button', { name: "I'm on it" })).toBeNull();
  });

  test('an expired link says so; a refused press says why', async () => {
    api.get.mockResolvedValue({ success: true, data: { state: 'invalid', message: 'This link has expired. Open the ticket in Ticket Pulse instead.' } });
    renderAt();
    expect(await screen.findByTestId('urgent-ack-refused')).toHaveTextContent('This link has expired.');
    cleanup();

    api.get.mockResolvedValue({ success: true, data: { state: 'ready', ticket: { ref: 'TP-1042', ownerFirstName: 'Rowan' } } });
    api.submit.mockRejectedValue(new Error("Only the person it's assigned to can mark this"));
    renderAt();
    fireEvent.click(await screen.findByRole('button', { name: "I'm on it" }));
    expect(await screen.findByRole('alert')).toHaveTextContent("Only the person it's assigned to can mark this");
  });
});

describe('PublicUrgentAck — review round 1: e-mail and Teams links need sign-in', () => {
  test('signed out: "Sign in" remembers the link and goes to the login page', async () => {
    api.get.mockResolvedValue({ success: true, data: { state: 'sign_in', message: 'Sign in to Ticket Pulse to mark it — only the person it is assigned to can.', ticket: { ref: 'TP-1042' } } });
    renderAt('abc-b-c-e-ABCDEFGHIJKLMNOP');
    expect(await screen.findByTestId('urgent-ack-sign-in')).toHaveTextContent('Sign in to Ticket Pulse to mark it');
    expect(screen.queryByRole('button', { name: "I'm on it" })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Login page')).toBeInTheDocument();
    expect(window.sessionStorage.getItem('tp_postLoginPath')).toBe('/ack/abc-b-c-e-ABCDEFGHIJKLMNOP');
  });

  test('a press the server refuses for no session turns into the sign-in prompt', async () => {
    api.submit.mockRejectedValue(Object.assign(new Error('Sign in to Ticket Pulse to mark it — only the person it is assigned to can.'), { code: 'sign_in_required', status: 401 }));
    renderAt();
    fireEvent.click(await screen.findByRole('button', { name: "I'm on it" }));
    expect(await screen.findByTestId('urgent-ack-sign-in')).toBeInTheDocument();
  });
});