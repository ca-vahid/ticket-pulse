import { jest, describe, expect, test } from '@jest/globals';

/**
 * QA 12-16 #1: the BambooHR "View Employee Record" link reaches the new-hire
 * child tickets (it was dropped with the notice's HTML).
 * QA 12-16 #2: the AD name — the notice's own field when HR adds it, else the
 * name the BGC rule gives, marked as a suggestion.
 * Invented people and links only.
 */

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: {} }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const { childDescription, employeeRecordUrl, expectedAdName } = await import('../src/services/hrLifecycleService.js');

const RECORD = 'https://email.app.bamboohr.com/ls/click?upn=abc123-DEF_456&id=2374';
const safeLink = (url) => `https://can01.safelinks.protection.outlook.com/?url=${encodeURIComponent(url)}&amp;data=05%7C02%7Cx&amp;sdata=zz&amp;reserved=0`;
const noticeHtml = (href = safeLink(RECORD), extra = '') => '<table><tr><td><p>New Team Member</p>'
  + `<p><a href="${href}" target="_blank">View Employee Record</a></p>`
  + '<p>Start Date: Mon January 11</p><p>Employee #: 2374</p><p>Position: Analyst</p>'
  + `<p>Location: Calgary</p><p>Reports To: Kim Lee</p>${extra}`
  + `<p><a href="${href}">View Employee Record</a></p></td></tr></table>`;
const notice = (html, overrides = {}) => ({
  id: 7001, origin: 'freshservice', freshserviceTicketId: 99001, description: html, descriptionText: null, ...overrides,
});
const describeChild = (n, person = 'Dana Quill') => childDescription({
  key: 'user_creation', title: 'User Creation', familyKind: 'onboarding', c: { person }, effectiveDate: '2027-01-11', notice: n,
});

describe('employeeRecordUrl', () => {
  test('unwraps Safe Links and keeps the BambooHR link', () => {
    expect(employeeRecordUrl(noticeHtml())).toBe(RECORD);
  });

  test('a bare BambooHR link (no Safe Links) is kept', () => {
    expect(employeeRecordUrl(noticeHtml('https://example.bamboohr.com/employees/employee.php?id=2374'))).toBe('https://example.bamboohr.com/employees/employee.php?id=2374');
  });

  test.each([
    ['another site', safeLink('https://bamboohr.example.com/record')],
    ['a look-alike host', safeLink('https://evilbamboohr.com/record')],
    ['bamboohr.com as a sub-domain (.example)', safeLink('https://bamboohr.com.evil.example/record')],
    ['bamboohr.com as a sub-domain (.io)', safeLink('https://bamboohr.com.evil.io/record')],
    ['bamboohr.com.evil.example, unwrapped', 'https://bamboohr.com.evil.example/record'],
    ['plain http', safeLink('http://email.app.bamboohr.com/ls/click?upn=x')],
    ['a javascript link', 'javascript:alert(1)'],
    ['credentials in the link', 'https://user:pw@example.bamboohr.com/x'],
    ['an unreadable wrapper', 'https://can01.safelinks.protection.outlook.com/?url=%%%'],
  ])('refused: %s', (_what, href) => {
    expect(employeeRecordUrl(noticeHtml(href))).toBeNull();
  });

  test('only a link whose text says "employee record"; none at all is null', () => {
    const other = '<p><a href="https://example.bamboohr.com/benefits">Benefits</a></p>';
    expect(employeeRecordUrl(other)).toBeNull();
    expect(employeeRecordUrl('')).toBeNull();
    expect(employeeRecordUrl(null)).toBeNull();
  });

  test('a refused first link falls through to the next "employee record" link', () => {
    const html = `<a href="https://example.com/x">View Employee Record</a> <a href='${RECORD}'>Employee record</a>`;
    expect(employeeRecordUrl(html)).toBe(RECORD);
  });
});

describe('the User Creation child carries the record link', () => {
  test('a fact row "Employee record: Open in BambooHR", escaped, and the notice copy keeps the link', () => {
    const html = describeChild(notice(noticeHtml()));
    const escaped = RECORD.replace(/&/g, '&amp;');
    expect(html).toContain(`<strong>Employee record:</strong> <a href="${escaped}" target="_blank" rel="noopener noreferrer">Open in BambooHR</a>`);
    expect(html).toContain(`<a href="${escaped}" target="_blank" rel="noopener noreferrer">View Employee Record</a>`);
    expect(html).not.toContain('safelinks');
    expect(html).toContain('<strong>Position:</strong> Analyst');
  });

  test('no usable link: no row, the notice text as before', () => {
    const html = describeChild(notice(noticeHtml('https://example.com/not-bamboo')));
    expect(html).not.toContain('Employee record:');
    expect(html).not.toContain('<a ');
    expect(html).toContain('View Employee Record');
  });

  test('departures are unchanged (no record row)', () => {
    const html = childDescription({ key: 'laptop', title: 'Laptop', familyKind: 'offboarding', c: { person: 'Dana Quill', office: 'Calgary' }, notice: notice(noticeHtml()) });
    expect(html).not.toContain('Employee record:');
  });

  test('the notice text is decoded once through the shared converter (no &quot; codes)', () => {
    const html = describeChild(notice('<p>Position: Analyst &quot;Data&quot; &amp; Reports</p><p>Location: Calgary</p>'));
    expect(html).toContain('<strong>Position:</strong> Analyst &quot;Data&quot; &amp; Reports');
    expect(html).not.toContain('&amp;quot;');
    expect(html).not.toContain('&amp;amp;');
  });
});

describe('the AD name', () => {
  test.each([
    ['Dana Quill', 'DQuill'],
    ['Mira Santos Oliveira', 'MSantosOliveira'],
    ['Zoë Brontë-Ávila', 'ZBronteAvila'],
    ["Liam O'Rourke", 'LORourke'],
    ['ÉLODIE   VAN DER BERG', 'EVanDerBerg'],
    ['Sam McAllister', 'SMcAllister'],
    // Review round 1: letters that do not lose an accent, brackets, initials, suffixes.
    ['Łukasz Nowak', 'LNowak'],
    ['Dana J. Quill', 'DQuill'],
    ['Søren Østergaard', 'SOstergaard'],
    ['Ægir Sæmundsson', 'ASaemundsson'],
    ['Jürgen Weiß', 'JWeiss'],
    ['Đorđe Đukić', 'DDukic'],
    ['Þóra Þórsdóttir', 'TThorsdottir'],
    ['Robert (Bob) Hale', 'RHale'],
    ['Alex Moreau Jr.', 'AMoreau'],
    ['Chris Vale Sr', 'CVale'],
    ['Henry Vale II', 'HVale'],
    ['Henry Vale III', 'HVale'],
    ['Henry Vale IV', 'HVale'],
    ['Pat A. B. Rowe', 'PRowe'],
    ['J. Rowe', 'JRowe'],
    ['Cher', null],
    ['', null],
  ])('expected AD name of "%s" is %s', (name, expected) => {
    expect(expectedAdName(name)).toBe(expected);
  });

  test('without an AD field: the expected name, labelled as the BGC rule to confirm', () => {
    const html = describeChild(notice(noticeHtml()), 'Mira Santos Oliveira');
    expect(html).toContain('<strong>Expected AD name:</strong> MSantosOliveira <em');
    expect(html).toContain('BGC naming rule, confirm in BambooHR before creating the account</em>');
    expect(html).not.toContain('<strong>AD name:</strong>');
    // It follows the name.
    expect(html.indexOf('Expected AD name')).toBeGreaterThan(html.indexOf('<strong>Name:</strong> Mira Santos Oliveira'));
  });

  test('a notice with an explicit AD Name: that value, no suggestion', () => {
    const html = describeChild(notice(noticeHtml(safeLink(RECORD), '<p>AD Name: MSantos</p>')), 'Mira Santos Oliveira');
    expect(html).toContain('<strong>AD name:</strong> MSantos');
    expect(html).not.toContain('Expected AD name');
    expect(html).toContain('<strong>Reports to:</strong> Kim Lee');
  });

  test('an AD field left as "N/A" falls back to the suggestion', () => {
    const html = describeChild(notice(noticeHtml(safeLink(RECORD), '<p>AD Username: N/A</p>')), 'Dana Quill');
    expect(html).toContain('<strong>Expected AD name:</strong> DQuill');
  });

  test('a one-word name gets no suggestion', () => {
    expect(describeChild(notice(noticeHtml()), 'Cher')).not.toContain('AD name');
  });
});
