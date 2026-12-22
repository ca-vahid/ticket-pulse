import crypto from 'node:crypto';
import { resolvePublicBaseUrl } from '../../utils/publicBaseUrl.js';
import logger from '../../utils/logger.js';

/**
 * Urgent response — the "I'm on it" link (QA 12-21).
 *
 * A short signed token bound to one ticket and the person it was sent to, valid
 * for ACK_TOKEN_HOURS. It is single-use: the acknowledgement is logged with the
 * token's id as its dedupe key, so a second press finds it already used. It
 * proves nothing by itself: the server still checks that the ticket is with
 * that person when it is pressed ("Only the person it's assigned to can mark
 * this" otherwise).
 *
 * Format (kept short for a text message): `<ticket36>-<tech36>-<exp36>-<sig>`,
 * base-36 numbers and 16 characters of base64url HMAC-SHA256.
 */

export const ACK_TOKEN_HOURS = 12;
const SIG_CHARS = 16;
const TOKEN_RE = /^([0-9a-z]{1,12})-([0-9a-z]{1,12})-([0-9a-z]{1,10})-([A-Za-z0-9_-]{16})$/;

function key() {
  const secret = process.env.URGENT_ACK_SECRET || process.env.SESSION_SECRET || '';
  if (!secret) throw new Error('No secret is set for the "I\'m on it" links');
  return crypto.createHash('sha256').update(`urgent-ack:${secret}`).digest();
}

const sign = (body) => crypto.createHmac('sha256', key()).update(body).digest('base64url').slice(0, SIG_CHARS);

/** A token for `technicianId` on `ticketId`, valid ACK_TOKEN_HOURS from `now`. */
export function createAckToken(ticketId, technicianId, { now = new Date(), hours = ACK_TOKEN_HOURS } = {}) {
  const t = Number(ticketId);
  const a = Number(technicianId);
  if (!Number.isInteger(t) || t <= 0 || !Number.isInteger(a) || a <= 0) return null;
  const exp = Math.floor(now.getTime() / 1000) + Math.round(hours * 3600);
  const body = `${t.toString(36)}-${a.toString(36)}-${exp.toString(36)}`;
  return `${body}-${sign(body)}`;
}

/**
 * Read a token. Never throws.
 * @returns {{ ok: true, ticketId, technicianId, expiresAt, jti } | { ok: false, reason: 'malformed'|'bad_signature'|'expired' }}
 */
export function readAckToken(token, { now = new Date() } = {}) {
  const m = TOKEN_RE.exec(String(token || '').trim());
  if (!m) return { ok: false, reason: 'malformed' };
  const body = `${m[1]}-${m[2]}-${m[3]}`;
  let expected;
  try {
    expected = sign(body);
  } catch (err) {
    logger.warn(`Urgent response: "I'm on it" link could not be checked: ${err.message}`);
    return { ok: false, reason: 'bad_signature' };
  }
  const a = Buffer.from(expected);
  const b = Buffer.from(m[4]);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { ok: false, reason: 'bad_signature' };
  const expiresAt = new Date(parseInt(m[3], 36) * 1000);
  if (expiresAt.getTime() <= now.getTime()) return { ok: false, reason: 'expired' };
  return {
    ok: true, ticketId: parseInt(m[1], 36), technicianId: parseInt(m[2], 36), expiresAt, jti: m[4],
  };
}

/** The public link for a token (`/ack/<token>` on the app's public address), or null. */
export function ackUrl(ticketId, technicianId, opts = {}) {
  try {
    const token = createAckToken(ticketId, technicianId, opts);
    if (!token) return null;
    const base = resolvePublicBaseUrl({ warn: (m) => logger.warn(m) });
    return `${String(base || '').replace(/\/+$/, '')}/ack/${token}`;
  } catch (err) {
    logger.warn(`Urgent response: no "I'm on it" link: ${err.message}`);
    return null;
  }
}

export default { createAckToken, readAckToken, ackUrl, ACK_TOKEN_HOURS };
