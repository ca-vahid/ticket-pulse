/**
 * The loop check for inbound mail: is this an automatic message (a daemon or
 * no-reply sender, an auto-reply subject, Auto-Submitted, Precedence
 * bulk/junk/list) or our own mailbox writing to itself? Returns the reason, or
 * null. Moved here from mailboxIngestService (which re-exports it) so the
 * intake decision table can use it without a module cycle. Zero dependencies.
 */
const AUTOREPLY_SUBJECT = /^(automatic reply|auto(mated)? (reply|response)|out of office|undeliverable|delivery status notification|mail delivery failed)/i;
const LOOP_SENDERS = /(mailer-daemon|postmaster|no-?reply|donotreply|do-not-reply)@/i;
// A helpdesk mailbox (12 Oct 2026): a no-reply address is a real sender there. Six days of it@
// held 16 such mails (Azure, GoDaddy, CIRA) that are tickets today. Only delivery daemons loop.
const DAEMON_SENDERS = /(mailer-daemon|postmaster)@/i;

/**
 * `connectionAddress` null skips the self-send rule (for mail that is not
 * about which mailbox received it, e.g. a partner team's reply).
 */
export function looksLikeLoopMail(email, connectionAddress, { helpdesk = false } = {}) {
  const from = String(email.from || '').toLowerCase();
  if (!from) return 'missing_sender';
  if (from === String(connectionAddress || '').toLowerCase()) return 'self_send';
  if ((helpdesk ? DAEMON_SENDERS : LOOP_SENDERS).test(from)) return 'automated_sender';
  if (AUTOREPLY_SUBJECT.test(String(email.subject || ''))) return 'autoreply_subject';
  const auto = String(email.autoSubmitted || '').toLowerCase();
  // Helpdesk mailbox: "auto-generated" is how honest notification systems label themselves (CIRA
  // domain notices, monitoring), and those are tickets. Only an automatic REPLY is loop mail.
  if (helpdesk) return auto.startsWith('auto-replied') ? 'auto_submitted_header' : null;
  if (auto && auto !== 'no') return 'auto_submitted_header';
  const precedence = String(email.precedence || '').toLowerCase();
  if (precedence === 'bulk' || precedence === 'junk' || precedence === 'list') return 'bulk_precedence';
  return null;
}

export default { looksLikeLoopMail };
