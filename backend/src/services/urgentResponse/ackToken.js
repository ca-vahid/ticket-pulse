import crypto from 'node:crypto';
import { resolvePublicBaseUrl } from '../../utils/publicBaseUrl.js';
import logger from '../../utils/logger.js';

/**
 * Urgent response — the "I'm on it" link (QA 12-21, review round 1).
 *
 * A short signed token bound to one ticket, the person it was sent to and the
 * channel it went by:
 *   e = e-mail, t = Teams — pressing needs the owner SIGNED IN (the page asks
 *       them to sign in first); valid ACK_TOKEN_HOURS;
 *   s = text message — works without signing in, so it expires fast: at the
 *       incident's next tell or move deadline, never more than SMS_MAX_MINUTES.
 * Single use per clock: the acknowledgement is logged under the token's id.
 * The server still checks that the ticket is with that person when pressed.
 *
 * Format (short enough for a text): `<ticket36>-<tech36>-<exp36>-<channel>-<sig>`,
 * base-36 numbers, one channel letter, 16 characters of base64url HMAC-SHA256.
 */

export const ACK_TOKEN_HOURS = 12;
export const SMS_MAX_MINUTES = 60;
export const ACK_CHANNELS = Object.freeze({ e: 'email', t: 'teams', s: 'sms' });
const LETTER = Object.freeze({ email: 'e', teams: 't', sms: 's' });
const SIG_CHARS = 16;
const TOKEN_RE = /^([0-9a-z]{1,12})-([0-9a-z]{1,12})-([0-9a-z]{1,10})-([ets])-([A-Za-z0-9_-]{16})$/;

function key() {
  const secret = process.env.URGENT_ACK_SECRET || process.env.SESSION_SECRET || '';
  if (!secret) throw new Error('No secret is set for the "I\'m on it" links');
  return crypto.createHash('sha256').update(`urgent-ack:${secret}`).digest();
}

const sign = (body) => crypto.createHmac('sha256', key()).update(body).digest('base64url').slice(0, SIG_CHARS);

/**
 * When a text-message link stops working: the next deadline of the clock
 * (move, or the team notice while it is still to come), capped at
 * SMS_MAX_MINUTES from `now`; with no deadline, the cap.
 */
export function smsExpiry({ now = new Date(), deadlines = [] } = {}) {
  const cap = now.getTime() + SMS_MAX_MINUTES * 60 * 1000;
  const next = (Array.isArray(deadlines) ? deadlines : [])
    .map((d) => (d ? new Date(d).getTime() : NaN))
    .filter((t) => Number.isFinite(t) && t > now.getTime());
  return new Date(Math.min(cap, ...next));
}

/**
 * A token for `technicianId` on `ticketId` sent by `channel` ('email' | 'teams' | 'sms').
 * `expiresAt` wins; otherwise e-mail and Teams last ACK_TOKEN_HOURS, a text SMS_MAX_MINUTES.
 */
export function createAckToken(ticketId, technicianId, { now = new Date(), channel = 'email', expiresAt = null } = {}) {
  const t = Number(ticketId);
  const a = Number(technicianId);
  const letter = LETTER[channel];
  if (!Number.isInteger(t) || t <= 0 || !Number.isInteger(a) || a <= 0 || !letter) return null;
  const until = expiresAt
    ? new Date(expiresAt)
    : new Date(now.getTime() + (letter === 's' ? SMS_MAX_MINUTES * 60 * 1000 : ACK_TOKEN_HOURS * 3600 * 1000));
  const exp = Math.floor(until.getTime() / 1000);
  const body = `${t.toString(36)}-${a.toString(36)}-${exp.toString(36)}-${letter}`;
  return `${body}-${sign(body)}`;
}

/**
 * Read a token. Never throws.
 * @returns {{ ok: true, ticketId, technicianId, channel, expiresAt, jti } | { ok: false, reason: 'malformed'|'bad_signature'|'expired' }}
 */
export function readAckToken(token, { now = new Date() } = {}) {
  const m = TOKEN_RE.exec(String(token || '').trim());
  if (!m) return { ok: false, reason: 'malformed' };
  const body = `${m[1]}-${m[2]}-${m[3]}-${m[4]}`;
  let expected;
  try {
    expected = sign(body);
  } catch (err) {
    logger.warn(`Urgent response: "I'm on it" link could not be checked: ${err.message}`);
    return { ok: false, reason: 'bad_signature' };
  }
  const a = Buffer.from(expected);
  const b = Buffer.from(m[5]);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { ok: false, reason: 'bad_signature' };
  const expiresAt = new Date(parseInt(m[3], 36) * 1000);
  if (expiresAt.getTime() <= now.getTime()) return { ok: false, reason: 'expired' };
  return {
    ok: true, ticketId: parseInt(m[1], 36), technicianId: parseInt(m[2], 36), channel: ACK_CHANNELS[m[4]], expiresAt, jti: m[5],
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

export default {
  createAckToken, readAckToken, ackUrl, smsExpiry, ACK_TOKEN_HOURS, SMS_MAX_MINUTES, ACK_CHANNELS,
};
