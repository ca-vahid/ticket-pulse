/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, test } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import HandBackMarker, { handBackWords } from './HandBackMarker';
import { buildHistoryItems, returnedFromTeamDetail, returnedFromTeamSentence } from '../../utils/ticketHistory';

// 8 Dec 2026: the requester wrote to IT again on a ticket handed over to
// another team; it reopened and came back. Invented people only.

const HAND_BACK = {
  at: '2026-12-08T18:00:00Z',
  teamLabel: 'Example Solutions',
  fromName: 'Alex Example',
  fromEmail: 'alex@example.com',
  workspaceName: 'IT',
  handedOverBy: 'jordan.lee@example.com',
  outcome: 'assigned_back',
  assignedTechName: 'Jordan Lee',
};

afterEach(() => cleanup());

describe('HandBackMarker (the header line)', () => {
  test('"Back from <team> · <writer> wrote to IT on <date>", the hand-over line\'s quiet style', () => {
    render(<HandBackMarker handBack={HAND_BACK} />);
    const line = screen.getByTestId('handed-back-marker');
    expect(line).toHaveTextContent('Back from Example Solutions');
    expect(line).toHaveTextContent(/Alex Example wrote to IT on Dec 8/);
    expect(line.className).toContain('text-muted-foreground');
    expect(line.querySelector('svg')).not.toBeNull();
  });

  test('no hand-back → nothing; a writer without a name reads from the address or a technician', () => {
    const { container } = render(<HandBackMarker handBack={null} />);
    expect(container).toBeEmptyDOMElement();
    expect(handBackWords({ ...HAND_BACK, fromName: null, fromEmail: 'sam.other@example.com' }).writer).toBe('Sam Other');
    expect(handBackWords({ ...HAND_BACK, fromName: null, fromEmail: 'jordan.lee@example.com' }, [{ email: 'jordan.lee@example.com', name: 'Jordan Lee' }]).writer).toBe('Jordan Lee');
    expect(handBackWords({ ...HAND_BACK, workspaceName: null }).ws).toBe('us');
  });
});

describe('Activity tab: returned_from_team', () => {
  test('"Alex Example wrote to IT again" with where it went (and the first row name still reads)', () => {
    const items = buildHistoryItems({
      activities: [{
        id: 1, activityType: 'returned_from_team', performedBy: 'Alex Example', performedAt: HAND_BACK.at,
        details: { teamLabel: 'Example Solutions', workspaceName: 'IT', outcome: 'assigned_back', assignedTechName: 'Jordan Lee', actorKind: 'system' },
      }],
    });
    const row = items.find((i) => i.atype === 'returned_from_team');
    expect(row).toMatchObject({ actor: 'Alex Example', verb: 'wrote to IT again', detail: 'Back from Example Solutions · given back to Jordan Lee', machine: false });
  });

  test('the detail says why it did not go back', () => {
    expect(returnedFromTeamSentence({})).toBe('wrote to this team again');
    const legacy = buildHistoryItems({ activities: [{ id: 3, activityType: 'handed_back', performedBy: 'Alex Example', performedAt: HAND_BACK.at, details: { teamLabel: 'Example Solutions', workspaceName: 'IT' } }] });
    expect(legacy.find((i) => i.atype === 'handed_back')).toMatchObject({ verb: 'wrote to IT again', detail: 'Back from Example Solutions' });
    expect(returnedFromTeamDetail({ teamLabel: 'Example Solutions', outcome: 'sent_for_assignment', notGivenBack: 'hander_away', handedOverByName: 'Jordan Lee' }))
      .toBe('Back from Example Solutions · sent for assignment (Jordan Lee is away)');
    expect(returnedFromTeamDetail({ teamLabel: 'Example Solutions', outcome: 'sent_for_assignment', notGivenBack: 'hander_unknown' }))
      .toBe('Back from Example Solutions · sent for assignment');
    expect(returnedFromTeamDetail({ teamLabel: 'Example Solutions', outcome: 'sent_for_assignment', notGivenBack: 'hander_unknown', coordinatorsAlerted: 2 }))
      .toBe('Back from Example Solutions · sent for assignment · coordinators told');
    // QA 12-18 #4: a family parent stays with the Comings & Goings owner.
    expect(returnedFromTeamDetail({ teamLabel: 'Example Solutions', outcome: 'family_parent_kept' }))
      .toBe('Back from Example Solutions · stayed with the family owner');
  });

  test('a reopen sent for assignment reads as its own row', () => {
    const items = buildHistoryItems({
      activities: [{ id: 2, activityType: 'reopen_sent_for_assignment', performedBy: 'Ticket Pulse', performedAt: HAND_BACK.at, details: { note: 'Reopened by a reply with no one assigned; sent for assignment.', actorKind: 'system' } }],
    });
    expect(items.find((i) => i.atype === 'reopen_sent_for_assignment')).toMatchObject({ verb: 'sent the reopened ticket for assignment', machine: false });
  });
});
