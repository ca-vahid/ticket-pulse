/**
 * Nightly mailbox safety net (4.4.41, 2 Dec 2026).
 *
 * Accounting lost invoices: a message that failed during intake, or arrived
 * while intake was down, was passed over for good, and Junk was never read.
 * Each night this re-reads the last two days of every ingest mailbox through
 * the normal intake (recheckInbox, not a dry run): what was already filed or
 * held dedupes on its Message-ID, anything missed is filed now. Junk mail from
 * the same window goes to Mail review for a person to decide; it is never
 * filed on its own.
 *
 * On in production; elsewhere only with MAILBOX_SAFETY_NET=true (local runs
 * point at real mailboxes). MAILBOX_SAFETY_NET=false is the kill switch.
 */
import prisma from './prisma.js';
import logger from '../utils/logger.js';

export const SAFETY_NET_CRON = '40 2 * * *'; // 02:40 Pacific, before the 03:xx jobs
export const WINDOW_HOURS = 48;
export const SETTLE_MINUTES = 15; // leave the newest mail to the live lanes

export function safetyNetEnabled(env = process.env) {
  if (env.MAILBOX_SAFETY_NET === 'false') return false;
  if (env.MAILBOX_SAFETY_NET === 'true') return true;
  return env.NODE_ENV === 'production';
}

/** Run once over every enabled ingest mailbox. Never throws. */
export async function runMailboxSafetyNet({ now = new Date(), ingest = null } = {}) {
  const since = new Date(now.getTime() - WINDOW_HOURS * 3600_000);
  const until = new Date(now.getTime() - SETTLE_MINUTES * 60_000);
  const summary = [];
  let connections = [];
  try {
    connections = await prisma.mailboxConnection.findMany({
      where: { isEnabled: true, mode: { in: ['ingest', 'both'] } },
      orderBy: { id: 'asc' },
    });
  } catch (err) {
    logger.warn(`Mailbox safety net: could not list mailboxes (${err.message})`);
    return { ran: false, summary };
  }
  const svc = ingest || (await import('./mailboxIngestService.js')).default;
  for (const connection of connections) {
    const row = { mailbox: connection.address, workspaceId: connection.workspaceId };
    // 18 Dec 2026 (TP-16857): never mail from before the mailbox was connected. A new
    // mailbox's older mail is not "missed" (safety@ pulled in five old Coreshack mails).
    const connectedAt = connection.createdAt ? new Date(connection.createdAt) : null;
    const from = connectedAt && connectedAt > since ? connectedAt : since;
    if (from >= until) { row.skipped = 'connected_recently'; summary.push(row); continue; }
    try {
      const inbox = await svc.recheckInbox(connection, { since: from, until, dryRun: false });
      row.inbox = inbox.counts;
      row.truncated = inbox.truncated || false;
      row.filed = (inbox.results || [])
        .filter((r) => ['created', 'reply', 'held'].includes(r.outcome))
        .map((r) => ({ outcome: r.outcome, subject: r.subject, from: r.from, receivedAt: r.receivedAt }));
    } catch (err) {
      row.inboxError = err.message;
    }
    try {
      const junk = await svc.recheckInbox(connection, { since: from, until, folder: 'junkemail', dryRun: false });
      row.junk = junk.counts;
    } catch (err) {
      row.junkError = err.message;
    }
    summary.push(row);
    if (row.filed?.length) {
      logger.warn(`Mailbox safety net: ${connection.address} — ${row.filed.length} message(s) intake had missed were filed now: ${row.filed.map((f) => `"${f.subject}" (${f.outcome})`).join(', ')}`);
    }
    if (row.junk?.held) logger.info(`Mailbox safety net: ${connection.address} — ${row.junk.held} Junk message(s) sent to Mail review`);
    if (row.inboxError || row.junkError) logger.warn(`Mailbox safety net: ${connection.address} failed (${row.inboxError || row.junkError})`);
    if (row.truncated) logger.warn(`Mailbox safety net: ${connection.address} had more than 2000 messages in the window; the rest wait for tomorrow's run`);
  }
  return { ran: true, since: since.toISOString(), until: until.toISOString(), summary };
}

export default { runMailboxSafetyNet, safetyNetEnabled, SAFETY_NET_CRON };
