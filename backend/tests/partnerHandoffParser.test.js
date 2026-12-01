/**
 * QA 11-30 #4 — the partner team's structured hand-off parser. Pure: who may
 * send it is the intake's check (see dsHandOverReplies.test.js, part 3).
 * Invented names, references and example.com addresses only.
 */
import { parsePartnerHandoff, handoffSubjectFallback, MAX_PARSE_CHARS } from '../src/utils/partnerHandoffParser.js';

const SUBJECT = '[Handoff] Issue/Incident request from Alex Example - Laptop problems: VPN keeps dropping [#XS-004321]';

describe('parsePartnerHandoff', () => {
  test('HTML table rows, any label case, styles ignored; the Original message block becomes the description', () => {
    const html = '<p>Key details:</p><table>'
      + '<tr><th style="text-align:left">REQUESTER:</th><td><span style="color:#333">Alex Example</span> &lt;<a href="mailto:alex@example.com">alex@example.com</a>&gt;</td></tr>'
      + '<tr><td>category DETECTED</td><td>Issue/Incident</td></tr>'
      + '<tr><td>Reference</td><td>#XS-004321</td></tr>'
      + '<tr><td>Original Subject</td><td>Laptop problems: VPN keeps dropping</td></tr>'
      + '</table><div><div><strong>Original message</strong></div><p>Hi team,<br>It drops every few minutes.</p></div><p>Partner footer</p>';
    const out = parsePartnerHandoff({ html, subject: SUBJECT });
    expect(out).toMatchObject({
      requester: { email: 'alex@example.com', name: 'Alex Example' },
      category: 'Issue/Incident', reference: '#XS-004321', originalSubject: 'Laptop problems: VPN keeps dropping',
      subject: 'Laptop problems: VPN keeps dropping', hasOriginalBlock: true, source: 'html',
    });
    expect(out.originalHtml).toContain('It drops every few minutes.');
    expect(out.originalHtml).not.toContain('Partner footer');
    expect(out.originalText).toBe('Hi team,\nIt drops every few minutes.');
  });

  test('a raw <address> in the HTML (not escaped) is still read as the address', () => {
    const html = '<table><tr><td>Requester</td><td>Alex Example <alex@example.com></td></tr>'
      + '<tr><td>Original subject</td><td>Printer offline</td></tr></table>';
    expect(parsePartnerHandoff({ html }).requester).toEqual({ email: 'alex@example.com', name: 'Alex Example' });
  });

  test('text form: "Label: value", "Label | value", and label and value on separate lines', () => {
    const colon = 'Requester: Alex Example <alex@example.com>\nOriginal subject: Printer offline';
    expect(parsePartnerHandoff({ text: colon })).toMatchObject({ requester: { email: 'alex@example.com' }, subject: 'Printer offline', source: 'text' });
    const pipe = 'Requester | alex@example.com\nReference | #XS-1\n\nOriginal message\nIt is offline.';
    expect(parsePartnerHandoff({ text: pipe, subject: SUBJECT })).toMatchObject({ requester: { email: 'alex@example.com', name: null }, reference: '#XS-1', originalText: 'It is offline.', originalSubject: null, tagged: true });
    const stacked = 'Requester\n\nAlex Example <alex@example.com>\nOriginal subject\nPrinter offline\n';
    expect(parsePartnerHandoff({ text: stacked })).toMatchObject({ requester: { email: 'alex@example.com' }, originalSubject: 'Printer offline' });
  });

  test('a covering sentence that starts with a label word is not the row', () => {
    const text = 'Requester details are below.\nRequester\tAlex Example <alex@example.com>\nOriginal subject\tPrinter offline';
    expect(parsePartnerHandoff({ text }).requester.email).toBe('alex@example.com');
  });

  test('rows inside the original message are never read', () => {
    const text = 'Original subject: Printer offline\n\nOriginal message\nRequester: Someone Else <someone@example.com>';
    expect(parsePartnerHandoff({ text })).toBeNull();
  });

  test('null without a Requester address, or with a Requester and neither an Original subject nor a block', () => {
    expect(parsePartnerHandoff({ text: 'Requester: Alex Example\nOriginal subject: Printer offline' })).toBeNull();
    expect(parsePartnerHandoff({ text: 'Requester: Alex Example <alex@example.com>\nReference: #XS-1' })).toBeNull();
    expect(parsePartnerHandoff({ html: '<p>Hello</p>' })).toBeNull();
    expect(parsePartnerHandoff({})).toBeNull();
  });

  test('the "[Handoff]" subject tag OR both the Requester and Original subject rows (review, 30 Nov)', () => {
    const blockOnly = 'Requester: Alex Example <alex@example.com>\n\nOriginal message\nIt drops.';
    // Requester + Original message block, but no tag and no Original subject row: not this format.
    expect(parsePartnerHandoff({ text: blockOnly, subject: 'Laptop problems' })).toBeNull();
    expect(parsePartnerHandoff({ text: blockOnly, subject: SUBJECT })).toMatchObject({ tagged: true, hasOriginalBlock: true });
    // Both rows, no tag: recognised.
    expect(parsePartnerHandoff({ text: 'Requester: Alex Example <alex@example.com>\nOriginal subject: Printer offline', subject: 'Printer offline' }))
      .toMatchObject({ tagged: false, originalSubject: 'Printer offline' });
  });

  test('the partner\'s own words above the rows are returned for the acknowledgement check', () => {
    const text = 'Hi IT Help Desk,\n\nA support request has come in. Key details:\n\nRequester\tAlex Example <alex@example.com>\nOriginal subject\tPrinter offline';
    expect(parsePartnerHandoff({ text }).introText).toBe('Hi IT Help Desk,\n\nA support request has come in. Key details:');
  });

  test('bodies are cut at 200 KB before any scan: rows past the cut are not read', () => {
    expect(MAX_PARSE_CHARS).toBe(200 * 1024);
    const padding = 'x'.repeat(MAX_PARSE_CHARS);
    expect(parsePartnerHandoff({ text: `${padding}\nRequester: Alex Example <alex@example.com>\nOriginal subject: Printer offline` })).toBeNull();
    const started = Date.now();
    parsePartnerHandoff({ html: `<table>${'<tr><td>Requester'.repeat(200000)}`, text: ' '.repeat(5_000_000) });
    expect(Date.now() - started).toBeLessThan(5000);
  });

  test('no Original subject row: the subject comes from the mail subject, wrapper stripped', () => {
    const text = 'Requester: Alex Example <alex@example.com>\n\nOriginal message\nIt drops.';
    expect(parsePartnerHandoff({ text, subject: SUBJECT }).subject).toBe('Laptop problems: VPN keeps dropping');
  });
});

describe('handoffSubjectFallback', () => {
  test('strips "[Handoff] … request from <name> - " and the trailing [#REF]', () => {
    expect(handoffSubjectFallback(SUBJECT)).toBe('Laptop problems: VPN keeps dropping');
    expect(handoffSubjectFallback('[Hand-off] Service request from Mary-Jo Example – New monitor [XS-77]')).toBe('New monitor');
  });
  test('any other subject is left as it is', () => {
    expect(handoffSubjectFallback('Laptop problems [#XS-1]')).toBe('Laptop problems [#XS-1]');
    expect(handoffSubjectFallback('')).toBe('');
  });
});
