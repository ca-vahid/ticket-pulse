/**
 * One e-mail address check for requesters and recipients (QA 12-17 Q-B) —
 * mirror of backend/src/utils/emailAddress.js; keep the two in step.
 *
 * Accepted: an RFC 5322 dot-atom local part — letters, digits and
 *   ! # $ % & ' * + - / = ? ^ _ ` { | } ~ with single dots between them, at
 *   most 64 characters — then "@", then a domain of letters/digits/hyphen
 *   labels with at least one dot, the last label two or more characters with
 *   a letter in it; at most 255 characters in all.
 * Refused: spaces, quotes, angle brackets, commas, semicolons, line breaks,
 *   a second "@".
 */

const ATEXT = "A-Za-z0-9!#$%&'*+\\-/=?^_`{|}~";
const LOCAL_PART_RE = new RegExp(`^[${ATEXT}]+(?:\\.[${ATEXT}]+)*$`);
const DOMAIN_LABEL_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

export function isValidEmailAddress(value) {
  if (typeof value !== 'string') return false;
  if (value.length === 0 || value.length > 255) return false;
  const at = value.indexOf('@');
  if (at <= 0 || at !== value.lastIndexOf('@')) return false;
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  if (local.length > 64 || !LOCAL_PART_RE.test(local)) return false;
  const labels = domain.split('.');
  if (labels.length < 2) return false;
  if (!labels.every((label) => DOMAIN_LABEL_RE.test(label))) return false;
  // The top-level label has a letter and at least two characters (no IP literals, no a@b.c).
  const tld = labels[labels.length - 1];
  return tld.length >= 2 && /[A-Za-z]/.test(tld);
}

/** Drop-in for the old `EMAIL_RE.test(…)` call sites. */
export const EMAIL_ADDRESS = Object.freeze({ test: (value) => isValidEmailAddress(value) });
