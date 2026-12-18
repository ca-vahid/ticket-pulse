import { jest } from '@jest/globals';

/**
 * QA 12-17 Q-B — one requester/recipient address check.
 *
 * A mail from a valid address with "/" in the local part was held with
 * "requesterEmail: Invalid email" (zod's .email() knows only letters, digits
 * and _ ' + - . before the @). isValidEmailAddress takes the RFC 5322
 * dot-atom local part, and the ticket create/update schemas (ingest, held-mail
 * create, the app and /api/v1 all write through them) use it.
 */
const prismaMock = {
  workspace: { findUnique: jest.fn().mockResolvedValue({ id: 7 }) },
  ticketStatusDefinition: { findMany: jest.fn().mockResolvedValue([]) },
  internalCategory: { findMany: jest.fn().mockResolvedValue([]) },
};
jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.unstable_mockModule('../src/routes/sse.routes.js', () => ({ default: {}, sseManager: { broadcast: jest.fn() } }));
jest.unstable_mockModule('../src/services/assignmentPipelineService.js', () => ({ default: { runPipeline: jest.fn() } }));
jest.unstable_mockModule('../src/services/mirrorService.js', () => ({ default: {} }));
jest.unstable_mockModule('../src/services/scheduledTicketService.js', () => ({ default: {} }));

const { isValidEmailAddress } = await import('../src/utils/emailAddress.js');
const { default: ticketService } = await import('../src/services/ticketService.js');

const ACCEPTED = [
  'aaaaa/aaaaaaa@example.com', // the held mail's shape
  "o'brien@example.com",
  'first.last+tickets@example.com',
  'r&d@example.com',
  'a=b@example.com',
  "!#$%&'*+-/=?^_`{|}~@example.com",
  'Upper.Case@Example.COM',
  'user@mail.sub-domain.example.co.uk',
];
const REJECTED = [
  'two words@example.com',
  'a@b@example.com',
  '.leading@example.com',
  'trailing.@example.com',
  'double..dot@example.com',
  'name@example.com\r\nBcc: victim@example.com',
  'name@example.com\nX-Injected: 1',
  '"quoted"@example.com',
  '<name@example.com>',
  'a,b@example.com',
  'a;b@example.com',
  'name@localhost',
  'a@10.0.0.1', // IP literal (review round 1)
  'a@b.c', // one-letter top-level label
  'a@example.123', // all-digit top-level label
  'josé@example.com',
  'a@example.com\n',
  'name@-example.com',
  'name@example..com',
  '@example.com',
  'name@',
  '',
  `${'a'.repeat(65)}@example.com`,
  `name@${'a'.repeat(250)}.com`,
];

describe('isValidEmailAddress', () => {
  test.each(ACCEPTED)('accepts %s', (address) => {
    expect(isValidEmailAddress(address)).toBe(true);
  });
  test.each(REJECTED)('rejects %j', (address) => {
    expect(isValidEmailAddress(address)).toBe(false);
  });
  test('non-strings are refused', () => {
    expect(isValidEmailAddress(null)).toBe(false);
    expect(isValidEmailAddress(undefined)).toBe(false);
    expect(isValidEmailAddress(42)).toBe(false);
  });
});

describe('forwarded-mail address extraction (review round 1)', () => {
  test('a forward from ap/invoices@… yields the whole address', async () => {
    const { parseAddress } = await import('../src/utils/forwardedMailParser.js');
    expect(parseAddress('ap/invoices@vendor.example.com').email).toBe('ap/invoices@vendor.example.com');
    expect(parseAddress('Accounts Payable <ap/invoices@vendor.example.com>').email).toBe('ap/invoices@vendor.example.com');
    expect(parseAddress("Pat O'Brien <o'brien@example.com>")).toEqual({ name: "Pat O'Brien", email: "o'brien@example.com" });
    expect(parseAddress('r&d@example.com (R and D)').email).toBe('r&d@example.com');
  });
});

describe('ticket create schema (ingest, held-mail create, app, /api/v1)', () => {
  const schemaError = async (input) => {
    try {
      await ticketService.validateCreateInput(7, { subject: 'Printer offline', ...input });
      return null;
    } catch (err) {
      return String(err?.message || err);
    }
  };

  test.each(['aaaaa/aaaaaaa@example.com', "o'brien@example.com", 'a+b@example.com', 'r&d@example.com', 'a=b@example.com'])(
    'requesterEmail %s passes the schema',
    async (requesterEmail) => {
      const message = await schemaError({ requesterEmail });
      expect(message || '').not.toMatch(/requesterEmail/);
    },
  );

  test.each(['two words@example.com', 'a@b@example.com', '.lead@example.com', 'x@example.com\r\nBcc: y@example.com'])(
    'requesterEmail %j is refused as "requesterEmail: Invalid email"',
    async (requesterEmail) => {
      expect(await schemaError({ requesterEmail })).toMatch(/requesterEmail: Invalid email/);
    },
  );

  test('a Cc with "/" passes; a Cc with a space is refused', async () => {
    expect((await schemaError({ requesterEmail: 'a@example.com', ccEmails: ['team/ops@example.com'] })) || '').not.toMatch(/ccEmails/);
    expect(await schemaError({ requesterEmail: 'a@example.com', ccEmails: ['team ops@example.com'] })).toMatch(/Cc contains an invalid email address/);
  });
});
