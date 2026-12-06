import { describe, it, expect } from '@jest/globals';
import { handOverOpeningHtml } from '../src/services/handOverForward.js';

describe('hand-over forward opening (agreed with the partner team)', () => {
  it('greets the team, says the people were told, and where to reply — without naming any agent', () => {
    const html = handOverOpeningHtml({ teamLabel: 'Example Solutions Team', requesterName: 'Alice Example', requesterNotified: true });
    expect(html).toContain('Hi Example Solutions Team,');
    expect(html).toContain('This request falls under your area, so IT has passed it to you.');
    expect(html).toContain("Alice and everyone on the thread have been told you'll be in touch.");
    expect(html).toContain("Please reply to them directly; there's no need to copy IT.");
    expect(html).toContain('The full conversation is below, newest first.');
    expect(html).not.toMatch(/Note from IT/);
  });

  it('leaves out the "have been told" line when no notice goes out', () => {
    const html = handOverOpeningHtml({ teamLabel: 'Example Solutions Team', requesterName: 'Alice Example', requesterNotified: false });
    expect(html).not.toMatch(/have been told/);
    expect(html).toContain('Please reply to them directly');
  });

  it('puts the agent note under "Note from IT:" when there is one', () => {
    const html = handOverOpeningHtml({ teamLabel: 'Example Solutions Team', requesterName: 'Alice', requesterNotified: true, agentNoteHtml: '<p>Urgent before Friday.</p>' });
    expect(html).toContain('<b>Note from IT:</b>');
    expect(html).toContain('<p>Urgent before Friday.</p>');
    expect(html.indexOf('Note from IT')).toBeLessThan(html.indexOf('The full conversation is below'));
  });

  it('falls back to "The requester" for an unusable name and escapes the team label', () => {
    const html = handOverOpeningHtml({ teamLabel: 'R&D <Team>', requesterName: 'Accounts-Payable@x <bot>', requesterNotified: true });
    expect(html).toContain('Hi R&amp;D &lt;Team&gt;,');
    expect(html).toContain('The requester and everyone on the thread');
    expect(html).not.toContain('<bot>');
  });
});
