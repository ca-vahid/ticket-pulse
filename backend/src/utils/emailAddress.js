/**
 * One e-mail address check for requesters and recipients (QA 12-17 Q-B).
 *
 * Accounting held a mail from a valid address with "/" in the local part
 * ("requesterEmail: Invalid email"): zod's .email() only knows letters,
 * digits and _ ' + - . before the @. RFC 5322 allows more.
 *
 * Accepted: an RFC 5322 dot-atom local part — letters, digits and
 *   ! # $ % & ' * + - / = ? ^ _ ` { | } ~ with single dots between them (no
 *   leading, trailing or double dot), at most 64 characters — then "@", then a
 *   domain of letters/digits/hyphen labels (1–63 characters, no hyphen at
 *   either end) with at least one dot, the last label two or more characters
 *   with a letter in it; at most 255 characters in all.
 * Refused: spaces, quotes, angle brackets, commas, semicolons, CR/LF (header
 *   injection), a second "@", quoted local parts, IP-literal domains and
 *   non-ASCII (internationalised) addresses.
 *
 * The frontend mirror is frontend/src/utils/emailAddress.js — keep in step.
 */

const ATEXT = "A-Za-z0-9!#$%&'*+\\-/=?^_`{|}~";
const LOCAL_PART_RE = new RegExp(`^[${ATEXT}]+(?:\\.[${ATEXT}]+)*$`);
const DOMAIN_LABEL_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

export const EMAIL_MAX_LENGTH = 255;
export const EMAIL_LOCAL_MAX_LENGTH = 64;

export function isValidEmailAddress(value) {
  if (typeof value !== 'string') return false;
  if (value.length === 0 || value.length > EMAIL_MAX_LENGTH) return false;
  const at = value.indexOf('@');
  if (at <= 0 || at !== value.lastIndexOf('@')) return false;
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  if (local.length > EMAIL_LOCAL_MAX_LENGTH || !LOCAL_PART_RE.test(local)) return false;
  const labels = domain.split('.');
  if (labels.length < 2) return false;
  if (!labels.every((label) => DOMAIN_LABEL_RE.test(label))) return false;
  // The top-level label has a letter and at least two characters: no IP
  // literals (a@10.0.0.1) and no one-letter TLDs (a@b.c).
  const tld = labels[labels.length - 1];
  return tld.length >= 2 && /[A-Za-z]/.test(tld);
}

export default isValidEmailAddress;
