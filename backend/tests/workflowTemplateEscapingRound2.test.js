import { jest } from '@jest/globals';

/**
 * Review of #813, round 2: child-ticket descriptions are always escaped HTML;
 * `| raw` cannot smuggle outsider text in through a filter argument; capture is
 * not escaped twice; escape / escape_once / text_to_html print as they are;
 * `| machine` keeps ISO; the raw check never throws at run time; add-note and
 * recorded-mail text is stored decoded; JSON webhook bodies stay valid JSON.
 * Invented data only.
 */
const prismaMock = {
  ticket: { findUnique: jest.fn() },
  ticketThreadEntry: { create: jest.fn() },
};
const createTicketMock = jest.fn();
jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/services/ticketService.js', () => ({ default: { createTicket: createTicketMock } }));

const { renderWorkflowTemplate: render, renderChildDescription, webhookBodyIsJson } = await import('../src/services/notificationWorkflowEngine.js');
const { executeCreateChildTicketNode, executeAddNoteNode } = await import('../src/services/notificationWorkflowActionNodes.js');
const { buildDefaultWorkflowDefinition, validateWorkflowDefinition, assertValidWorkflowDefinition } = await import('../src/services/notificationWorkflowDefinition.js');
const { rawOutsiderUses, prepareHtmlTemplate, isOutsiderVariable } = await import('../src/utils/workflowTemplateEscaping.js');
const { looksLikeRealHtml } = await import('../src/utils/htmlContent.js');

const MARKUP = '<a href="https://evil.example">click</a> <img src=x onerror=alert(1)>';
const ctx = () => ({
  workspace: { id: 1, name: 'IT', timezone: 'America/Vancouver' },
  ticket: { id: 7, subject: 'Dock "B" & screen', descriptionText: `Line one\n${MARKUP}`, createdAt: '2026-10-28T19:34:00.000Z', tags: ['a"b', 'c'] },
  requester: { name: "Dana O'Neil", profileSyncedAt: '2026-11-02T08:00:00.000Z' },
  event: { extra: { changesTableHtml: '<table><tr><td>x</td></tr></table>' } },
});
const html = (t) => render(t, ctx(), { html: true });

beforeEach(() => {
  jest.clearAllMocks();
  prismaMock.ticket.findUnique.mockResolvedValue({ id: 7, workspaceId: 1, requesterId: 3, nativeNumber: 1042, freshserviceTicketId: null, origin: 'ticketpulse' });
  prismaMock.ticketThreadEntry.create.mockImplementation(({ data }) => Promise.resolve({ id: 99, ...data }));
  createTicketMock.mockResolvedValue({ id: 8, displayRef: 'TP-1043' });
});

describe('I-1: a child ticket description is always escaped HTML', () => {
  const noLiveMarkup = (s) => {
    expect(s).not.toMatch(/<a\s/);
    expect(s).not.toMatch(/<img/);
    expect(s).toContain('&lt;a href=&quot;https://evil.example&quot;&gt;');
  };

  test('a plain-text template: rendered as text, then escaped as a whole with line breaks', async () => {
    const out = await renderChildDescription('Follow-up for {{ ticket.subject }}\n{{ ticket.descriptionText }}', ctx());
    expect(out.startsWith('<p>Follow-up for Dock &quot;B&quot; &amp; screen<br>Line one<br>')).toBe(true);
    noLiveMarkup(out);
  });

  test('an HTML template: everything printed is escaped', async () => {
    const out = await renderChildDescription('<p>{{ ticket.descriptionText }}</p>', ctx());
    expect(out).toBe('<p>Line one\n&lt;a href=&quot;https://evil.example&quot;&gt;click&lt;/a&gt; &lt;img src=x onerror=alert(1)&gt;</p>');
  });

  test('createTicket gets HTML (never sniffed as text), footer included, for both shapes', async () => {
    for (const template of ['{{ ticket.descriptionText }}', '<div>{{ ticket.descriptionText }}</div>']) {
      createTicketMock.mockClear();
      const renderedDescription = await renderChildDescription(template, ctx());
      await executeCreateChildTicketNode({ data: {} }, { ticket: { id: 7 } }, { renderedSubject: 'Child', renderedDescription });
      const { description } = createTicketMock.mock.calls[0][1];
      expect(looksLikeRealHtml(description)).toBe(true);
      expect(description.endsWith('<p>— Created by a workflow from ticket TP-1042.</p>')).toBe(true);
      noLiveMarkup(description);
    }
  });
});

describe('I-2: raw never applies when a filter argument is outsider text', () => {
  test('append / prepend arguments: escaped, and the save check reports them', async () => {
    expect(await html('{{ "" | append: ticket.subject | raw }}')).toBe('Dock &quot;B&quot; &amp; screen');
    expect(await html('{{ workspace.name | append: ticket.descriptionText | raw }}')).not.toMatch(/<a\s|<img/);
    expect(await html('{{ workspace.name | prepend: requester.name | raw }}')).toBe('Dana O&#39;NeilIT');
    expect(rawOutsiderUses('{{ "" | append: ticket.subject | raw }} {{ workspace.name | replace: "x", requester.email | raw }}'))
      .toEqual(['ticket.subject', 'requester.email']);
    expect(await html('{{ workspace.name | append: "<b>!</b>" | raw }}')).toBe('IT<b>!</b>');
  });

  test('an allow-listed HTML variable with an outsider argument is escaped too', async () => {
    expect(await html('{{ event.extra.changesTableHtml | append: ticket.subject }}')).toContain('&lt;table&gt;');
  });

  test('the save check refuses it', () => {
    const def = buildDefaultWorkflowDefinition('ticket.created');
    def.nodes.find((n) => n.type === 'send_email').data.html = '<p>{{ "" | append: ticket.subject | raw }}</p>';
    expect(validateWorkflowDefinition(def, { triggerType: 'ticket.created' }).errors)
      .toEqual(["{{ ticket.subject | raw }} can't be used: this text can come from outside BGC, so it is always shown as text."]);
  });
});

describe('I-3: capture is escaped once', () => {
  test('an apostrophe name inside a capture renders once-escaped; literal <b> stays bold', async () => {
    expect(await html('{% capture c %}Hi {{ requester.name }}{% endcapture %}{{ c }}')).toBe('Hi Dana O&#39;Neil');
    expect(await html('{% capture c %}<b>Hi</b> {{ ticket.subject }}{% endcapture %}<p>{{ c }}</p>'))
      .toBe('<p><b>Hi</b> Dock &quot;B&quot; &amp; screen</p>');
    expect(await html('{% capture c %}{{ ticket.descriptionText }}{% endcapture %}{{ c | raw }}')).not.toMatch(/<a\s|<img/);
  });
});

describe('M-1: escape, escape_once, newline_to_br and text_to_html', () => {
  test('escape / escape_once are not escaped again', async () => {
    // Liquid's own escape writes &#34; for a quote; once, not twice.
    expect(await html('{{ ticket.subject | escape }}')).toBe('Dock &#34;B&#34; &amp; screen');
    expect(await html('{{ "a &amp; b" | escape_once }}')).toBe('a &amp; b');
  });

  test('text_to_html: escaped once, line breaks as <br>; safe on outsider text', async () => {
    const out = await html('<p>{{ ticket.descriptionText | text_to_html }}</p>');
    expect(out).toBe('<p>Line one<br>&lt;a href=&quot;https://evil.example&quot;&gt;click&lt;/a&gt; &lt;img src=x onerror=alert(1)&gt;</p>');
  });

  test('escape | newline_to_br keeps its <br />; newline_to_br alone stays escaped', async () => {
    expect(await html('{{ ticket.descriptionText | escape | newline_to_br }}')).toMatch(/^Line one<br \/>\n&lt;a href/);
    expect(await html('{{ ticket.descriptionText | newline_to_br }}')).toContain('&lt;br /&gt;');
  });

  test('{% echo %} follows the same rules', async () => {
    expect(await html('{% echo ticket.descriptionText | text_to_html %}')).toMatch(/^Line one<br>&lt;a href/);
    expect(await html('{% echo ticket.subject %}')).toBe('Dock &quot;B&quot; &amp; screen');
  });
});

describe('M-2: the raw check is for saving, never for running', () => {
  test('templateChecks: false accepts the definition (the run only escapes)', async () => {
    const def = buildDefaultWorkflowDefinition('ticket.created');
    def.nodes.find((n) => n.type === 'send_email').data.html = '<p>{{ ticket.subject | raw }}</p>';
    expect(validateWorkflowDefinition(def, { triggerType: 'ticket.created' }).success).toBe(false);
    expect(() => assertValidWorkflowDefinition(def, { triggerType: 'ticket.created', templateChecks: false })).not.toThrow();
    expect(await html('<p>{{ ticket.subject | raw }}</p>')).toBe('<p>Dock &quot;B&quot; &amp; screen</p>');
  });
});

describe('M-3: | machine keeps the ISO form, also on outsider timestamps', () => {
  test('plain, HTML and machine renders', async () => {
    expect(isOutsiderVariable('requester.profileSyncedAt')).toBe(true);
    expect(await html('{{ requester.profileSyncedAt | machine }}')).toBe('2026-11-02T08:00:00.000Z');
    expect(await render('{{ ticket.createdAt | machine }}', ctx())).toBe('2026-10-28T19:34:00.000Z');
    expect(await render('{{ ticket.createdAt }}', ctx())).not.toBe('2026-10-28T19:34:00.000Z');
    expect(prepareHtmlTemplate('{{ ticket.createdAt | machine }}')).toBe('{{ ticket.createdAt | machine }}');
  });
});

describe('M-4: workflow note text is stored decoded', () => {
  test('add-note text body: bodyText holds characters, not codes', async () => {
    const renderedBody = await html('<p>{{ ticket.subject }} &amp; more</p>');
    await executeAddNoteNode({ data: { mode: 'text' } }, { ticket: { id: 7 } }, { renderedBody });
    const { data } = prismaMock.ticketThreadEntry.create.mock.calls[0][0];
    expect(data.bodyText).toBe('Dock "B" & screen & more');
    expect(data.bodyHtml).toContain('&amp;');
  });
});

describe('M-5: JSON webhook bodies stay valid JSON', () => {
  test('a description with quotes, backslashes and newlines is JSON-escaped', async () => {
    const context = { ...ctx(), ticket: { ...ctx().ticket, descriptionText: 'He said "hi"\\path\nnext' } };
    const body = await render('{"subject": "{{ ticket.subject }}", "text": "{{ ticket.descriptionText }}", "tags": {{ ticket.tags | json }}, "n": {{ ticket.id }}}', context, { json: true });
    expect(JSON.parse(body)).toEqual({ subject: 'Dock "B" & screen', text: 'He said "hi"\\path\nnext', tags: ['a"b', 'c'], n: 7 });
  });

  // Round 3 (N-1, N-2).
  test('| machine and | raw on a timestamp keep ISO in a JSON body; plain stays the readable time', async () => {
    const body = await render('{"m":"{{ ticket.createdAt | machine }}","r":"{{ ticket.createdAt | raw }}","h":"{{ ticket.createdAt }}"}', ctx(), { json: true });
    const parsed = JSON.parse(body);
    expect(parsed.m).toBe('2026-10-28T19:34:00.000Z');
    expect(parsed.r).toBe('2026-10-28T19:34:00.000Z');
    expect(parsed.h).toBe(await render('{{ ticket.createdAt }}', ctx()));
  });

  test('{{ x | json | raw }} is not encoded twice', async () => {
    const body = await render('{"tags": {{ ticket.tags | json | raw }}, "s": {{ ticket.subject | json }}}', ctx(), { json: true });
    expect(JSON.parse(body)).toEqual({ tags: ['a"b', 'c'], s: 'Dock "B" & screen' });
  });

  test('the body is JSON unless the headers say otherwise', () => {
    expect(webhookBodyIsJson({ data: {} })).toBe(true);
    expect(webhookBodyIsJson({ data: { headers: { 'Content-Type': 'application/json; charset=utf-8' } } })).toBe(true);
    expect(webhookBodyIsJson({ data: { headers: { 'content-type': 'text/plain' } } })).toBe(false);
  });
});

describe('M-6: deny-list additions', () => {
  test('onBehalfOf, nextStep and the LLM e-mail extras are outsider text', () => {
    for (const path of ['event.extra.onBehalfOf', 'event.extra.onBehalfOf.name', 'event.extra.nextStep.reason', 'state.llm.email.extra.note']) {
      expect(isOutsiderVariable(path)).toBe(true);
    }
  });
});
