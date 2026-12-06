import { jest } from '@jest/globals';

/**
 * Dark mode for workflow e-mails (Dec 2026): a fixed, code-owned style block
 * (WORKFLOW_DARK_MODE_CSS) and the color-scheme metas go in the head of a
 * workflow e-mail that opts in (uses a tp-dm-* class), at the transport hand-off
 * only — never in what the app stores or shows, nor in Preview. The send itself
 * is tested in dsHandOverRelayIngest (processDelivery). A template's
 * class="tp-dm-…" survives sanitizing.
 * Invented addresses only.
 */

const prismaMock = {
  notificationWorkflowRun: { create: jest.fn(), update: jest.fn(), findMany: jest.fn() },
  notificationWorkflowStepRun: { create: jest.fn(), update: jest.fn() },
  notificationWorkflow: { findUnique: jest.fn(), findFirst: jest.fn() },
  notificationWorkflowVersion: { findUnique: jest.fn() },
  notificationLlmToolPolicy: { findUnique: jest.fn() },
  notificationEmailSignature: { findUnique: jest.fn() },
  publicTicketStatusSettings: { upsert: jest.fn() },
  publicTicketStatusLink: { findUnique: jest.fn() },
  ticket: { findFirst: jest.fn(), findMany: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
  customFieldDefinition: { findMany: jest.fn() },
  competencyCategory: { findMany: jest.fn(), findFirst: jest.fn() },
  ticketActivity: { create: jest.fn(), findMany: jest.fn() },
  mirrorJob: { findFirst: jest.fn(), create: jest.fn() },
  ticketThreadEntry: { findMany: jest.fn(), findFirst: jest.fn() },
  notificationDelivery: { upsert: jest.fn(), findUnique: jest.fn(), update: jest.fn(), create: jest.fn() },
  mailboxConnection: { findMany: jest.fn() },
  requester: { findMany: jest.fn() },
  technician: { findMany: jest.fn() },
  workspaceAccess: { findMany: jest.fn() },
  workspace: { findUnique: jest.fn() },
};
const processDelivery = jest.fn().mockResolvedValue({ success: true, status: 'sent' });

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/services/alsoForNotifyService.js', () => ({ default: {}, additionalRequesterCc: jest.fn().mockResolvedValue([]), isAlsoForNotifyEnabled: jest.fn().mockResolvedValue(false) }));
jest.unstable_mockModule('../src/services/settingsRepository.js', () => ({ default: { get: jest.fn(async () => null), set: jest.fn(), delete: jest.fn() } }));
jest.unstable_mockModule('../src/services/notificationDeliveryService.js', () => ({ processDelivery }));
jest.unstable_mockModule('../src/services/ticketActivityRepository.js', () => ({ default: { create: jest.fn().mockResolvedValue({}) } }));
jest.unstable_mockModule('../src/services/mirrorService.js', () => ({ default: { enqueueFieldSync: jest.fn().mockResolvedValue({}) } }));
jest.unstable_mockModule('../src/routes/sse.routes.js', () => ({ default: {}, sseManager: { broadcast: jest.fn() } }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

const { executeDefinition } = await import('../src/services/notificationWorkflowEngine.js');
const { WORKFLOW_DARK_MODE_CSS, withWorkflowDarkMode, withBaseFont, bulletproofButtons } = await import('../src/utils/emailHtmlHardening.js');
const { EMAIL_SANITIZE_OPTIONS } = await import('../src/services/notificationWorkflowSignatureService.js');
const sanitizeHtml = (await import('sanitize-html')).default;

const count = (s, needle) => String(s).split(needle).length - 1;

describe('withWorkflowDarkMode', () => {
  const OPT = '<p class="tp-dm-text">Hello</p>';

  test('opt-in: a body without a tp-dm- class comes back unchanged', () => {
    expect(withWorkflowDarkMode('<p>Hello</p>')).toBe('<p>Hello</p>');
    expect(withWorkflowDarkMode('<html><head></head><body><p class="note">x</p></body></html>')).toBe('<html><head></head><body><p class="note">x</p></body></html>');
  });

  test('a fragment is wrapped in a minimal document with the metas and the block in its head', () => {
    const out = withWorkflowDarkMode(OPT);
    expect(out.startsWith('<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><style')).toBe(true);
    expect(out).toContain(WORKFLOW_DARK_MODE_CSS);
    expect(out.endsWith(`<body>${OPT}</body></html>`)).toBe(true);
  });

  test('an existing <head> (or <html>, or <body>) gets the block once; never a <header>', () => {
    const doc = withWorkflowDarkMode('<html><head><title>x</title></head><body><header class="tp-dm-clear">hi</header></body></html>');
    expect(doc).toMatch(/^<html><head><meta name="color-scheme"/);
    expect(count(doc, '<style')).toBe(1);
    expect(withWorkflowDarkMode('<html><body class="tp-dm-clear">x</body></html>')).toMatch(/^<html><head><meta name="color-scheme".*<\/style><\/head><body class="tp-dm-clear">x<\/body><\/html>$/s);
    expect(withWorkflowDarkMode('<body style="a:b"><p class="tp-dm-text">x</p></body>')).toMatch(/<\/head><body style="a:b"><p class="tp-dm-text">x<\/p><\/body><\/html>$/);
    expect(withWorkflowDarkMode('<header class="tp-dm-text">x</header>')).toContain('<body><header class="tp-dm-text">x</header></body>');
  });

  test('idempotent: a second pass (a resend of a stored body) adds nothing', () => {
    const once = withWorkflowDarkMode(bulletproofButtons(withBaseFont(OPT)));
    expect(withWorkflowDarkMode(once)).toBe(once);
    expect(count(withWorkflowDarkMode(once), 'prefers-color-scheme:dark')).toBe(1);
    expect(withWorkflowDarkMode('')).toBe('');
  });
  test('the CSS: only the dark-mode media query and Outlook.com\'s dark attributes act', () => {
    expect(WORKFLOW_DARK_MODE_CSS).toContain(':root{color-scheme:light dark;supported-color-schemes:light dark}');
    expect(WORKFLOW_DARK_MODE_CSS).toContain('@media (prefers-color-scheme:dark){');
    expect(WORKFLOW_DARK_MODE_CSS).toContain('.tp-dm-clear{background:transparent!important;background-color:transparent!important}');
    expect(WORKFLOW_DARK_MODE_CSS).toContain('[data-ogsc] .tp-dm-green{color:#6EE7B7!important}');
    // Outside those, no rule selects a tp-dm class (light mode unchanged).
    const outside = WORKFLOW_DARK_MODE_CSS.replace(/@media \(prefers-color-scheme:dark\)\{[\s\S]*?\n\}/, '').replace(/\[data-og(?:sb|sc)\] \.tp-dm-[a-z]+\{[^}]*\}/g, '');
    expect(outside).not.toMatch(/tp-dm-/);
  });

  test('a template\'s class="tp-dm-clear" survives the template sanitizer', () => {
    const clean = sanitizeHtml('<table><tr><td class="tp-dm-clear tp-dm-text" style="background:#f8fafc">x</td></tr></table><p class="tp-dm-muted">y</p>', EMAIL_SANITIZE_OPTIONS);
    expect(clean).toContain('class="tp-dm-clear tp-dm-text"');
    expect(clean).toContain('class="tp-dm-muted"');
    // …while a template's own <style> is still stripped (the block is code-owned).
    expect(sanitizeHtml('<style>.x{}</style><p>a</p>', EMAIL_SANITIZE_OPTIONS)).toBe('<p>a</p>');
  });
});

describe('a sent workflow e-mail', () => {
  const workflow = { id: 80, workspaceId: 1, triggerType: 'ticket.created', publishedVersion: 1, versions: [] };
  const definition = {
    version: 2,
    metadata: {},
    nodes: [
      { id: 'trigger', type: 'trigger', data: { triggerType: 'ticket.created' } },
      { id: 'recipients', type: 'recipient_resolver', data: { to: ['requester'], cc: [], bcc: [] } },
      {
        id: 'template',
        type: 'template_render',
        data: { contentSource: 'template_only', subject: 'We have it', html: '<div class="tp-dm-clear" style="background:#eef2ff"><p class="tp-dm-text">Thanks</p></div>', text: 'Thanks' },
      },
      { id: 'send', type: 'send_email', data: { provider: 'sendgrid', includeFooter: false, includeHeader: false } },
    ],
    edges: [
      { id: 'e1', source: 'trigger', target: 'recipients' },
      { id: 'e2', source: 'recipients', target: 'template' },
      { id: 'e3', source: 'template', target: 'send' },
    ],
  };
  const context = () => ({
    event: { type: 'ticket.created', source: 'test', occurredAt: '2026-12-06T10:00:00.000Z', dedupeStamp: `t-${Math.random()}` },
    workspace: { id: 1, name: 'IT', timezone: 'America/Vancouver' },
    ticket: { id: 100, workspaceId: 1, subject: 'Laptop', status: 'Open', isNoise: false, ccEmails: [], toEmails: [] },
    requester: { name: 'Rita Example', email: 'rita.example@ourco.example' },
    assignedAgent: null,
    previousAgent: null,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    let stepId = 100;
    prismaMock.notificationWorkflowRun.create.mockImplementation(({ data }) => Promise.resolve({ id: 900, ...data }));
    prismaMock.notificationWorkflowRun.update.mockResolvedValue({});
    prismaMock.notificationWorkflowStepRun.create.mockImplementation(({ data }) => Promise.resolve({ id: stepId += 1, ...data }));
    prismaMock.notificationWorkflowStepRun.update.mockResolvedValue({});
    prismaMock.notificationLlmToolPolicy.findUnique.mockResolvedValue(null);
    prismaMock.publicTicketStatusSettings.upsert.mockResolvedValue({ enabled: false });
    prismaMock.publicTicketStatusLink.findUnique.mockResolvedValue(null);
    prismaMock.ticket.findFirst.mockResolvedValue({ id: 100, workspaceId: 1 });
    prismaMock.ticket.findMany.mockResolvedValue([]);
    prismaMock.ticket.update.mockResolvedValue({});
    prismaMock.ticketActivity.findMany.mockResolvedValue([]);
    prismaMock.mirrorJob.findFirst.mockResolvedValue({ id: 1 });
    prismaMock.ticketThreadEntry.findMany.mockResolvedValue([]);
    prismaMock.ticketThreadEntry.findFirst.mockResolvedValue(null);
    prismaMock.notificationEmailSignature.findUnique.mockResolvedValue(null);
    prismaMock.notificationDelivery.findUnique.mockResolvedValue(null);
    prismaMock.notificationDelivery.update.mockResolvedValue({});
    prismaMock.notificationDelivery.create.mockImplementation(({ data }) => Promise.resolve({ id: 700, ...data }));
    prismaMock.customFieldDefinition.findMany.mockResolvedValue([]);
    prismaMock.mailboxConnection.findMany.mockResolvedValue([]);
    prismaMock.requester.findMany.mockResolvedValue([]);
    prismaMock.technician.findMany.mockResolvedValue([]);
  });

  test('what the app stores and shows (the delivery body, the step output) never carries the block, even for an opt-in template', async () => {
    const res = await executeDefinition({ workflow, definition, eventContext: context(), executionMode: 'live' });
    const delivery = processDelivery.mock.calls[0][0];
    expect(delivery.htmlBody).toMatch(/class="tp-dm-clear"/);
    expect(delivery.htmlBody).toMatch(/class="tp-dm-text"/);
    expect(delivery.htmlBody).not.toMatch(/<style|color-scheme|prefers-color-scheme/);
    expect(JSON.stringify(res)).not.toMatch(/prefers-color-scheme|name=\\"color-scheme/);
    expect(delivery.textBody).toBe('Thanks');
  });

  test('Preview leaves it out too', async () => {
    const res = await executeDefinition({ workflow, definition, eventContext: context(), executionMode: 'preview' });
    expect(JSON.stringify(res)).not.toContain('prefers-color-scheme');
    expect(processDelivery).not.toHaveBeenCalled();
  });});
