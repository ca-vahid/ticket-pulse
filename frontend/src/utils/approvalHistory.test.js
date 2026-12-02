// QA 12-01 #3: approval steps on the Activity tab read on their own — who
// asked whom to approve what, who decided (and how), hand-offs, questions,
// answers and reminders. Invented people, example.com only.
import { describe, expect, test } from 'vitest';
import { approvalHistoryRow, peopleNames } from './approvalHistory';
import { buildHistoryItems, countMachine } from './ticketHistory';

const at = '2026-12-01T18:00:00Z';
const row = (activityType, details, performedBy = 'Dana Fox', extra = {}) => ({ id: Math.floor(Math.random() * 1e6), activityType, performedBy, performedAt: at, details, ...extra });
const one = (activityType, details, performedBy) => buildHistoryItems({ activities: [row(activityType, details, performedBy)] })[0];

describe('peopleNames', () => {
  test('names, else e-mail addresses, joined in plain words', () => {
    expect(peopleNames([{ name: 'Sam Lee', email: 'sam@example.com' }, { email: 'ana@example.com' }])).toBe('Sam Lee and ana@example.com');
    expect(peopleNames(['a@example.com', 'b@example.com', 'c@example.com'])).toBe('a@example.com, b@example.com and c@example.com');
    expect(peopleNames([])).toBe('');
  });
});

describe('Activity: approval rows', () => {
  test('requested: asked <approvers> to approve <category>, amount, note as detail', () => {
    const item = one('approval_requested', {
      category: 'Laptop purchase', approvers: ['sam@example.com', 'ana@example.com'],
      approverPeople: [{ name: 'Sam Lee', email: 'sam@example.com' }, { name: 'Ana Ruiz', email: 'ana@example.com' }],
      note: 'Needs a 16 GB machine', amount: 1800, amountCurrency: 'CAD',
    });
    expect(item.event).toBe('approval');
    expect(item.actor).toBe('Dana Fox');
    expect(item.verb).toBe('asked Sam Lee and Ana Ruiz to approve Laptop purchase (CAD 1800)');
    expect(item.detail).toBe('Needs a 16 GB machine');
    expect(item.machine).toBe(false);
  });

  test('requested on an older row: e-mail addresses stand in for names', () => {
    expect(one('approval_requested', { category: 'Software', approvers: ['sam@example.com'] }).verb).toBe('asked sam@example.com to approve Software');
  });

  test('approved / declined, "via e-mail" when decided from the e-mail', () => {
    const yes = one('approval_approved', { category: 'Software', via: 'email', note: 'Fine by me' }, 'Sam Lee');
    expect(yes.verb).toBe('approved Software via e-mail');
    expect(yes.detail).toBe('Fine by me');
    expect(yes.approvalOutcome).toBe('approved');
    expect(one('approval_approved', { via: 'link' }, 'Sam Lee').verb).toBe('approved via e-mail');
    expect(one('approval_approved', { via: 'app' }, 'Sam Lee').verb).toBe('approved');
    const no = one('approval_rejected', { category: 'Software', via: 'app', note: 'Use the free one' }, 'Sam Lee');
    expect(no.verb).toBe('declined Software');
    expect(no.approvalOutcome).toBe('rejected');
  });

  test('escalated / forwarded: sent it on to <to>', () => {
    expect(one('approval_forwarded', { to: ['lee@example.com'], toPeople: [{ name: 'Lee Park', email: 'lee@example.com' }], note: 'You own this budget' }, 'Sam Lee').verb).toBe('sent it on to Lee Park');
    const auto = one('approval_escalated', { kind: 'auto', toTierName: 'Finance', to: ['cfo@example.com'] }, 'Sam Lee');
    expect(auto.verb).toBe('sent it on to cfo@example.com');
    expect(auto.reason).toBe('over their limit, to Finance');
  });

  test('superseded: "<name> approved, so <x>\'s approval is no longer needed", told by Ticket Pulse', () => {
    const item = one('approval_superseded', { decidedByName: 'Sam Lee', verdict: 'approved', people: [{ name: 'Ana Ruiz', email: 'ana@example.com' }] }, 'Sam Lee');
    expect(item.verb).toBe("Sam Lee approved, so Ana Ruiz's approval is no longer needed");
    expect(item.actor).toBe('Ticket Pulse');
    expect(item.machine).toBe(false);
    expect(one('approval_superseded', { decidedByName: 'Sam Lee', verdict: 'rejected', people: [] }, 'Sam Lee').verb)
      .toBe('Sam Lee declined, so the other approvals are no longer needed');
  });

  test('a superseded row with the server sentence keeps the decider\'s name (shown under Ticket Pulse)', () => {
    const item = one('approval_superseded', {
      decidedByName: 'Sam Lee', verdict: 'approved', people: [{ name: 'Ana Ruiz', email: 'ana@example.com' }],
      summary: "Sam Lee approved, so Ana Ruiz's approval is no longer needed",
    }, 'Sam Lee');
    expect(item.actor).toBe('Ticket Pulse');
    expect(item.verb).toBe("Sam Lee approved, so Ana Ruiz's approval is no longer needed");
  });

  test('questions, answers and comments on the conversation', () => {
    const q = one('approval_message', { kind: 'question', toPeople: [{ name: 'Dana Fox', email: 'dana@example.com' }], excerpt: 'Which model?' }, 'Sam Lee');
    expect(q.verb).toBe('asked Dana Fox a question');
    expect(q.detail).toBe('Which model?');
    expect(one('approval_question', { to: ['dana@example.com'], excerpt: 'Which model?' }, 'Sam Lee').verb).toBe('asked dana@example.com a question');
    const a = one('approval_answer', { excerpt: 'The 14 inch one', via: 'email' });
    expect(a.verb).toBe('answered via e-mail');
    expect(a.detail).toBe('The 14 inch one');
    expect(one('approval_comment', { excerpt: 'Thanks' }).verb).toBe('commented');
    expect(one('approval_message', { kind: 'answer', toPeople: [{ name: 'Sam Lee' }], excerpt: 'Done' }).verb).toBe('answered Sam Lee');
  });

  test('reminders are machine activity; every other approval row stays visible', () => {
    const reminder = one('approval_question_reminder', { recipient: { name: 'Dana Fox', email: 'dana@example.com' }, reminder: 2, maxReminders: 3, excerpt: 'Which model?' }, 'Ticket Pulse');
    expect(reminder.verb).toBe('reminded Dana Fox about an unanswered question');
    expect(reminder.reason).toBe('reminder 2 of 3');
    expect(reminder.machine).toBe(true);
    expect(one('approval_reminder_sent', { recipientName: 'Dana Fox' }, 'Ticket Pulse').machine).toBe(true);

    // performedBy 'Ticket Pulse' would otherwise make these system rows.
    const items = buildHistoryItems({
      activities: [
        row('approval_expired', { category: 'Software' }, 'Ticket Pulse', { actorKind: 'system' }),
        row('approval_requested', { category: 'Software', approvers: ['sam@example.com'] }, 'Dana Fox', { actorKind: 'human' }),
        row('approval_question_reminder', { recipient: { name: 'Dana Fox' } }, 'Ticket Pulse', { actorKind: 'system' }),
      ],
    });
    expect(countMachine(items)).toBe(1);
    expect(items.find((i) => i.atype === 'approval_expired').verb).toBe('the Software approval expired');
    expect(items.find((i) => i.atype === 'approval_expired').machine).toBe(false);
  });

  test('conditions, clarification, resubmit, cancel, delete, decision changed', () => {
    const cond = one('approval_conditions_set', { category: 'Software', conditions: ['Use the team licence', 'Remove it in March'] }, 'Sam Lee');
    expect(cond.verb).toBe('approved Software with 2 conditions');
    expect(cond.detail).toBe('1. Use the team licence\n2. Remove it in March');
    expect(one('approval_conditions_answered', { cantMeet: 1 }).reason).toBe("1 can't be met as asked");
    expect(one('approval_clarification_requested', { requestedByName: 'Dana Fox', note: 'Which model?' }, 'Sam Lee').verb).toBe('asked Dana Fox a question');
    expect(one('approval_resubmitted', { approverName: 'Sam Lee', note: 'The 14 inch' }).verb).toBe('answered and sent it back to Sam Lee');
    expect(one('approval_cancelled', { category: 'Software' }).verb).toBe('cancelled the approval request for Software');
    expect(one('approval_cancelled', { via: 'merge', cancelled: 2, mergedInto: 'TP-12' }).verb).toBe('cancelled 2 pending approvals: the ticket was merged into TP-12');
    expect(one('approval_deleted', { category: 'Software' }).verb).toBe('deleted the approval request for Software');
    const changed = one('approval_decision_changed', { changedFrom: 'rejected', to: 'approved' }, 'Sam Lee');
    expect(changed.verb).toBe('changed the decision');
    expect([changed.from, changed.to]).toEqual(['Declined', 'Approved']);
  });

  test('the backend sentence (details.summary) is the line when present, without the name in front', () => {
    const item = one('approval_requested', {
      category: 'Hardware', approvers: ['dana@example.com', 'ari@example.com'], amount: 1200, note: 'For the new hire',
      summary: 'Robin Example asked Dana Fox and Ari Moss to approve "Hardware" (CAD 1200): "For the new hire"',
    }, 'Robin Example');
    expect(item.verb).toBe('asked Dana Fox and Ari Moss to approve "Hardware" (CAD 1200): "For the new hire"');
    // the note is already in the sentence: not repeated after it
    expect(item.detail).toBeNull();
    expect(item.actor).toBe('Robin Example');

    const long = `${'The modelling team needs the bigger machine. '.repeat(6)}End.`;
    const cut = `${long.slice(0, 199)}…`;
    expect(one('approval_requested', { category: 'Hardware', note: long, summary: `Robin Example asked Dana Fox to approve "Hardware": "${cut}"` }, 'Robin Example').detail).toBe(long);

    const reminder = one('approval_question_reminder', { recipient: { name: 'Dana Fox' }, reminder: 2, maxReminders: 3, summary: 'Reminder 2 of 3 sent to Dana Fox (teams) about Sam Lee\'s question' }, 'Ticket Pulse');
    expect(reminder.verb).toBe('Reminder 2 of 3 sent to Dana Fox (teams) about Sam Lee\'s question');
    expect(reminder.reason).toBeNull();
    expect(reminder.machine).toBe(true);

    const changed = one('approval_decision_changed', { changedFrom: 'rejected', to: 'approved', summary: 'Sam Lee changed the decision on "Software" from not approved to approved' }, 'Sam Lee');
    expect(changed.verb).toBe('changed the decision on "Software" from not approved to approved');
    expect([changed.from, changed.to]).toEqual([null, null]);
    expect(changed.approvalOutcome).toBe('approved');

    const msg = one('approval_message', { kind: 'question', excerpt: 'Which model?', summary: 'Sam Lee asked Dana Fox: "Which model?"' }, 'Sam Lee');
    expect(msg.verb).toBe('asked Dana Fox: "Which model?"');
    expect(msg.detail).toBeNull();
  });

  test('a type added later uses the backend sentence without the name in front', () => {
    expect(approvalHistoryRow('approval_snoozed', { summary: 'Dana Fox snoozed the approval for a day' }, 'Dana Fox').verb).toBe('snoozed the approval for a day');
    expect(approvalHistoryRow('approval_snoozed', {}, 'Dana Fox').verb).toBe('approval snoozed');
    expect(approvalHistoryRow('status_changed', {}, 'Dana Fox')).toBeNull();
  });

  test('a ticket close: the backend sentence, else "The ticket closed, so … were cancelled"', () => {
    const item = one('approval_closed', { via: 'ticket_closed', closed: 1 }, 'Ticket Pulse');
    expect(item.verb).toBe('The ticket closed, so 1 open approval was cancelled');
    expect(item.event).toBe('system');
    expect(item.machine).toBe(false);
    expect(one('approval_closed', { via: 'ticket_closed', closed: 2 }, 'Ticket Pulse').verb).toBe('The ticket closed, so 2 open approvals were cancelled');
    expect(one('approval_closed', { via: 'ticket_closed', closed: 1, summary: 'The approval closed as not needed because the ticket closed' }, 'Ticket Pulse').verb)
      .toBe('The approval closed as not needed because the ticket closed');
  });
});
