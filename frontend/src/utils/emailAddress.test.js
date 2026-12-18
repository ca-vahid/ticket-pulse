import { describe, expect, test } from 'vitest';
import { EMAIL_ADDRESS, isValidEmailAddress } from './emailAddress';

// QA 12-17 Q-B — the same answers as backend/src/utils/emailAddress.js.
describe('isValidEmailAddress (frontend mirror)', () => {
  test.each(['aaaaa/aaaaaaa@example.com', "o'brien@example.com", 'a+b@example.com', 'r&d@example.com', 'a=b@example.com'])(
    'accepts %s',
    (address) => {
      expect(isValidEmailAddress(address)).toBe(true);
      expect(EMAIL_ADDRESS.test(address)).toBe(true);
    },
  );
  test.each(['two words@example.com', 'a@b@example.com', '.lead@example.com', 'x@example.com\r\nBcc: y@example.com', '"q"@example.com', 'name@localhost', 'a@10.0.0.1', 'a@b.c'])(
    'rejects %j',
    (address) => {
      expect(isValidEmailAddress(address)).toBe(false);
    },
  );
});
