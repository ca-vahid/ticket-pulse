/** @vitest-environment jsdom */
// QA 12-01 add-on: "Answer" on the "asked you a question" banner opens the
// request, scrolls to the question and puts the cursor in the answer box —
// even for someone only copied, whose box starts folded.
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';

let currentMessages = [];
vi.mock('../../services/api', () => ({ ticketsAPI: { approvalMessages: vi.fn(() => Promise.resolve({ data: currentMessages })) } }));
vi.mock('../../hooks/useRequesterPhoto', () => ({ useRequesterPhoto: () => null }));
vi.mock('./RichTextEditor', async () => {
  const { forwardRef } = await import('react');
  const Stub = forwardRef(function Stub({ onChange, ariaLabel }, ref) {
    return <textarea ref={ref} aria-label={ariaLabel} onChange={(e) => onChange({ html: '', text: e.target.value })} />;
  });
  return { default: Stub, isRichContent: () => false };
});

import ApprovalTimeline from './ApprovalTimeline';

const G = 'g7';
const cat = { name: 'Software', tiers: [{ name: 'Tier 1', managerEmails: ['nora@example.com'] }] };
const base = { requestedBy: 'theo@example.com', requestedByName: 'Theo Tech', requestGroupId: G, approvalCategory: cat, requestNote: 'Rita wants a licence.', createdAt: '2026-11-30T15:00:00Z' };
const asked = { ...base, id: 2, status: 'info_requested', tier: 1, approverEmail: 'nora@example.com', approverName: 'Nora Security', escalationLog: [], clarificationLog: [] };
const question = { id: 80, kind: 'question', audience: 'requester', requestGroupId: G, approvalId: 2, author: { email: 'nora@example.com', name: 'Nora Security', role: 'approver' }, to: ['rita@example.com'], cc: ['vera@example.com'], createdAt: '2026-11-30T16:00:00Z', bodyText: 'Which licence do you need?' };
const VERA = { email: 'vera@example.com', name: 'Vera Lead', kind: 'admin', workspaceRole: 'admin' };

let scrolled;
beforeEach(() => {
  scrolled = [];
  Element.prototype.scrollIntoView = vi.fn(function scroll() { scrolled.push(this); });
});
afterEach(() => { cleanup(); currentMessages = []; });

function mount(focusQuestion) {
  currentMessages = [question];
  render(
    <ApprovalTimeline
      approvals={[asked]}
      meta={{ actor: VERA, technicians: [], members: [] }}
      ticketId={65}
      requester={{ name: 'Rita Requester', email: 'rita@example.com' }}
      onDecide={vi.fn()} onResubmit={vi.fn()} onCancel={vi.fn()} onDeleteRequest={vi.fn()} onEscalate={vi.fn()} onForward={vi.fn()}
      onAsk={vi.fn()} onAnswer={vi.fn().mockResolvedValue({})} onAskRequester={vi.fn()} onAnswerConditions={vi.fn()}
      focusQuestion={focusQuestion}
    />,
  );
}

describe('ApprovalTimeline — focus a question', () => {
  test('without a focus request, a copied viewer still sees the folded box', async () => {
    mount(null);
    const box = await screen.findByTestId('answer-box');
    await waitFor(() => expect(box).toHaveAttribute('data-folded', 'true'));
  });

  test('with one: the box opens, the cursor is in it, and the question is scrolled to', async () => {
    mount({ questionId: 80, key: 'banner-1' });
    const input = await screen.findByLabelText('Your answer');
    await waitFor(() => expect(document.activeElement).toBe(input));
    await waitFor(() => expect(scrolled.some((el) => el.matches?.('li[data-question-id="80"]'))).toBe(true));
    expect(screen.getByTestId('answer-box')).not.toHaveAttribute('data-folded');
  });

  test('a question id the conversation does not have changes nothing', async () => {
    mount({ questionId: 999, key: 'banner-2' });
    const box = await screen.findByTestId('answer-box');
    await waitFor(() => expect(box).toHaveAttribute('data-folded', 'true'));
    expect(scrolled).toHaveLength(0);
  });
});
