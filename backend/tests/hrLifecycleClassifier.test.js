import { classifyHrNotice, newHireFields, normalizePersonName, stripSecrets, DETECTION_RULES, NOTICE_EFFECT } from '../src/utils/hrNoticeClassifier.js';

/**
 * Onboarding / Offboarding classifier (plans/HR_LIFECYCLE_PLAN.md). Every case
 * is a redacted, realistic notice from plans/HR_LIFECYCLE_RESEARCH.md §1–2
 * (names and ids changed).
 */
const HR = 'humanresources@bgcengineering.ca';
const BAMBOO = 'notifications@app.bamboohr.com';
const created = '2026-09-25T17:00:00Z'; // Thu 25 Sep, 10:00 Pacific
const PROFILE = 'To view more information please click Bamboo Profile : https://bgcengineering.bamboohr.com/employees/employee.php?id=1234&page=2096';
const FOOTER = 'This e-mail may contain confidential information. Please see our privacy policy.';
const classify = (subject, text, requesterEmail = HR) => classifyHrNotice({ subject, text, requesterEmail, createdAt: created });

describe('classifyHrNotice — departures', () => {
  test('new departure notice: name, office, last day and the BambooHR id', () => {
    const c = classify('Departure Notification: Jamie Gill from the Calgary office will be departing', `Hello, Name: Jamie Gill Office: Calgary Departure Date: 2026-10-02 ${PROFILE} ${FOOTER}`);
    expect(c).toMatchObject({ type: 'departure', person: 'Jamie Gill', office: 'Calgary', date: '2026-10-02', employeeId: '1234', effectiveImmediately: false, noticeDate: '2026-09-25' });
  });

  test('office strings with a team suffix and the "Copy of" re-send', () => {
    const c = classify('Copy of Departure Notification: Alex Dula from the Vancouver - Software office will be departing', 'Name: Alex Dula Office: Vancouver - Software Departure Date: 2026-10-09');
    expect(c).toMatchObject({ type: 'departure', person: 'Alex Dula', office: 'Vancouver - Software', date: '2026-10-09' });
  });

  test('"effective immediately" is flagged', () => {
    const c = classify('Departure Notification: Pat Lee from the Halifax office will be departing', 'Name: Pat Lee Office: HFX Departure Date: 2026-09-30 This departure is effective immediately.');
    expect(c.effectiveImmediately).toBe(true);
  });

  test('departure date changed (new and old wording) → the new date', () => {
    expect(classify('Departure Notification: Sav Logan departure date has changed', 'Hello, The departure date has changed from 2026-05-14 to 2026-05-15 for Sav Logan in the Calgary office.'))
      .toMatchObject({ type: 'departure_date_change', person: 'Sav Logan', date: '2026-05-15', fromDate: '2026-05-14', office: 'Calgary' });
    expect(classify('Departure Notification: Andy Doe departure date has changed', 'The departure date has changed to 2025-05-02 for Andy Doe in the Brisbane office.'))
      .toMatchObject({ type: 'departure_date_change', date: '2025-05-02', fromDate: null });
  });

  test('contract end changed → moves the departure out', () => {
    expect(classify('Departure Notification: Lia Kas Contract End Date has changed to 2027-02-26', 'The contract end date has changed from 2026-10-02 to 2027-02-26 for Lia Kas.'))
      .toMatchObject({ type: 'contract_end_change', person: 'Lia Kas', date: '2027-02-26', fromDate: '2026-10-02' });
  });

  test('cancellation', () => {
    expect(classify('Departure Notification: Julie Tay will no longer be departing', 'Julie Tay will no longer be departing. Please make any necessary changes as required.'))
      .toMatchObject({ type: 'departure_cancelled', person: 'Julie Tay', date: null });
  });
});

describe('classifyHrNotice — new hires', () => {
  test('BambooHR "New Hire" with a year-less start date, employee #, title, office and manager', () => {
    const c = classify('New Hire: Teddi Hern', 'New Hire: Teddi Hern New Team Member Start Date: Mon October 05 Employee #: 2374 Position: Geoscientist-in-Training Employee Status: PTR - Part-time Regular Department: Engineering/Geoscience Division: Intermediate I Location: Calgary Reports To: Maria Cruz View Employee Record', BAMBOO);
    expect(c).toMatchObject({ type: 'new_hire', person: 'Teddi Hern', date: '2026-10-05', employeeId: '2374', title: 'Geoscientist-in-Training', office: 'Calgary', manager: 'Maria Cruz' });
  });

  test('old BambooHR format with the year, and the dated subject variant', () => {
    expect(classify('New Hire Oct 6: Rae Moss', 'Start Date: Monday, October 06, 2026 Employee #: 2400 Position: Engineer Employee Status: FTR Location: Toronto Reports To: Kim Lee', BAMBOO))
      .toMatchObject({ type: 'new_hire', person: 'Rae Moss', date: '2026-10-06', employeeId: '2400' });
  });

  test('start date changed — both from/to orders', () => {
    expect(classify('New Hire Notification: Dev Babb start date has changed', 'The start date has changed from 2026-07-20 to 2027-03-01 for Dev Babb in the Toronto office.'))
      .toMatchObject({ type: 'start_date_change', date: '2027-03-01', fromDate: '2026-07-20' });
    expect(classify('New Hire Notification: Dev Babb start date has changed', 'The start date has changed to 2026-09-01 from 2026-08-15 for Dev Babb in the Toronto office.'))
      .toMatchObject({ type: 'start_date_change', date: '2026-09-01', fromDate: '2026-08-15' });
  });

  test('office location changed and cancellation', () => {
    expect(classify('New Hire Notification: Matt Mill office location has changed', 'The office location for Matt Mill has changed to Vancouver from Fredericton who is due to start on 2026-06-01.'))
      .toMatchObject({ type: 'new_hire_office_change', person: 'Matt Mill', office: 'Vancouver', fromOffice: 'Fredericton', date: '2026-06-01' });
    expect(classify('New Hire Notification: Bill Medd will no longer be starting', 'Bill Medd will no longer be starting on 2026-05-04.'))
      .toMatchObject({ type: 'new_hire_cancelled', person: 'Bill Medd' });
  });

  test('NH automation ticket: any sender, employee id from the body, never the password', () => {
    const c = classify('NH Laptop - Brisbane - AU - jdoe - 2026-10-12', 'Please set up a laptop for the new user: Start Date: 2026-10-12 Username: jdoe Full Name: Jane Doe ID: 2249 Email: jdoe@bgcengineering.ca Password: Tr0ub4dor&3 Location: Brisbane - AU Labour Class: Principal', 'jdoe@bgcengineering.ca');
    expect(c).toMatchObject({ type: 'nh_automation', nhKind: 'laptop', office: 'Brisbane', username: 'jdoe', date: '2026-10-12', employeeId: '2249', person: 'Jane Doe' });
    expect(JSON.stringify(c)).not.toContain('Tr0ub4dor');
    expect(classify('NH Workstation - Montreal - CA - rmoss - 2026-11-10', 'Monitors - 2 User Information: Start Date: 2026-11-10 Username: rmoss Full Name: Rae Moss ID: 2400 Email: x', 'ticketpulse@bgcengineering.ca'))
      .toMatchObject({ type: 'nh_automation', nhKind: 'workstation', employeeId: '2400' });
  });
});

describe('classifyHrNotice — leave and transfer', () => {
  test('current leave table: leave start + return + employee number', () => {
    const c = classify('On Leave Notification: Vic Camp', 'Hello, New Leave Records Employee Number Location Leave Type Expected Leave Date Expected Return Date 583 Vancouver Maternity / Parental Leave 2026-10-21 2027-10-12 Removed Leave Records Employee Number Location 583 2026-10-05 2027-10-12');
    expect(c).toMatchObject({ type: 'leave', person: 'Vic Camp', date: '2026-10-21', leaveStart: '2026-10-21', returnDate: '2027-10-12', employeeId: '583' });
  });

  test('QA 11-09 #1: a change notice also gives the removed record (old start and return)', () => {
    const c = classifyHrNotice({
      subject: 'On Leave Notification: Rowan Example',
      text: 'New Leave Records Employee Number Location Leave Type Expected Leave Date Expected Return Date 4417 Vancouver Maternity / Parental Leave 2026-01-12 2026-11-30 Removed Leave Records Employee Number Location Leave Type Expected Leave Date Expected Return Date 4417 Vancouver Maternity / Parental Leave 2026-01-12 2026-11-16',
      requesterEmail: HR,
      createdAt: '2026-11-09T18:00:00Z',
    });
    expect(c).toMatchObject({
      type: 'leave', person: 'Rowan Example', leaveStart: '2026-01-12', returnDate: '2026-11-30', noticeDate: '2026-11-09',
      employeeId: '4417', leaveChange: true, removedLeaveStart: '2026-01-12', removedReturnDate: '2026-11-16',
    });
    // An empty "Removed Leave Records" section is not a change.
    const first = classify('On Leave Notification: Rowan Example', 'New Leave Records Employee Number Location Leave Type Expected Leave Date Expected Return Date 4417 Vancouver Parental Leave 2026-10-21 2027-10-12 Removed Leave Records');
    expect(first.leaveChange).toBeUndefined();
  });

  test('old leave formats and the date-changed subjects', () => {
    expect(classify('On Leave Notification: Jas Singh will be going On Leave', 'Leave Type: Maternity / Parental Leave Expected Leave Date: 2026-11-23 Expected Return Date: 2027-02-08'))
      .toMatchObject({ type: 'leave', person: 'Jas Singh', date: '2026-11-23', returnDate: '2027-02-08', leaveType: 'Maternity / Parental Leave' });
    expect(classify('On Leave Notification: Sara Ata expected return date has changed to 2026-08-31 in Vancouver', ''))
      .toMatchObject({ type: 'leave_change', changed: 'return', date: '2026-08-31', office: 'Vancouver' });
  });

  test('transfer: the table date and the old subject wording', () => {
    expect(classify('Transfer Notification: Sara Ata', 'New Transfer Records Employee Number Current Location Transfer Date Transfer From Office Transfer To Office Comments 1811 Vancouver 2026-10-05 Vancouver Surrey N/A Removed Transfer Records'))
      .toMatchObject({ type: 'transfer', person: 'Sara Ata', date: '2026-10-05', employeeId: '1811' });
    expect(classify('Transfer Notification: Aly Sand will be transferring from Calgary office to Edmonton office', 'Transfer Date: 2026-11-02'))
      .toMatchObject({ type: 'transfer', person: 'Aly Sand', fromOffice: 'Calgary', office: 'Edmonton', date: '2026-11-02' });
  });
});

describe('classifyHrNotice — what is NOT a notice', () => {
  test('our own children, replies, other senders and ordinary tickets are null', () => {
    expect(classify('Child Ticket - Laptop - Departure Notification: Jamie Gill from the Calgary office will be departing', 'x')).toBeNull();
    expect(classify('RE: New Hire: Teddi Hern', 'thanks', BAMBOO)).toBeNull();
    expect(classify('Departure Notification: Test Sam from the Calgary office will be departing', 'Name: Test', 'someone@bgcengineering.ca')).toBeNull();
    expect(classify('New Hire: Ann Bee', 'x', 'billing@bamboohr.com')).toBeNull();
    expect(classify('VPN broken', 'Departure Date: 2026-10-02')).toBeNull();
    expect(classify('Employment Status Change', 'x')).toBeNull();
  });

  test('every rule has a matching effect (no orphan types)', () => {
    for (const r of DETECTION_RULES) expect(NOTICE_EFFECT[r.type]).toBeTruthy();
  });
});

describe('stripSecrets — never copy an initial password', () => {
  test('flattened NH body: the password field goes, the rest stays', () => {
    const out = stripSecrets('Username: jdoe Full Name: Jane Doe ID: 2249 Email: jdoe@x.ca Password: Hunter2!x Location: Brisbane - AU');
    expect(out).not.toMatch(/hunter2/i);
    expect(out).not.toMatch(/password/i);
    expect(out).toContain('Location: Brisbane - AU');
    expect(out).toContain('ID: 2249');
  });

  test('label on its own line, temporary passwords and passcodes', () => {
    const out = stripSecrets('Hello\nPassword:\nSecr3t-Value\nTemporary password - Zz9!q\nInitial Passcode: 4455\nThanks');
    expect(out).toBe('Hello\nThanks');
  });

  test('text without a password is unchanged', () => {
    expect(stripSecrets('Name: Jamie\nOffice: Calgary')).toBe('Name: Jamie\nOffice: Calgary');
  });
});

test('normalizePersonName folds case, accents and spacing', () => {
  expect(normalizePersonName('  Michèle   OSTIGUY ')).toBe('michele ostiguy');
});

// 8 Oct 2026: 14 months of production notices put through the rules.
describe('gaps found in the production audit', () => {
  const BAMBOO_SENDER = 'notifications@app.bamboohr.com';
  const HR_SENDER = 'humanresources@bgcengineering.ca';
  const body = (start) => `New Team Member Start Date: ${start} Employee #: 2324 Position: Junior Intern Employee Status: FTR Location: Vancouver Reports To: Maren Ingle View Employee Record`;

  test('a start eight months ahead with no year (interns): the weekday still fixes the year', () => {
    const c = classifyHrNotice({ subject: 'New Hire: John Paul Mortin', text: body('Mon January 18'), requesterEmail: BAMBOO_SENDER, createdAt: '2026-05-12T17:00:00Z' });
    expect(c).toMatchObject({ type: 'new_hire', date: '2027-01-18', office: 'Vancouver' });
  });

  test('never a date before the notice, never a weekday that does not match, never more than a year out', () => {
    const at = '2026-05-12T17:00:00Z';
    // 13 April 2026 was a Monday, a month BEFORE the notice: not next April (a Tuesday).
    expect(classifyHrNotice({ subject: 'New Hire: A B', text: body('Mon April 13'), requesterEmail: BAMBOO_SENDER, createdAt: at }).date).toBeNull();
    // 18 January 2027 is a Monday, not a Tuesday.
    expect(classifyHrNotice({ subject: 'New Hire: A B', text: body('Tue January 18'), requesterEmail: BAMBOO_SENDER, createdAt: at }).date).toBeNull();
  });

  test('"New Hire (Feb 01 - FDR): <Name>" is a new hire', () => {
    const c = classifyHrNotice({ subject: 'New Hire (Feb 01 - FDR): Penuel Wandile Mthiyane', text: body('Mon February 01'), requesterEmail: BAMBOO_SENDER, createdAt: '2026-07-09T17:00:00Z' });
    expect(c).toMatchObject({ type: 'new_hire', person: 'Penuel Wandile Mthiyane', date: '2027-02-01' });
  });

  test('the one-line transfer notice carries its date', () => {
    const c = classifyHrNotice({
      subject: 'Transfer Notification: Alyssa Sandeman will be transferring from Calgary office to Edmonton office',
      text: 'Hello, Alyssa Sandeman will be transferring from Calgary office to Edmonton office on 2026-10-05. Please make any necessary changes required.',
      requesterEmail: HR_SENDER, createdAt: '2025-09-02T17:00:00Z',
    });
    expect(c).toMatchObject({ type: 'transfer', date: '2026-10-05', office: 'Edmonton', fromOffice: 'Calgary' });
  });
});

test('a notice whose text lost its spaces still gives the date, the office and a clean name', () => {
  const c = classifyHrNotice({
    subject: 'New Hire: Emma Benjamin (May 04)',
    text: 'New Team Member Start Date:MonMay 04Emma BenjaminView Employee RecordEmployee #:1948Position:Junior InternEmployee Status:FTR - Full-time RegularDepartment:Engineering/GeoscienceDivision:Junior ILocation:FrederictonReports To:Kyle StubbsView Employee Record',
    requesterEmail: 'notifications@app.bamboohr.com', createdAt: '2026-01-05T17:00:00Z',
  });
  expect(c).toMatchObject({ type: 'new_hire', person: 'Emma Benjamin', date: '2026-05-04', employeeId: '1948', office: 'Fredericton', title: 'Junior Intern', manager: 'Kyle Stubbs' });
});

describe('newHireFields (the User Creation child lists them)', () => {
  test('a spaced BambooHR body: every labelled field, in order', () => {
    expect(newHireFields('New Hire: Teddi Hern New Team Member Start Date: Mon October 05 Employee #: 2374 Position: Geoscientist-in-Training Employee Status: PTR - Part-time Regular Department: Engineering/Geoscience Division: Intermediate I Location: Calgary Reports To: Maria Cruz View Employee Record')).toEqual([
      { label: 'Start Date', value: 'Mon October 05' },
      { label: 'Employee #', value: '2374' },
      { label: 'Position', value: 'Geoscientist-in-Training' },
      { label: 'Employee Status', value: 'PTR - Part-time Regular' },
      { label: 'Department', value: 'Engineering/Geoscience' },
      { label: 'Division', value: 'Intermediate I' },
      { label: 'Location', value: 'Calgary' },
      { label: 'Reports To', value: 'Maria Cruz' },
    ]);
  });

  test('a glued body (no spaces around labels) and missing fields', () => {
    const f = newHireFields('Employee #:1948Position:Junior InternEmployee Status:FTR - Full-time RegularDepartment:Engineering/GeoscienceDivision:Junior ILocation:FrederictonReports To:Kyle StubbsView Employee Record');
    expect(Object.fromEntries(f.map((x) => [x.label, x.value]))).toEqual({
      'Employee #': '1948', Position: 'Junior Intern', 'Employee Status': 'FTR - Full-time Regular', Department: 'Engineering/Geoscience', Division: 'Junior I', Location: 'Fredericton', 'Reports To': 'Kyle Stubbs',
    });
    expect(newHireFields('Position: Engineer')).toEqual([{ label: 'Position', value: 'Engineer' }]);
    expect(newHireFields('')).toEqual([]);
  });

  test('never carries a password', () => {
    expect(JSON.stringify(newHireFields('Position: Engineer\nPassword: Hunter2!\nLocation: Calgary'))).not.toMatch(/Hunter2/);
  });

  // QA 12-16 #2: HR may add the AD name to BambooHR's new-hire alert.
  test.each([
    ['AD Name', 'Position: Analyst AD Name: DQuill Location: Calgary View Employee Record'],
    ['AD Username', 'Position: Analyst AD Username: DQuill Location: Calgary'],
    ['Active Directory Name', 'Position: Analyst Active Directory Name: DQuill Location: Calgary'],
    ['AD User Name, last', 'Position: Analyst Location: Calgary AD User Name: DQuill View Employee Record'],
  ])('an explicit AD name (%s) is read as "AD Name" and stops the field before it', (_label, body) => {
    const f = Object.fromEntries(newHireFields(body).map((x) => [x.label, x.value]));
    expect(f['AD Name']).toBe('DQuill');
    expect(f.Position).toBe('Analyst');
    expect(f.Location).toBe('Calgary');
  });

  test('no AD field, no AD name; a word ending in "ad" is not one', () => {
    expect(newHireFields('Position: Lead Name: Analyst Location: Calgary').some((x) => x.label === 'AD Name')).toBe(false);
    expect(newHireFields('Position: Analyst Location: Calgary').some((x) => x.label === 'AD Name')).toBe(false);
  });
});
