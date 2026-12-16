import { jest } from '@jest/globals';

/**
 * Review of #813 (Dec 2026): plain-text values are stored decoded, so workflow
 * HTML bodies escape what they print. Engine-built HTML variables still print as
 * HTML, `| raw` opts out except on text from outside BGC, and the save check
 * refuses `| raw` on that text. Invented data only.
 */
jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: {} }));

const { renderWorkflowTemplate: render } = await import('../src/services/notificationWorkflowEngine.js');
const { buildDefaultWorkflowDefinition, validateWorkflowDefinition } = await import('../src/services/notificationWorkflowDefinition.js');
const {
  prepareHtmlTemplate, rawOutsiderErrors, isOutsiderVariable, HTML_VARIABLES,
} = await import('../src/utils/workflowTemplateEscaping.js');

const XSS = '<img src=x onerror=alert(1)>';
const ctx = () => ({
  workspace: { id: 1, name: '<b>IT team</b>', timezone: 'America/Vancouver' },
  ticket: {
    subject: 'Dock & "screen" <broken>',
    descriptionText: XSS,
    createdAt: '2026-10-28T19:34:00.000Z',
    customFields: { power_app_form_link: 'https://forms.example/start?a=1&b=2', bad_link: 'https://x.example/" onmouseover="alert(1)' },
  },
  requester: { name: 'Robin <Vale>' },
  event: { extra: { changesTableHtml: '<table><tr><td><strong>Priority</strong></td><td>Low</td><td>High</td></tr></table>' } },
});
const html = (template) => render(template, ctx(), { html: true });
const text = (template) => render(template, ctx());

describe('HTML body renders escape printed values', () => {
  test('ticket.descriptionText with markup is escaped in the HTML body, unchanged in subject / plain text', async () => {
    expect(await html('<p>{{ ticket.descriptionText }}</p>')).toBe('<p>&lt;img src=x onerror=alert(1)&gt;</p>');
    expect(await text('{{ ticket.descriptionText }}')).toBe(XSS);
    expect(await text('Re: {{ ticket.subject }}')).toBe('Re: Dock & "screen" <broken>');
    expect(await html('<h1>{{ ticket.subject }}</h1><p>Hi {{ requester.name }}</p>'))
      .toBe('<h1>Dock &amp; &quot;screen&quot; &lt;broken&gt;</h1><p>Hi Robin &lt;Vale&gt;</p>');
  });

  test('an allow-listed HTML variable still renders as HTML', async () => {
    expect(await html('<div>{{ event.extra.changesTableHtml }}</div>')).toBe(`<div>${ctx().event.extra.changesTableHtml}</div>`);
    expect(HTML_VARIABLES).toEqual(['event.extra.changesTableHtml', 'state.llm.email.html']);
  });

  test('| raw opts out on a value that is not outsider text', async () => {
    expect(await html('{{ workspace.name | raw }}')).toBe('<b>IT team</b>');
    expect(await html('{{ workspace.name }}')).toBe('&lt;b&gt;IT team&lt;/b&gt;');
    expect(await html('{{ "<em>ours</em>" | raw }}')).toBe('<em>ours</em>');
  });

  test('| raw is ignored on outsider text and on the template\'s own variables', async () => {
    expect(await html('{{ ticket.descriptionText | raw }}')).toBe('&lt;img src=x onerror=alert(1)&gt;');
    expect(await html('{{ ticket.subject | upcase | raw }}')).toBe('DOCK &amp; &quot;SCREEN&quot; &lt;BROKEN&gt;');
    expect(await html('{% assign d = ticket.descriptionText %}{{ d | raw }}')).toBe('&lt;img src=x onerror=alert(1)&gt;');
    expect(await html('{% capture c %}{{ ticket.descriptionText }}{% endcapture %}{{ c | raw }}')).not.toContain('<img');
  });

  test('{% echo %} escapes too', async () => {
    expect(await html('{% echo ticket.descriptionText %}')).toBe('&lt;img src=x onerror=alert(1)&gt;');
    expect(await html('{% liquid\necho ticket.descriptionText\n%}')).toBe('&lt;img src=x onerror=alert(1)&gt;');
  });

  test('href attributes: & becomes &amp; (correct in an attribute) and a quote cannot break out', async () => {
    expect(await html('<a href="{{ ticket.customFields.power_app_form_link }}">Form</a>'))
      .toBe('<a href="https://forms.example/start?a=1&amp;b=2">Form</a>');
    expect(await html('<a href="{{ ticket.customFields.bad_link }}">x</a>'))
      .toBe('<a href="https://x.example/&quot; onmouseover=&quot;alert(1)">x</a>');
  });

  test('timestamps still print on the workspace clock; | raw keeps ISO', async () => {
    expect(await html('{{ ticket.createdAt }}')).toBe(await text('{{ ticket.createdAt }}'));
    expect(await html('{{ ticket.createdAt | raw }}')).toBe('2026-10-28T19:34:00.000Z');
  });

  test('{% raw %} blocks are left as written', () => {
    expect(prepareHtmlTemplate('{% raw %}{{ ticket.subject | raw }}{% endraw %}')).toBe('{% raw %}{{ ticket.subject | raw }}{% endraw %}');
    expect(prepareHtmlTemplate('{{- ticket.subject | raw -}}')).toBe('{{- ticket.subject -}}');
    expect(prepareHtmlTemplate('{{ event.extra.changesTableHtml }}')).toBe('{{ event.extra.changesTableHtml | raw }}');
  });
});

describe('saving a template with | raw on outsider text is refused', () => {
  const MESSAGE = '{{ ticket.subject | raw }} can\'t be used: this text can come from outside BGC, so it is always shown as text.';

  test('the deny-list covers subjects, descriptions, requester, custom fields and mail fields', () => {
    for (const path of ['ticket.subject', 'ticket.mailSubject', 'ticket.descriptionText', 'requester.name', 'requester.email',
      'ticket.customFields.bst_number', 'conversation.greetingNames', 'event.extra.snippet', 'event.extra.fromEmail', 'ticket.ccEmails']) {
      expect(isOutsiderVariable(path)).toBe(true);
    }
    for (const path of ['ticket.displayRef', 'workspace.name', 'event.extra.changesTableHtml', 'ticket.publicStatusUrl']) {
      expect(isOutsiderVariable(path)).toBe(false);
    }
  });

  test('validateWorkflowDefinition refuses it with the plain message; without raw it saves', () => {
    const def = buildDefaultWorkflowDefinition('ticket.created');
    const email = def.nodes.find((n) => n.type === 'send_email');
    expect(email).toBeTruthy();
    expect(validateWorkflowDefinition(def, { triggerType: 'ticket.created' }).errors).toEqual([]);

    email.data.html = '<p>{{ ticket.subject | raw }}</p><p>{{ ticket[\'subject\'] | raw }}</p>';
    const result = validateWorkflowDefinition(def, { triggerType: 'ticket.created' });
    expect(result.success).toBe(false);
    expect(result.errors).toEqual([MESSAGE]);

    email.data.html = '<p>{{ workspace.name | raw }}</p>{% raw %}{{ ticket.subject | raw }}{% endraw %}';
    expect(validateWorkflowDefinition(def, { triggerType: 'ticket.created' }).errors).toEqual([]);
  });

  test('rawOutsiderErrors reads every node field', () => {
    expect(rawOutsiderErrors({ nodes: [{ data: { bodyTemplate: '{{ requester.name | raw }}' } }, { data: { subject: '{{ ticket.descriptionText|raw }}' } }] }))
      .toEqual([
        '{{ requester.name | raw }} can\'t be used: this text can come from outside BGC, so it is always shown as text.',
        '{{ ticket.descriptionText | raw }} can\'t be used: this text can come from outside BGC, so it is always shown as text.',
      ]);
  });
});
