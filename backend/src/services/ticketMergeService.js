import prisma from './prisma.js';
import { actorKindOf } from '../utils/actorKind.js';
import { ticketRef, actorRef } from './relationWebhookPayload.js';
import logger from '../utils/logger.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { ticketDisplayRef } from '../utils/ticketOrigin.js';
import ticketActivityRepository from './ticketActivityRepository.js';
import { invalidateRelatedTicketsCache } from './relatedTicketsCache.js';

/**
 * True ticket merge (gap plan Phase 2.1).
 *
 * Semantics (honest v1):
 *  - The source's conversation entries are COPIED onto the target with a
 *    provenance-stamped externalEntryId (`merged:<srcId>:<entryId>`), keeping
 *    original authors/timestamps so they interleave naturally. Copy (not move)
 *    keeps the source's own history intact and makes re-merge idempotent via
 *    the (ticketId, externalEntryId) unique constraint.
 *  - Tags union onto the target. Attachments are COPIED to the target (QA
 *    11-09 #5), each one onto the copy of the message it came with — a new row
 *    and a new blob, never a shared one, so a delete stays on one ticket. A file
 *    the target already holds is skipped, so a re-merge never doubles it.
 *  - The source gets a `merged_into` link + closing note; TP-born sources are
 *    Closed through the normal status path (mirror + events). FS-born sources
 *    keep their FreshService status (FS owns it) — note + link only.
 *  - Optional requester notification (TP-born sources only): a public reply
 *    through the normal reply path, so it emails via the usual machinery.
 */
function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * The note left on the surviving ticket (18 Oct 2026): what came over and
 * from where, in a few short lines with a link back. The merged content is
 * NOT quoted here — it arrives as full messages in the conversation.
 */
export function mergeNoteContent({ srcRef, sourceId, subject, copied = 0, descriptionCopied = false, sweptBits = [], approvals = 0, attachmentCount = 0, attachmentsCopied = 0, actorLabel = 'an agent' }) {
  const what = [
    descriptionCopied ? 'its opening e-mail' : null,
    copied ? `${copied} message${copied === 1 ? '' : 's'}` : null,
  ].filter(Boolean);
  const listed = what.join(' and ');
  const arrived = what.length
    ? `${listed.charAt(0).toUpperCase()}${listed.slice(1)} ${what.length > 1 || copied > 1 ? 'are' : 'is'} now in this conversation, marked "Merged from ${srcRef}".`
    : `${srcRef} had no messages to copy.`;
  const extras = [
    sweptBits.length ? `${sweptBits.join(' and ')} moved over.` : null,
    approvals ? `${approvals} pending approval${approvals === 1 ? '' : 's'} on ${srcRef} cancelled.` : null,
    attachmentsCopied > 0 ? `${attachmentsCopied} attachment${attachmentsCopied === 1 ? '' : 's'} copied to this ticket.` : null,
    attachmentCount > 0 ? `${attachmentCount} attachment${attachmentCount === 1 ? ' stays' : 's stay'} on ${srcRef}.` : null,
  ].filter(Boolean);
  const subjectText = subject ? ` "${subject}"` : '';
  const bodyText = [
    `Merged ${srcRef}${subjectText} into this ticket.`,
    arrived,
    ...extras,
    `Merged by ${actorLabel}.`,
  ].join('\n');
  const link = `<a href="/tickets/${Number(sourceId)}">${escapeHtml(srcRef)}</a>`;
  const bodyHtml = [
    `<p><strong>Merged ${link}${subject ? ` &ldquo;${escapeHtml(subject)}&rdquo;` : ''} into this ticket.</strong></p>`,
    `<p>${escapeHtml(arrived)}</p>`,
    extras.length ? `<ul>${extras.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}</ul>` : '',
    `<p>Merged by ${escapeHtml(actorLabel)}.</p>`,
  ].join('');
  return { bodyText, bodyHtml };
}

/**
 * Who wrote an opening e-mail that is really a reply (19 Oct 2026). FreshService
 * makes a ticket from an agent's "Re:" and files it under the original sender:
 * #247711 was Mehdi's answer, quoting Richard ("From: Richard Carter Sent: …")
 * under his signature. When the quoted header names the requester, the addresses
 * written above it are the candidates for the real writer. Returns them in order
 * (lower-cased); an empty list keeps the requester as sender.
 */
export function replyWriterCandidates(text, requester = {}) {
  const body = String(text || '').replace(/\s+/g, ' ');
  const header = /(?:^|\s|_{5,}|-{5,})From:\s*(.{1,160}?)\s+(?:Sent|Date):/i.exec(body);
  if (!header || header.index < 20) return [];
  const quotedFrom = header[1].toLowerCase();
  const reqEmail = String(requester?.email || '').toLowerCase();
  const reqName = String(requester?.name || '').toLowerCase().trim();
  const namesRequester = (reqEmail && quotedFrom.includes(reqEmail)) || (reqName && quotedFrom.includes(reqName));
  if (!namesRequester) return [];
  const above = body.slice(0, header.index);
  const found = [];
  for (const m of above.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)) {
    const email = m[0].toLowerCase().replace(/\.+$/, '');
    if (email !== reqEmail && !found.includes(email)) found.push(email);
  }
  return found;
}

class TicketMergeService {
  async merge(sourceId, workspaceId, { targetTicketId, notifyRequester = false, resolutionReason = null, resolutionNote = null }, actor) {
    const targetId = Number(targetTicketId);
    if (!Number.isFinite(targetId) || targetId <= 0) throw new ValidationError('targetTicketId is required');
    if (targetId === sourceId) throw new ValidationError('A ticket cannot be merged into itself');

    const [source, target] = await Promise.all([
      prisma.ticket.findFirst({ where: { id: sourceId, workspaceId }, include: { requester: { select: { name: true, email: true } } } }),
      prisma.ticket.findFirst({ where: { id: targetId, workspaceId } }),
    ]);
    if (!source) throw new NotFoundError('This ticket no longer exists in the workspace');
    if (!target) throw new NotFoundError(`Ticket ${targetId} was not found in this workspace — use its TP-#### or #FS number`);
    if (['Deleted', 'Spam'].includes(target.status)) throw new ValidationError('Cannot merge into a deleted/spam ticket');
    if (['Deleted', 'Spam'].includes(source.status)) throw new ValidationError('Cannot merge a deleted/spam ticket');

    // Survivor gate: the target carries the live conversation forward, so it
    // must be a TP-born Open/Pending ticket. Copying messages onto an FS-born
    // target would strand them in a TP shadow FreshService never sees; a
    // Resolved/Closed target is a husk nobody watches. (Previously this only
    // guarded the batch path — the single-merge endpoint bypassed it.)
    if (target.origin !== 'ticketpulse') {
      throw new ValidationError('You can only merge into a Ticket Pulse–born ticket (FreshService owns FS-born conversations — merge those in FreshService)');
    }
    if (!['Open', 'Pending'].includes(target.status)) {
      throw new ValidationError('The ticket you merge into must be Open or Pending');
    }

    // Refuse circular merges (target already merged into source).
    const circular = await prisma.ticketLink.findFirst({
      where: { workspaceId, ticketId: targetId, relatedTicketId: sourceId, kind: 'merged_into' },
    });
    if (circular) throw new ValidationError('That ticket was already merged into this one');
    // Refuse chained-merge black holes: never merge into a ticket that has
    // itself already been merged away (A→B, then C→A). Point at the survivor.
    const targetMergedAway = await prisma.ticketLink.findFirst({
      where: { workspaceId, ticketId: targetId, kind: 'merged_into' },
    });
    if (targetMergedAway) throw new ValidationError('That ticket was already merged into another ticket — merge into the surviving ticket instead');
    // Merging closes the source: a laptop return says what happened to its laptops first.
    await (await import('./assetronReturnService.js')).default.assertReturnDone(sourceId, { own: true });

    const srcRef = ticketDisplayRef(source);
    const tgtRef = ticketDisplayRef(target);
    const actorLabel = actor?.name || actor?.email || 'an agent';

    // 1. Copy conversation MESSAGES (not the FS activity feed) with provenance.
    const entries = await prisma.ticketThreadEntry.findMany({
      where: {
        ticketId: sourceId,
        source: { not: 'freshservice_activity' },
        OR: [{ bodyText: { not: null } }, { content: { not: null } }, { bodyHtml: { not: null } }],
      },
      orderBy: { occurredAt: 'asc' },
    });
    // Every copy says where it came from (rawPayload.mergedFrom), so the
    // conversation can mark it "Merged from #247711" (18 Oct 2026).
    const mergedFrom = { ticketId: sourceId, ref: srcRef, subject: source.subject || null, origin: source.origin || null };
    const copyData = entries.map((e) => {
      // The opening e-mail stays an opening e-mail only on its own ticket:
      // on the target it is one more message (the target's page would show
      // its OWN description in an 'original_email' entry), with its full body.
      const opening = e.eventType === 'original_email';
      return {
        ticketId: targetId,
        workspaceId,
        externalEntryId: `merged:${sourceId}:${e.id}`,
        source: e.source,
        eventType: opening ? 'reply' : e.eventType,
        actorName: e.actorName,
        actorEmail: e.actorEmail,
        actorFreshserviceId: e.actorFreshserviceId,
        authorType: e.authorType,
        incoming: e.incoming,
        isPrivate: e.isPrivate,
        visibility: e.visibility,
        title: e.title,
        content: opening && source.descriptionText ? source.descriptionText : e.content,
        bodyHtml: opening && !e.bodyHtml ? (source.description || null) : e.bodyHtml,
        bodyText: opening && source.descriptionText ? source.descriptionText : e.bodyText,
        occurredAt: e.occurredAt,
        emailMessageId: null,
        rawPayload: { ...(e.rawPayload && typeof e.rawPayload === 'object' ? e.rawPayload : {}), mergedFrom: { ...mergedFrom, part: opening ? 'opening_email' : 'message' } },
        // Copies are TP-side records of the merge — never mirrored to FS.
        mirrorState: null,
      };
    });
    // The description is a field, not a message, so an FS-born ticket's
    // opening e-mail (an agent's reply FreshService turned into a ticket)
    // never travelled with the copies, and the merge note quoted 600
    // characters of it as flat text (18 Oct 2026). It now arrives as the
    // e-mail it was: full formatting, its sender, its time.
    const hasOpening = entries.some((e) => e.eventType === 'original_email');
    const descriptionHtml = String(source.description || '').trim();
    const descriptionText = String(source.descriptionText || '').trim();
    let descriptionCopied = false;
    if (!hasOpening && (descriptionHtml || descriptionText)) {
      let senderEmail = source.requester?.email || null;
      let senderName = source.requester?.name || null;
      let senderIsAgent = senderEmail
        ? Boolean(await prisma.technician.findFirst({ where: { workspaceId, email: { equals: senderEmail, mode: 'insensitive' } }, select: { id: true } }).catch(() => null))
        : false;
      // An agent's reply that FreshService filed under the requester is labelled with the agent.
      for (const email of replyWriterCandidates(descriptionText || descriptionHtml.replace(/<[^>]+>/g, ' '), source.requester)) {
        const writer = await prisma.technician.findFirst({ where: { workspaceId, email: { equals: email, mode: 'insensitive' } }, select: { name: true, email: true } }).catch(() => null);
        if (writer) {
          senderEmail = writer.email;
          senderName = writer.name || writer.email;
          senderIsAgent = true;
          break;
        }
      }
      copyData.unshift({
        ticketId: targetId,
        workspaceId,
        externalEntryId: `merged:${sourceId}:description`,
        source: 'merge',
        eventType: 'reply',
        actorName: senderName || senderEmail || 'Requester',
        actorEmail: senderEmail,
        authorType: senderIsAgent ? 'agent' : 'requester',
        incoming: !senderIsAgent,
        isPrivate: false,
        visibility: 'public',
        title: source.subject || null,
        content: descriptionText || null,
        bodyHtml: descriptionHtml || null,
        bodyText: descriptionText || null,
        occurredAt: source.createdAt || new Date(),
        rawPayload: { mergedFrom: { ...mergedFrom, part: 'opening_email' } },
        mirrorState: null,
      });
      descriptionCopied = true;
    }
    let copied = 0;
    if (copyData.length) {
      const result = await prisma.ticketThreadEntry.createMany({ data: copyData, skipDuplicates: true });
      copied = Math.max(0, result.count - (descriptionCopied ? 1 : 0));
      if (descriptionCopied && result.count === 0) descriptionCopied = false;
    }

    // 2. Union tags onto the target.
    const sourceTagLinks = await prisma.ticketTagLink.findMany({ where: { ticketId: sourceId }, select: { tagId: true } });
    if (sourceTagLinks.length) {
      await prisma.ticketTagLink.createMany({
        data: sourceTagLinks.map((l) => ({ ticketId: targetId, tagId: l.tagId, createdBy: actor?.email || 'merge' })),
        skipDuplicates: true,
      });
    }

    // 3. merged_into link (idempotent upsert).
    await prisma.ticketLink.upsert({
      where: { ticketId_relatedTicketId_kind: { ticketId: sourceId, relatedTicketId: targetId, kind: 'merged_into' } },
      update: {},
      create: { workspaceId, ticketId: sourceId, relatedTicketId: targetId, kind: 'merged_into', createdBy: actor?.email || null },
    });

    // 3b. Reconcile the source's dependents so nothing is stranded on the husk:
    //     open work and children follow the conversation to the survivor, and
    //     pending approvals are cancelled so their 30-day magic links die.
    const swept = { tasks: 0, children: 0, approvals: 0 };
    try {
      // Open TP-born tasks move to the survivor. FS-born tasks belong to the
      // FreshService ticket (closed there separately) — leave them be.
      const movedTasks = await prisma.ticketTask.updateMany({
        where: { ticketId: sourceId, workspaceId, origin: 'ticketpulse', status: { not: 'done' } },
        data: { ticketId: targetId },
      });
      swept.tasks = movedTasks.count;
    } catch (err) {
      logger.warn(`Merge task reconciliation failed (non-fatal): ${err.message}`);
    }
    try {
      // Re-parent the source's children onto the survivor; drop any link that
      // would point the survivor at itself or duplicate an existing parent.
      const childLinks = await prisma.ticketLink.findMany({
        where: { workspaceId, ticketId: sourceId, kind: 'parent_of' },
      });
      for (const cl of childLinks) {
        if (cl.relatedTicketId === targetId) { await prisma.ticketLink.delete({ where: { id: cl.id } }); continue; }
        try {
          await prisma.ticketLink.update({ where: { id: cl.id }, data: { ticketId: targetId } });
          swept.children += 1;
        } catch { await prisma.ticketLink.delete({ where: { id: cl.id } }); }
      }
      // The husk no longer needs its own parent link.
      await prisma.ticketLink.deleteMany({ where: { workspaceId, relatedTicketId: sourceId, kind: 'parent_of' } });
    } catch (err) {
      logger.warn(`Merge child reconciliation failed (non-fatal): ${err.message}`);
    }
    try {
      const cancelled = await prisma.ticketApproval.updateMany({
        where: { ticketId: sourceId, workspaceId, status: { in: ['pending', 'info_requested'] } },
        data: { status: 'cancelled', decidedAt: new Date(), decidedVia: 'app', decisionNote: `Auto-cancelled: ${srcRef} merged into ${tgtRef}` },
      });
      swept.approvals = cancelled.count;
      // QA 12-01 #3: the approvals' own audit row on the merged ticket.
      if (cancelled.count > 0) {
        const { recordApprovalActivity } = await import('./approvalActivityLog.js');
        await recordApprovalActivity({
          ticketId: sourceId, type: 'approval_cancelled', performedBy: actor?.name || actor?.email || 'Ticket Pulse',
          details: { via: 'merge', cancelled: cancelled.count, mergedInto: tgtRef, mergedIntoTicketId: targetId },
        });
      }
    } catch (err) {
      logger.warn(`Merge approval reconciliation failed (non-fatal): ${err.message}`);
    }

    // 3c. Files follow the conversation (QA 11-09 #5): each one lands on the
    //     copy of the message it came with; files of the opening e-mail on the
    //     copied opening e-mail; anything else on the ticket itself.
    let attachmentsCopied = 0;
    let carryRan = false;
    let carryFailed = 0;
    try {
      const { carryAttachments } = await import('./attachmentCarryService.js');
      const copies = await prisma.ticketThreadEntry.findMany({
        where: { ticketId: targetId, externalEntryId: { startsWith: `merged:${sourceId}:` } },
        select: { id: true, externalEntryId: true },
      });
      const entryByKey = new Map((copies || []).map((c) => [c.externalEntryId, c.id]));
      const openingId = entries.find((e) => e.eventType === 'original_email')?.id;
      const descriptionEntry = entryByKey.get(`merged:${sourceId}:description`)
        ?? (openingId ? entryByKey.get(`merged:${sourceId}:${openingId}`) : undefined)
        ?? null;
      const carried = await carryAttachments({
        workspaceId,
        fromTicketId: sourceId,
        toTicketId: targetId,
        entryFor: (a) => (a.threadEntryId ? (entryByKey.get(`merged:${sourceId}:${a.threadEntryId}`) ?? null) : descriptionEntry),
        uploadedBy: actor?.email || null,
      });
      attachmentsCopied = carried.copied.length;
      carryRan = carried.ran;
      carryFailed = carried.failed;
    } catch (err) {
      logger.warn(`Merge attachment copy failed for ${srcRef} (non-fatal): ${err.message}`);
    }

    // 4. System note on the target describing what arrived.
    const attachmentTotal = await prisma.ticketAttachment.count({ where: { ticketId: sourceId } });
    // What stays only on the source: everything when no copy could be tried,
    // else the files that failed to copy.
    const attachmentCount = carryRan ? carryFailed : attachmentTotal;
    const { default: ticketService } = await import('./ticketService.js');
    const sweptBits = [
      swept.tasks ? `${swept.tasks} open task${swept.tasks === 1 ? '' : 's'}` : null,
      swept.children ? `${swept.children} child ticket${swept.children === 1 ? '' : 's'}` : null,
    ].filter(Boolean);
    // The note says what happened; the content itself arrived above as full
    // messages (the opening e-mail first), each marked "Merged from …".
    const note = mergeNoteContent({
      srcRef,
      sourceId,
      subject: source.subject,
      copied,
      descriptionCopied,
      sweptBits,
      approvals: swept.approvals,
      attachmentCount,
      attachmentsCopied,
      actorLabel,
    });
    await ticketService.addPrivateNote(targetId, workspaceId, note, actor)
      .catch((err) => logger.warn(`Merge target note failed (non-fatal): ${err.message}`));

    // 5. Optional requester notification BEFORE closing. addReply routes a
    //    public reply through FreshService for an FS-born source (which emails
    //    the requester), and through the TP mirror for a TP-born source.
    let requesterNotified = false;
    if (notifyRequester) {
      try {
        await ticketService.addReply(sourceId, workspaceId, {
          bodyText: `Your ticket has been consolidated into ${tgtRef} ("${target.subject || ''}"). All further updates will come from that ticket.`,
        }, actor);
        requesterNotified = true;
      } catch (err) {
        logger.warn(`Merge requester notification failed (non-fatal): ${err.message}`);
      }
    }

    // 6. Close out the source. addPrivateNote routes to FreshService for an
    //    FS-born source, so the pointer note lands on the FS ticket too.
    // Was `.catch(() => null)` — a merge note that failed to write left no
    // trace anywhere, which is exactly the shape of QA 09-09 #5 ("I don't see
    // any private notes about the merging"). Still non-fatal (the merge itself
    // has already happened), but it must be visible in the logs.
    await ticketService.addPrivateNote(sourceId, workspaceId, {
      bodyText: `Merged into ${tgtRef} by ${actorLabel}. The conversation continues there.`,
    }, actor).catch((err) => logger.warn(`Merge source note failed for ${srcRef} (non-fatal): ${err.message}`));
    let sourceClosed = false;
    if (!['Resolved', 'Closed'].includes(source.status)) {
      if (source.origin === 'ticketpulse') {
        // A merged ticket IS a duplicate: say so, so a Security-category source
        // (which demands a reason) closes instead of failing the merge with
        // 400 resolution_reason_required after the thread was already copied
        // (Simorgh smoke test, 19 Sep 2026). The caller may override.
        await ticketService.changeStatus(sourceId, workspaceId, 'Closed', actor, {
          resolutionReason: resolutionReason || 'duplicate',
          resolutionNote: resolutionNote || `Merged into ${tgtRef}`,
        });
        sourceClosed = true;
      } else {
        // FS-born source (QA 07-16 #5): close it in FreshService via the
        // origin-aware writeback path (interactive client + FS status map).
        try {
          await ticketService.updateFsTicket(sourceId, workspaceId, { status: 'Closed' }, actor);
          sourceClosed = true;
        } catch (err) {
          logger.warn(`Merge could not close FS-born source ${srcRef} in FreshService (non-fatal): ${err.message}`);
        }
      }
    }

    // 7. Audit both sides.
    const details = {
      sourceId,
      targetId,
      srcRef,
      tgtRef,
      sourceSubject: source.subject || null,
      targetSubject: target.subject || null,
      copied,
      descriptionCopied,
      attachmentsLeft: attachmentCount,
      attachmentsCopied,
      sourceClosed,
      requesterNotified,
      swept,
      actorKind: actorKindOf(actor),
      actorEmail: actor?.email || null,
      actorName: actor?.name || null,
    };
    await Promise.all([
      ticketActivityRepository.create({ ticketId: sourceId, activityType: 'merged_into', performedBy: actor?.email || 'system', details }),
      ticketActivityRepository.create({ ticketId: targetId, activityType: 'merged_from', performedBy: actor?.email || 'system', details }),
    ]).catch(() => null);

    // Perf Phase 2D: the merged-away ticket closes and gains a merged_into
    // link, which shows in other tickets' related lists too — drop them all
    // (merges are rare; mergeMany comes through here once per ticket).
    invalidateRelatedTicketsCache(null);
    logger.info(`Merged ticket ${srcRef} -> ${tgtRef} (${copied} entries copied)`);
    import('./webhookDispatchService.js')
      .then(({ dispatchWebhookEvent }) => dispatchWebhookEvent(workspaceId, 'ticket.merged', {
        workspaceId, ticket: ticketRef({ ...source, status: sourceClosed ? 'Closed' : source.status }), mergedInto: ticketRef(target), copied, swept, actor: actorRef(actor),
      }))
      .catch((err) => logger.warn(`ticket.merged webhook skipped (non-fatal): ${err.message}`));
    return { merged: true, sourceId, targetId, copied, sourceClosed, requesterNotified, swept, targetRef: tgtRef };
  }

  /**
   * Multi-merge (QA 07-13 #1): merge several tickets into one chosen primary
   * in a single confirmed action. Validates the whole batch up front, then
   * runs the proven single merges sequentially (idempotent provenance stamps
   * make a retry after a mid-batch failure safe). The primary must be an
   * open/pending TP-born ticket — it's about to carry the live conversation.
   */
  async mergeMany(primaryId, workspaceId, { ticketIds, notifyRequester = false, resolutionReason = null, resolutionNote = null }, actor) {
    const primary = await prisma.ticket.findFirst({ where: { id: Number(primaryId), workspaceId } });
    if (!primary) throw new NotFoundError('Primary ticket not found');
    if (primary.origin !== 'ticketpulse') {
      throw new ValidationError('The primary must be a Ticket Pulse–born ticket (FreshService owns FS-born conversations — merge those in FreshService)');
    }
    if (!['Open', 'Pending'].includes(primary.status)) {
      throw new ValidationError('The primary ticket must be Open or Pending');
    }

    const ids = [...new Set((ticketIds || []).map(Number).filter((n) => Number.isFinite(n) && n !== primary.id))];
    if (!ids.length) throw new ValidationError('Pick at least one ticket to merge');
    if (ids.length > 20) throw new ValidationError('Merge at most 20 tickets at once');
    const sources = await prisma.ticket.findMany({ where: { id: { in: ids }, workspaceId } });
    if (sources.length !== ids.length) throw new NotFoundError('One or more selected tickets were not found in this workspace');
    for (const s of sources) {
      if (['Deleted', 'Spam'].includes(s.status)) {
        throw new ValidationError(`${ticketDisplayRef(s)} is ${s.status} and cannot be merged`);
      }
    }

    const merged = [];
    const failed = [];
    // Oldest first so the primary's copied thread interleaves naturally.
    sources.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
    for (const s of sources) {
      try {
        const result = await this.merge(s.id, workspaceId, { targetTicketId: primary.id, notifyRequester, resolutionReason, resolutionNote }, actor);
        merged.push({ id: s.id, ref: ticketDisplayRef(s), copied: result.copied });
      } catch (err) {
        failed.push({ id: s.id, ref: ticketDisplayRef(s), error: err.message });
        logger.warn(`Multi-merge: ${ticketDisplayRef(s)} -> ${ticketDisplayRef(primary)} failed: ${err.message}`);
      }
    }
    return {
      primaryId: primary.id,
      primaryRef: ticketDisplayRef(primary),
      merged,
      failed,
      messagesCopied: merged.reduce((n, m) => n + (m.copied || 0), 0),
    };
  }

  /** The target this ticket was merged into, if any (for the detail banner). */
  async mergedInto(ticketId, workspaceId) {
    const link = await prisma.ticketLink.findFirst({
      where: { workspaceId, ticketId, kind: 'merged_into' },
      include: { relatedTicket: { select: { id: true, subject: true, status: true, origin: true, nativeNumber: true, freshserviceTicketId: true } } },
    });
    if (!link) return null;
    return { ...link.relatedTicket, displayRef: ticketDisplayRef(link.relatedTicket) };
  }
}

const ticketMergeService = new TicketMergeService();
export default ticketMergeService;
