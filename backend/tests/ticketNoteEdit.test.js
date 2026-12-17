import { jest } from '@jest/globals';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

/**
 * FR 08-07 item 8 — edit internal notes. Guards (author-or-admin, notes only,
 * never system), edit-history append + editedAt/editedBy stamps, origin-aware
 * re-mirroring (TP-born → thread_entry_update job; FS-born TP-authored note →
 * direct FS updateConversation; no FS id → local only), no ticket.note_added
 * re-fire, and the FR #9 note marker on FS-born note creates.
 */

const prismaMock = {
  workspace: { findUnique: jest.fn() },
  ticket: { create: jest.fn(), findFirst: jest.fn(), findUnique: jest.fn(), update: jest.fn(), count: jest.fn(), findMany: jest.fn() },
  ticketThreadEntry: { create: jest.fn(), findFirst: jest.fn(), update: jest.fn() },
  technician: { findFirst: jest.fn() },
  ticketAssignmentEpisode: { create: jest.fn(), updateMany: jest.fn() },
  ticketTypeDefinition: { findMany: jest.fn().mockResolvedValue([]) },
  ticketStatusDefinition: {
    findMany: jest.fn().mockResolvedValue([
      { id: 1, workspaceId: 1, name: 'Open', baseStatus: 'Open', sortOrder: 0, isSystem: true, isActive: true },
      { id: 2, workspaceId: 1, name: 'Pending', baseStatus: 'Pending', sortOrder: 1, isSystem: true, isActive: true },
      { id: 3, workspaceId: 1, name: 'Resolved', baseStatus: 'Resolved', sortOrder: 2, isSystem: true, isActive: true },
      { id: 4, workspaceId: 1, name: 'Closed', baseStatus: 'Closed', sortOrder: 3, isSystem: true, isActive: true },
    ]),
  },
  notificationDelivery: { create: jest.fn() },
  $queryRaw: jest.fn(),
};
const ticketActivityRepositoryMock = { create: jest.fn().mockResolvedValue({}) };
const emitTicketEventMock = jest.fn().mockResolvedValue({ status: 'completed' });
const lifecycleMock = {
  emitTicketLifecycleNotifications: jest.fn().mockResolvedValue({ status: 'completed' }),
  emitTicketEvent: emitTicketEventMock,
};
const sendgridMock = { sendEmail: jest.fn() };
const sseBroadcastMock = jest.fn();
const fsClientMock = {
  createReply: jest.fn(),
  addNote: jest.fn(),
  updateConversation: jest.fn(),
};
const mirrorServiceMock = {
  enqueueTicketCreate: jest.fn().mockResolvedValue({ id: 1 }),
  enqueueFieldSync: jest.fn().mockResolvedValue({ id: 2 }),
  enqueueThreadEntry: jest.fn().mockResolvedValue({ id: 3 }),
  enqueueThreadEntryUpdate: jest.fn().mockResolvedValue({ id: 4 }),
  getClient: jest.fn().mockResolvedValue(fsClientMock),
  getInteractiveClient: jest.fn().mockResolvedValue(fsClientMock),
};

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.unstable_mockModule('../src/services/noiseRuleService.js', () => ({ default: { evaluate: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketActivityRepository.js', () => ({ default: ticketActivityRepositoryMock }));
jest.unstable_mockModule('../src/services/ticketThreadRepository.js', () => ({ default: { listForTicket: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketLifecycleNotificationService.js', () => ({ default: lifecycleMock }));
jest.unstable_mockModule('../src/services/requesterRepository.js', () => ({ default: { findByEmail: jest.fn(), createNative: jest.fn() } }));
jest.unstable_mockModule('../src/services/sendgridNotificationService.js', () => ({ default: sendgridMock }));
jest.unstable_mockModule('../src/routes/sse.routes.js', () => ({
  default: {},
  sseManager: { broadcast: sseBroadcastMock },
}));
jest.unstable_mockModule('../src/services/assignmentPipelineService.js', () => ({
  default: { runPipeline: jest.fn() },
}));
jest.unstable_mockModule('../src/services/azureAdService.js', () => ({
  default: { getUserProfile: jest.fn().mockResolvedValue(null) },
}));
jest.unstable_mockModule('../src/services/mirrorService.js', () => ({ default: mirrorServiceMock }));

const { default: ticketService, TP_NOTE_MARKER, htmlSafeThreadInput } = await import('../src/services/ticketService.js');

const author = { email: 'terry@example.com', name: 'Terry Tech', role: 'viewer', workspaceRole: 'member', technicianId: 7, kind: 'member' };
const otherAgent = { email: 'olga@example.com', name: 'Olga Other', role: 'viewer', workspaceRole: 'member', technicianId: 8, kind: 'member' };
const admin = { email: 'ada@example.com', name: 'Ada Admin', role: 'admin', workspaceRole: 'admin', technicianId: null, kind: 'admin' };

const nativeTicket = {
  id: 501,
  workspaceId: 1,
  origin: 'ticketpulse',
  nativeNumber: 1042,
  freshserviceTicketId: null,
  subject: 'Projector flickers',
  status: 'Open',
  priority: 2,
  assignedTechId: null,
  requester: { id: 40, name: 'Rita Requester', email: 'rita@example.com' },
  assignedTech: null,
  internalCategory: null,
  internalSubcategory: null,
};

const baseNote = {
  id: 9002,
  ticketId: 501,
  workspaceId: 1,
  externalEntryId: null,
  source: 'ticketpulse_user',
  eventType: 'note',
  actorName: 'Terry Tech',
  actorEmail: 'terry@example.com',
  authorType: 'agent',
  isPrivate: true,
  visibility: 'private',
  content: 'old text',
  bodyHtml: '<p>old text</p>',
  bodyText: 'old text',
  rawPayload: null,
  mirrorState: 'pending',
};

beforeEach(() => {
  jest.clearAllMocks();
  prismaMock.ticket.findFirst.mockResolvedValue({ ...nativeTicket });
  prismaMock.ticket.update.mockResolvedValue({ ...nativeTicket });
  prismaMock.ticketThreadEntry.findFirst.mockResolvedValue({ ...baseNote });
  prismaMock.ticketThreadEntry.update.mockImplementation(({ data }) => Promise.resolve({ ...baseNote, ...data }));
  fsClientMock.updateConversation.mockResolvedValue({ conversation: { id: 555 } });
});

describe('ticketService.updateNote guards', () => {
  test('the author can edit their own note (case-insensitive email match)', async () => {
    prismaMock.ticketThreadEntry.findFirst.mockResolvedValue({ ...baseNote, actorEmail: 'TERRY@Example.com' });

    const { entry } = await ticketService.updateNote(501, 1, 9002, { bodyHtml: '<p>new text</p>' }, author);

    expect(prismaMock.ticketThreadEntry.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 9002 },
      data: expect.objectContaining({
        bodyHtml: '<p>new text</p>',
        bodyText: 'new text',
        content: 'new text',
        editedAt: expect.any(Date),
        editedBy: 'terry@example.com',
      }),
    }));
    expect(entry.bodyHtml).toBe('<p>new text</p>');
  });

  test('another non-admin agent is refused', async () => {
    await expect(ticketService.updateNote(501, 1, 9002, { bodyHtml: '<p>hijack</p>' }, otherAgent))
      .rejects.toThrow(/author or an admin/i);
    expect(prismaMock.ticketThreadEntry.update).not.toHaveBeenCalled();
  });

  test('an admin who is not the author can edit', async () => {
    await ticketService.updateNote(501, 1, 9002, { bodyHtml: '<p>admin fix</p>' }, admin);
    expect(prismaMock.ticketThreadEntry.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ editedBy: 'ada@example.com' }),
    }));
  });

  test('system notes are immutable even for admins', async () => {
    prismaMock.ticketThreadEntry.findFirst.mockResolvedValue({ ...baseNote, authorType: 'system' });
    await expect(ticketService.updateNote(501, 1, 9002, { bodyHtml: '<p>x</p>' }, admin))
      .rejects.toThrow(/system/i);
  });

  test('replies cannot be edited — only internal notes', async () => {
    prismaMock.ticketThreadEntry.findFirst.mockResolvedValue({ ...baseNote, eventType: 'reply', isPrivate: false });
    await expect(ticketService.updateNote(501, 1, 9002, { bodyHtml: '<p>x</p>' }, author))
      .rejects.toThrow(/internal notes/i);
  });

  test('an empty body is rejected', async () => {
    await expect(ticketService.updateNote(501, 1, 9002, { bodyHtml: '   ' }, author))
      .rejects.toThrow(/body is required/i);
  });
});

describe('ticketService.updateNote history, audit and events', () => {
  test('appends the PRIOR body to rawPayload.editHistory and preserves existing payload keys', async () => {
    prismaMock.ticketThreadEntry.findFirst.mockResolvedValue({
      ...baseNote,
      rawPayload: {
        cc_emails: ['keep@example.com'],
        editHistory: [{ bodyHtml: '<p>v1</p>', bodyText: 'v1', editedAt: '2026-08-07T00:00:00.000Z', editedBy: 'terry@example.com' }],
      },
    });

    await ticketService.updateNote(501, 1, 9002, { bodyHtml: '<p>v3</p>' }, author);

    const { data } = prismaMock.ticketThreadEntry.update.mock.calls[0][0];
    expect(data.rawPayload.cc_emails).toEqual(['keep@example.com']);
    expect(data.rawPayload.editHistory).toHaveLength(2);
    expect(data.rawPayload.editHistory[1]).toEqual(expect.objectContaining({
      bodyHtml: '<p>old text</p>',
      bodyText: 'old text',
      editedBy: 'terry@example.com',
      editedAt: expect.any(String),
    }));
  });

  test('audits note.edited, broadcasts the change, and does NOT re-fire ticket.note_added', async () => {
    await ticketService.updateNote(501, 1, 9002, { bodyHtml: '<p>edited</p>' }, author);

    expect(ticketActivityRepositoryMock.create).toHaveBeenCalledWith(expect.objectContaining({
      activityType: 'note.edited',
      details: expect.objectContaining({ entryId: 9002, preview: 'edited' }),
    }));
    expect(sseBroadcastMock).toHaveBeenCalledWith('ticket-change', expect.objectContaining({
      action: 'note', entryId: 9002, edited: true,
    }), 1);
    expect(emitTicketEventMock).not.toHaveBeenCalled();
  });
});

describe('ticketService.updateNote re-mirroring', () => {
  test('TP-born mirrored note (mirror-<id>) queues a thread_entry_update job — no direct FS call', async () => {
    prismaMock.ticketThreadEntry.findFirst.mockResolvedValue({
      ...baseNote, externalEntryId: 'mirror-777', mirrorState: 'mirrored',
    });

    await ticketService.updateNote(501, 1, 9002, { bodyHtml: '<p>edited</p>' }, author);

    expect(mirrorServiceMock.enqueueThreadEntryUpdate).toHaveBeenCalledWith(1, 501, 9002);
    expect(fsClientMock.updateConversation).not.toHaveBeenCalled();
  });

  test('TP-authored note on an FS-BORN ticket (fs-conv-<id>) updates FreshService directly with the note marker', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({
      ...nativeTicket, origin: 'freshservice', freshserviceTicketId: BigInt(9),
    });
    prismaMock.ticketThreadEntry.findFirst.mockResolvedValue({
      ...baseNote, externalEntryId: 'fs-conv-555', mirrorState: 'mirrored',
    });

    await ticketService.updateNote(501, 1, 9002, { bodyHtml: '<p>edited on fs-born</p>' }, author);

    expect(mirrorServiceMock.getInteractiveClient).toHaveBeenCalledWith(1);
    expect(fsClientMock.updateConversation).toHaveBeenCalledWith(555, {
      body: expect.stringContaining(TP_NOTE_MARKER),
    });
    expect(fsClientMock.updateConversation).toHaveBeenCalledWith(555, {
      body: expect.stringContaining('<p>edited on fs-born</p>'),
    });
    expect(mirrorServiceMock.enqueueThreadEntryUpdate).not.toHaveBeenCalled();
  });

  test('a text-only edit with encoded markup reaches FreshService escaped, never live (review of #813)', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({ ...nativeTicket, origin: 'freshservice', freshserviceTicketId: BigInt(9) });
    prismaMock.ticketThreadEntry.findFirst.mockResolvedValue({ ...baseNote, externalEntryId: 'fs-conv-555', mirrorState: 'mirrored' });

    await ticketService.updateNote(501, 1, 9002, { bodyText: 'see &lt;img src=x onerror=alert(1)&gt;' }, author);

    const { body } = fsClientMock.updateConversation.mock.calls[0][1];
    expect(body).toContain('see &lt;img src=x onerror=alert(1)&gt;');
    expect(body).not.toContain('<img');
  });

  // QA 09-23 #6: Gaby could not edit notes she wrote IN FreshService — they
  // sync in as 'private_note' with her FreshService id, not her e-mail.
  test('a note written in FreshService (private_note) can be edited by its author, matched by FreshService id', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({ ...nativeTicket, origin: 'freshservice', freshserviceTicketId: BigInt(9) });
    prismaMock.ticketThreadEntry.findFirst.mockResolvedValue({
      ...baseNote, eventType: 'private_note', source: 'freshservice_conversation', actorEmail: null, authorType: null,
      actorFreshserviceId: BigInt(1000008456), externalEntryId: 'fs-conversation:777', mirrorState: null,
    });
    prismaMock.technician.findFirst.mockResolvedValue({ freshserviceId: BigInt(1000008456) });

    await ticketService.updateNote(501, 1, 9002, { bodyHtml: '<p>fixed typo</p>' }, author);

    expect(fsClientMock.updateConversation).toHaveBeenCalledWith(777, { body: '<p>fixed typo</p>' });
    expect(prismaMock.ticketThreadEntry.update).toHaveBeenCalled();
  });

  test('someone else’s FreshService note is refused for a non-admin', async () => {
    prismaMock.ticketThreadEntry.findFirst.mockResolvedValue({
      ...baseNote, eventType: 'private_note', actorEmail: null, authorType: null, actorFreshserviceId: BigInt(1000008456),
    });
    prismaMock.technician.findFirst.mockResolvedValue({ freshserviceId: BigInt(5) });
    await expect(ticketService.updateNote(501, 1, 9002, { bodyHtml: '<p>x</p>' }, otherAgent)).rejects.toThrow(/author or an admin/);
  });

  test('FreshService refusing the edit (403) says to edit it there, and nothing changes here', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({ ...nativeTicket, origin: 'freshservice', freshserviceTicketId: BigInt(9) });
    prismaMock.ticketThreadEntry.findFirst.mockResolvedValue({
      ...baseNote, eventType: 'private_note', source: 'freshservice_conversation', externalEntryId: 'fs-conversation:778',
    });
    fsClientMock.updateConversation.mockRejectedValueOnce(Object.assign(new Error('forbidden'), { response: { status: 403 } }));
    await expect(ticketService.updateNote(501, 1, 9002, { bodyHtml: '<p>x</p>' }, admin)).rejects.toThrow(/edit it in FreshService/);
    expect(prismaMock.ticketThreadEntry.update).not.toHaveBeenCalled();
  });

  // Phase DR1/DR5: the canonical `fs-conversation:<id>` stamp the live write
  // now mints resolves exactly like the legacy `fs-conv-<id>` above.
  test('TP-authored note stamped fs-conversation:<id> (canonical) also updates FreshService directly', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({
      ...nativeTicket, origin: 'freshservice', freshserviceTicketId: BigInt(9),
    });
    prismaMock.ticketThreadEntry.findFirst.mockResolvedValue({
      ...baseNote, externalEntryId: 'fs-conversation:555', mirrorState: 'mirrored',
    });

    await ticketService.updateNote(501, 1, 9002, { bodyHtml: '<p>edited canonical</p>' }, author);

    expect(fsClientMock.updateConversation).toHaveBeenCalledWith(555, {
      body: expect.stringContaining('<p>edited canonical</p>'),
    });
    expect(mirrorServiceMock.enqueueThreadEntryUpdate).not.toHaveBeenCalled();
  });

  test('a note with no FS id edits locally only', async () => {
    await ticketService.updateNote(501, 1, 9002, { bodyHtml: '<p>local only</p>' }, author);
    expect(fsClientMock.updateConversation).not.toHaveBeenCalled();
    expect(mirrorServiceMock.enqueueThreadEntryUpdate).not.toHaveBeenCalled();
    expect(prismaMock.ticketThreadEntry.update).toHaveBeenCalled();
  });

  test('an FS queue timeout on the FS-born path aborts BEFORE the local write (503, nothing changed)', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({
      ...nativeTicket, origin: 'freshservice', freshserviceTicketId: BigInt(9),
    });
    prismaMock.ticketThreadEntry.findFirst.mockResolvedValue({ ...baseNote, externalEntryId: 'fs-conv-555' });
    const queueTimeout = new Error('timed out waiting in the rate-limit queue');
    queueTimeout.code = 'FS_QUEUE_TIMEOUT';
    fsClientMock.updateConversation.mockRejectedValue(queueTimeout);

    await expect(ticketService.updateNote(501, 1, 9002, { bodyHtml: '<p>busy</p>' }, author))
      .rejects.toMatchObject({ statusCode: 503 });
    expect(prismaMock.ticketThreadEntry.update).not.toHaveBeenCalled();
  });
});

describe('FS-born note creates carry the TP note marker (FR 08-07 #9)', () => {
  beforeEach(() => {
    prismaMock.ticketThreadEntry.create.mockImplementation(({ data }) => Promise.resolve({ id: 9001, ...data }));
  });

  test('addPrivateNote on an FS-born ticket prefixes the FS body with the marker; the local entry stays clean', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({
      ...nativeTicket, origin: 'freshservice', freshserviceTicketId: BigInt(9),
    });
    fsClientMock.addNote.mockResolvedValue({ conversation: { id: 42002 } });

    const { entry } = await ticketService.addPrivateNote(501, 1, { bodyText: 'fs-born internal' }, author);

    const [, sentBody] = fsClientMock.addNote.mock.calls[0];
    expect(sentBody.startsWith('<p style=')).toBe(true);
    expect(sentBody).toContain(TP_NOTE_MARKER);
    expect(sentBody).toContain('Terry Tech');
    expect(sentBody).toContain('fs-born internal');
    // Local cache keeps the clean body — the marker is FS-side noise control.
    expect(entry.bodyHtml == null || !entry.bodyHtml.includes(TP_NOTE_MARKER)).toBe(true);
    expect(entry.bodyText).toBe('fs-born internal');
  });

  test('FS-born public replies go unmarked (requester-facing)', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({
      ...nativeTicket, origin: 'freshservice', freshserviceTicketId: BigInt(9),
    });
    fsClientMock.createReply.mockResolvedValue({ conversation: { id: 42003 } });

    await ticketService.addReply(501, 1, { bodyText: 'hello requester' }, author);

    const [, replyBody] = fsClientMock.createReply.mock.calls[0];
    expect(replyBody).not.toContain(TP_NOTE_MARKER);
  });
});

// 4.4.81: a note sent with the same HTML in its TEXT and HTML fields stored the
// tags in body_text / content (the API, webhooks and Teams showed them). The
// writers now store text derived from the sanitized HTML for that shape only;
// text-only sends stay exactly as typed (review of #815).
describe('the same markup in the text field: the stored text is derived plain text', () => {
  const NOTE_HTML = '<p>Hello <b>team</b></p><ul><li>one</li></ul>';
  const NOTE_TEXT = 'Hello team\n\none';

  beforeEach(() => {
    prismaMock.ticketThreadEntry.create.mockImplementation(({ data }) => Promise.resolve({ id: 9001, ...data }));
    prismaMock.ticketThreadEntry.findMany = jest.fn().mockResolvedValue([]);
  });

  test('addPrivateNote with the same HTML as bodyText and bodyHtml stores derived text', async () => {
    await ticketService.addPrivateNote(501, 1, { bodyText: NOTE_HTML, bodyHtml: NOTE_HTML }, author);
    const { data } = prismaMock.ticketThreadEntry.create.mock.calls[0][0];
    expect(data.bodyHtml).toBe(NOTE_HTML);
    expect(data.bodyText).toBe(NOTE_TEXT);
    expect(data.content).toBe(NOTE_TEXT);
  });

  test('the same markup with whitespace differences is derived too', async () => {
    await ticketService.addPrivateNote(501, 1, { bodyText: `  ${NOTE_HTML}\n`, bodyHtml: NOTE_HTML.replace('</p>', '</p>\n') }, author);
    const { data } = prismaMock.ticketThreadEntry.create.mock.calls[0][0];
    expect(data.bodyText).toBe(NOTE_TEXT);
  });

  test('disallowed markup sent in both fields is sanitized out of the HTML body and the text', async () => {
    const both = '<p>ok</p><script>alert(1)</script>';
    await ticketService.addPrivateNote(501, 1, { bodyText: both, bodyHtml: both }, author);
    const { data } = prismaMock.ticketThreadEntry.create.mock.calls[0][0];
    expect(data.bodyHtml).toBe('<p>ok</p>');
    expect(data.bodyText).toBe('ok');
  });

  // Review of #815: the composer, the team-forward dialog and the merge reply
  // send bodyText ALONE for plain messages — that text is never read as HTML.
  test.each([
    'Please use <b> for bold\nThanks',
    'Call Pat <pat@example.com>',
    'Page <title> missing',
    '<p>typed as text</p>',
  ])('a text-only send is stored exactly as typed: %j', async (typed) => {
    await ticketService.addPrivateNote(501, 1, { bodyText: typed }, author);
    const { data } = prismaMock.ticketThreadEntry.create.mock.calls[0][0];
    expect(data.bodyText).toBe(typed);
    expect(data.content).toBe(typed);
    expect(data.bodyHtml).toBeNull();
  });

  test('the note event marks its text as plain, so the webhook sends a typed "<div>x</div>" as typed', async () => {
    await ticketService.addPrivateNote(501, 1, { bodyText: '<div>x</div>' }, author);
    const call = emitTicketEventMock.mock.calls.find(([type]) => type === 'ticket.note_added');
    expect(call[2].extra).toEqual(expect.objectContaining({ bodyText: '<div>x</div>', bodyTextIsPlain: true }));
  });

  test('a text-only reply is stored as typed (it is e-mailed through textToReplyHtml, escaped)', async () => {
    await ticketService.addReply(501, 1, { bodyText: 'Please use <b> for bold\nThanks' }, author).catch(() => null);
    const { data } = prismaMock.ticketThreadEntry.create.mock.calls[0][0];
    expect(data.bodyText).toBe('Please use <b> for bold\nThanks');
    expect(data.bodyHtml).toBeNull();
  });

  test('text that only mentions a tag next to its own HTML is kept as the text', async () => {
    await ticketService.addPrivateNote(501, 1, { bodyText: 'use <b> for bold', bodyHtml: '<p>use &lt;b&gt; for bold</p>' }, author);
    const { data } = prismaMock.ticketThreadEntry.create.mock.calls[0][0];
    expect(data.bodyText).toBe('use <b> for bold');
    expect(data.bodyHtml).toBe('<p>use &lt;b&gt; for bold</p>');
  });

  test('htmlSafeThreadInput (also used by the reply-to-participant path): only the same markup in both fields', () => {
    expect(htmlSafeThreadInput({ bodyText: NOTE_HTML, bodyHtml: NOTE_HTML })).toEqual({ input: { bodyText: null, bodyHtml: NOTE_HTML }, htmlInText: true });
    expect(htmlSafeThreadInput({ bodyText: 'Call Pat <pat@example.com>' }).htmlInText).toBe(false);
    expect(htmlSafeThreadInput({ bodyText: NOTE_HTML }).htmlInText).toBe(false);
    expect(htmlSafeThreadInput({ bodyText: 'use <b> for bold', bodyHtml: '<p>use &lt;b&gt; for bold</p>' }).htmlInText).toBe(false);
    expect(htmlSafeThreadInput({ bodyText: 'Hello team', bodyHtml: '<p>Hello team</p>' }).htmlInText).toBe(false);
  });

  test('plain text with "a < b" and an [Image: …] marker is stored as typed', async () => {
    await ticketService.addPrivateNote(501, 1, { bodyText: 'disk a < b, see [Image: screen-1.png]', bodyHtml: '<p>disk a &lt; b, see [Image: screen-1.png]</p>' }, author);
    const { data } = prismaMock.ticketThreadEntry.create.mock.calls[0][0];
    expect(data.bodyText).toBe('disk a < b, see [Image: screen-1.png]');
  });

  test('addReply derives the text the same way', async () => {
    await ticketService.addReply(501, 1, { bodyText: NOTE_HTML, bodyHtml: NOTE_HTML }, author).catch(() => null);
    const { data } = prismaMock.ticketThreadEntry.create.mock.calls[0][0];
    expect(data.bodyText).toBe(NOTE_TEXT);
  });

  test('updateNote with HTML in the text field stores derived text', async () => {
    await ticketService.updateNote(501, 1, 9002, { bodyHtml: NOTE_HTML, bodyText: NOTE_HTML }, author);
    expect(prismaMock.ticketThreadEntry.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ bodyHtml: NOTE_HTML, bodyText: NOTE_TEXT, content: NOTE_TEXT }),
    }));
  });

  test('updateNote with text only keeps it as typed', async () => {
    await ticketService.updateNote(501, 1, 9002, { bodyText: 'Please use <b> for bold' }, author);
    expect(prismaMock.ticketThreadEntry.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ bodyHtml: null, bodyText: 'Please use <b> for bold' }),
    }));
  });
});

describe('migration ↔ model sync (thread_entry_edits)', () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

  test('schema.prisma maps editedAt/editedBy onto edited_at/edited_by', () => {
    const schema = fs.readFileSync(path.join(repoRoot, 'prisma', 'schema.prisma'), 'utf8');
    const model = schema.slice(schema.indexOf('model TicketThreadEntry'), schema.indexOf('@@map("ticket_thread_entries")'));
    expect(model).toMatch(/editedAt\s+DateTime\?\s+@map\("edited_at"\)/);
    expect(model).toMatch(/editedBy\s+String\?\s+@map\("edited_by"\)\s+@db\.VarChar\(255\)/);
  });

  test('the idempotent migration adds both columns to ticket_thread_entries', () => {
    const sql = fs.readFileSync(
      path.join(repoRoot, 'prisma', 'migrations', '20260808000000_thread_entry_edits', 'migration.sql'),
      'utf8',
    );
    expect(sql).toContain('ALTER TABLE "ticket_thread_entries" ADD COLUMN IF NOT EXISTS "edited_at" TIMESTAMP(3);');
    expect(sql).toContain('ALTER TABLE "ticket_thread_entries" ADD COLUMN IF NOT EXISTS "edited_by" VARCHAR(255);');
  });
});
