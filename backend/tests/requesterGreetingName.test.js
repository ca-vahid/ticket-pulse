/**
 * QA 11-30 #5b — {{ requester.greetingName }}: the requester's real first
 * name for "Hi …,", or "there". Additive: {{ requester.firstName }} keeps its
 * behaviour (it may still guess from the address). Invented names only.
 */
import { jest } from '@jest/globals';

const prismaMock = { requester: { findUnique: jest.fn(), update: jest.fn() } };
jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock, prisma: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

const {
  requesterGreetingName, requesterFirstName, requesterContextFromSource, enrichEventContextWithRequesterProfile,
} = await import('../src/services/requesterProfileService.js');
const { notificationVariableCatalog } = await import('../src/services/notificationWorkflowDefinition.js');
const { lintWorkflowDefinition } = await import('../src/services/notificationWorkflowWatchService.js');

describe('requesterGreetingName', () => {
  test.each([
    [{ name: 'Alex Example', email: 'alex.example@example.com' }, 'Alex'],
    [{ name: 'Example, Alex', email: 'alex.example@example.com' }, 'Alex'],
    [{ name: 'Alex Example (Contractor)', email: 'a@example.com' }, 'Alex'],
    [{ name: '  Zoë  Example ', email: 'zoe@example.com' }, 'Zoë'],
    [{ name: "O'Neil Example", email: 'oneil@example.com' }, "O'Neil"],
    // Not a real name → "there".
    [{ name: '', email: 'alex.example@example.com' }, 'there'],
    [{ name: null, email: null }, 'there'],
    [{ name: 'alex.example@example.com', email: 'alex.example@example.com' }, 'there'],
    [{ name: 'alex.example', email: 'alex.example@example.com' }, 'there'],
    [{ name: 'AEXAMPLE', email: 'aexample@example.com' }, 'there'],
    [{ name: 'aexample Team', email: 'aexample@example.com' }, 'there'],
    [{ name: '12345', email: 'n@example.com' }, 'there'],
    // Dots split words like spaces.
    [{ name: 'Alex.Example', email: 'a.example@example.com' }, 'Alex'],
    // A mailbox or a team, not a person.
    [{ name: 'Example Help Desk', email: 'helpdesk@example.com' }, 'there'],
    [{ name: 'IT Help Desk', email: 'it@example.com' }, 'there'],
    [{ name: 'IT Services', email: 'itservices@example.com' }, 'there'],
    [{ name: 'Example HelpDesk', email: 'hd@example.com' }, 'there'],
    [{ name: 'Example Support', email: 'support@example.com' }, 'there'],
    [{ name: 'Facilities Team', email: 'facilities@example.com' }, 'there'],
    [{ name: 'noreply', email: 'noreply@example.com' }, 'there'],
    [{ name: 'Example No-Reply', email: 'x@example.com' }, 'there'],
    [{ name: 'J. Example', email: 'j@example.com' }, 'there'],
    // Words that merely contain those letters are still names.
    [{ name: 'Steamy Example', email: 's@example.com' }, 'Steamy'],
    [{ name: 'Ita Example', email: 'ita.example@example.com' }, 'Ita'],
  ])('%j → %s', (requester, expected) => {
    expect(requesterGreetingName(requester)).toBe(expected);
  });

  test('firstName keeps its behaviour (it still reads a name out of the address)', () => {
    expect(requesterFirstName({ name: '', email: 'alex.example@example.com' })).toBe('Alex');
    expect(requesterGreetingName({ name: '', email: 'alex.example@example.com' })).toBe('there');
  });
});

describe('on the workflow context and in the variable picker', () => {
  test('requesterContextFromSource carries both names', () => {
    const ctx = requesterContextFromSource({ id: 1, name: 'Alex Example', email: 'alex.example@example.com' });
    expect(ctx).toMatchObject({ firstName: 'Alex', greetingName: 'Alex' });
    expect(requesterContextFromSource({ id: 2, name: '', email: 'sam.example@example.com' })).toMatchObject({ firstName: 'Sam', greetingName: 'there' });
  });

  test('an already-enriched context (made before this existed) gets greetingName filled in', async () => {
    const eventContext = { requester: { id: 1, name: 'Alex Example', email: 'alex.example@example.com', firstName: 'Alex', locationSource: 'entra' } };
    const out = await enrichEventContextWithRequesterProfile(eventContext);
    expect(out.requester).toMatchObject({ firstName: 'Alex', greetingName: 'Alex' });
    const done = { requester: { ...eventContext.requester, greetingName: 'Alex' } };
    expect(await enrichEventContextWithRequesterProfile(done)).toBe(done);
  });

  test('listed in the variable catalogue, so the editor offers it and the linter accepts it', () => {
    const row = notificationVariableCatalog().find((v) => v.path === 'requester.greetingName');
    expect(row).toMatchObject({ group: 'Requester', token: '{{ requester.greetingName }}' });
    const findings = lintWorkflowDefinition({ nodes: [{ id: 'send', type: 'send_email', data: { label: 'Send email', html: '<p>Hi {{ requester.greetingName }},</p>' } }] });
    expect(findings.filter((f) => /greetingName/.test(f.message || ''))).toEqual([]);
  });
});
