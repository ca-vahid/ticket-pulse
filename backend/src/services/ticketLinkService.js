import prisma from './prisma.js';
import logger from '../utils/logger.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { ticketDisplayRef } from '../utils/ticketOrigin.js';
import { actorKindOf } from '../utils/actorKind.js';
import ticketActivityRepository from './ticketActivityRepository.js';
import { ticketRef, actorRef } from './relationWebhookPayload.js';
import { fsGate } from './fsModeService.js';
// Perf Phase 2D: a relation change changes both tickets' related-tickets answer.
import { invalidateRelatedTicketsCache } from './relatedTicketsCache.js';

// User-linkable kinds via the generic link() path. parent_of is deliberately
// EXCLUDED: it carries invariants (single parent, no cycles, coordinator-only)
// that only setParent() enforces, so it must be created via the /parent route.
// merged_into is created solely by ticketMergeService.
const LINK_KINDS = ['duplicate_of', 'related_to'];
// Kinds the generic unlink() refuses to touch — they have dedicated lifecycles
// (removeParent) or are immutable audit pointers (merged_into).
const PROTECTED_LINK_KINDS = new Set(['parent_of', 'merged_into', 'cleared_by']);
// The inverse label shown on the other ticket. merged_into links are created
// by ticketMergeService (not user-linkable directly).
const INVERSE_LABEL = { duplicate_of: 'has duplicate', related_to: 'related to', parent_of: 'child of', merged_into: 'merged from', cleared_by: 'clears' };

/**
 * Explicit ticket relationships: duplicate_of / related_to / parent_of.
 * "Mark as duplicate" also resolves the source ticket with an audit note —
 * an honest lightweight merge (the conversation stays on the target).
 */
/**
 * History vocabulary for relations (Simorgh ask 4, 19 Sep 2026). Link and parent
 * changes used to write NOTHING, so `GET /api/v1/tickets/{id}/activities` was
 * not a complete audit and an integration could not tell who re-parented a
 * ticket. Each change writes one row on EACH ticket, from that ticket's side:
 *
 *   parent_set / parent_removed      on the child   (other = the parent)
 *   child_added / child_removed      on the parent  (other = the child)
 *   linked / unlinked                on both        (kind, direction out|in)
 *
 * details: { kind, direction, otherTicketId, otherRef, actorKind, actorEmail }.
 * Merge and split write their own rows (merged_into / merged_from, split_*).
 */
export const RELATION_ACTIVITY_TYPES = Object.freeze([
  'parent_set', 'parent_removed', 'child_added', 'child_removed', 'linked', 'unlinked',
]);

class TicketLinkService {
  /** Best-effort: a history write must never undo or fail the relation itself. */
  async _recordRelation(pairs, actor, extra = {}) {
    const now = new Date();
    await Promise.all(pairs.map(([activityType, ticket, other, direction]) => Promise.resolve()
      .then(() => ticketActivityRepository.create({
        ticketId: ticket.id,
        activityType,
        performedBy: actor?.name || actor?.email || 'Ticket Pulse',
        performedAt: now,
        details: {
          source: 'ticketpulse_native',
          actorEmail: actor?.email || null,
          actorKind: actorKindOf(actor),
          otherTicketId: other.id,
          otherRef: ticketDisplayRef(other),
          ...(direction ? { direction } : {}),
          ...extra,
        },
      }))
      .catch((err) => logger.warn(`Relation history write failed for ticket ${ticket.id} (non-fatal): ${err.message}`))));
  }

  /** Relation webhooks (Simorgh ask 3). Never throws. */
  _emitRelation(workspaceId, eventType, payload) {
    import('./webhookDispatchService.js')
      .then(({ dispatchWebhookEvent }) => dispatchWebhookEvent(workspaceId, eventType, { workspaceId, ...payload }))
      .catch((err) => logger.warn(`Relation webhook ${eventType} skipped (non-fatal): ${err.message}`));
  }

  async listForTicket(ticketId, workspaceId) {
    const [from, to] = await Promise.all([
      prisma.ticketLink.findMany({
        where: { ticketId, workspaceId },
        include: { relatedTicket: { select: { id: true, subject: true, status: true, origin: true, nativeNumber: true, freshserviceTicketId: true } } },
      }),
      prisma.ticketLink.findMany({
        where: { relatedTicketId: ticketId, workspaceId },
        include: { ticket: { select: { id: true, subject: true, status: true, origin: true, nativeNumber: true, freshserviceTicketId: true } } },
      }),
    ]);
    return [
      ...from.map((l) => ({
        id: l.id, kind: l.kind, direction: 'out',
        other: { ...l.relatedTicket, displayRef: ticketDisplayRef(l.relatedTicket) },
      })),
      ...to.map((l) => ({
        id: l.id, kind: l.kind, direction: 'in', label: INVERSE_LABEL[l.kind] || l.kind,
        other: { ...l.ticket, displayRef: ticketDisplayRef(l.ticket) },
      })),
    ];
  }

  async link(ticketId, workspaceId, { relatedTicketId, kind }, actor) {
    if (!LINK_KINDS.includes(kind)) throw new ValidationError(`Link kind must be one of: ${LINK_KINDS.join(', ')}`);
    const relatedId = Number(relatedTicketId);
    if (!Number.isFinite(relatedId) || relatedId === ticketId) throw new ValidationError('Pick a different ticket to link');
    const [ticket, related] = await Promise.all([
      prisma.ticket.findFirst({ where: { id: ticketId, workspaceId } }),
      prisma.ticket.findFirst({ where: { id: relatedId, workspaceId } }),
    ]);
    if (!ticket) throw new NotFoundError('This ticket no longer exists in the workspace');
    if (!related) throw new NotFoundError(`Ticket ${relatedId} was not found in this workspace — link by its TP-#### or #FS number`);

    const already = await Promise.resolve()
      .then(() => prisma.ticketLink.findUnique({ where: { ticketId_relatedTicketId_kind: { ticketId, relatedTicketId: relatedId, kind } } }))
      .catch(() => null);
    const linkRow = await prisma.ticketLink.upsert({
      where: { ticketId_relatedTicketId_kind: { ticketId, relatedTicketId: relatedId, kind } },
      update: {},
      create: { workspaceId, ticketId, relatedTicketId: relatedId, kind, createdBy: actor?.email || null },
    });
    invalidateRelatedTicketsCache(ticketId, relatedId);
    logger.info(`Ticket link: ${ticketDisplayRef(ticket)} ${kind} ${ticketDisplayRef(related)}`);
    // An upsert that found the link already there changed nothing — no row.
    if (!already) {
      await this._recordRelation([['linked', ticket, related, 'out'], ['linked', related, ticket, 'in']], actor, { kind, linkId: linkRow.id });
      this._emitRelation(workspaceId, 'ticket.linked', { action: 'linked', kind, linkId: linkRow.id, ticket: ticketRef(ticket), related: ticketRef(related), actor: actorRef(actor) });
    }
    return linkRow;
  }

  async unlink(ticketId, workspaceId, linkId, actor = null) {
    const link = await prisma.ticketLink.findFirst({
      where: { id: Number(linkId), workspaceId, OR: [{ ticketId }, { relatedTicketId: ticketId }] },
    });
    if (!link) throw new NotFoundError('Link not found');
    if (PROTECTED_LINK_KINDS.has(link.kind)) {
      // Deleting a parent_of link here would bypass removeParent's FS pointer
      // cleanup; deleting merged_into would erase the audit trail AND re-enable
      // the reverse merge the circular guard blocks. Route through the proper path.
      throw new ValidationError(
        link.kind === 'parent_of'
          ? 'Use “remove parent” to unlink a parent/child relationship'
          : 'A merge record cannot be unlinked',
      );
    }
    await prisma.ticketLink.delete({ where: { id: link.id } });
    invalidateRelatedTicketsCache(link.ticketId, link.relatedTicketId);
    const sides = (await Promise.resolve()
      .then(() => prisma.ticket.findMany({
        where: { workspaceId, id: { in: [link.ticketId, link.relatedTicketId] } },
        select: { id: true, origin: true, nativeNumber: true, freshserviceTicketId: true },
      }))
      .catch(() => [])) || [];
    const from = sides.find((t) => t.id === link.ticketId);
    const to = sides.find((t) => t.id === link.relatedTicketId);
    if (from && to) {
      await this._recordRelation([['unlinked', from, to, 'out'], ['unlinked', to, from, 'in']], actor, { kind: link.kind, linkId: link.id });
      this._emitRelation(workspaceId, 'ticket.linked', { action: 'unlinked', kind: link.kind, linkId: link.id, ticket: ticketRef(from), related: ticketRef(to), actor: actorRef(actor) });
    }
    return { deleted: true };
  }

  /**
   * Mark THIS ticket as a duplicate of the target: link + resolve the source
   * with an audit trail. TP-born sources resolve through the normal status
   * path (mirror + events); FS-born sources only get the link (FreshService
   * owns their status).
   */
  async markDuplicate(ticketId, workspaceId, targetTicketId, actor) {
    const link = await this.link(ticketId, workspaceId, { relatedTicketId: targetTicketId, kind: 'duplicate_of' }, actor);
    const ticket = await prisma.ticket.findFirst({ where: { id: ticketId, workspaceId } });
    const target = await prisma.ticket.findFirst({ where: { id: Number(targetTicketId), workspaceId } });

    let resolved = false;
    if (ticket.origin === 'ticketpulse' && !['Resolved', 'Closed'].includes(ticket.status)) {
      const { default: ticketService } = await import('./ticketService.js');
      await ticketService.addPrivateNote(ticketId, workspaceId, {
        bodyText: `Marked as a duplicate of ${ticketDisplayRef(target)} by ${actor?.name || actor?.email || 'an agent'}. The conversation continues there.`,
      }, actor);
      await ticketService.changeStatus(ticketId, workspaceId, 'Resolved', actor, { resolutionReason: 'duplicate', resolutionNote: `Duplicate of ${ticketDisplayRef(target)}` });
      resolved = true;
    }
    return { link, resolved };
  }

  /**
   * "Not a duplicate" (QA 09-09 #1) — undo a duplicate dismissal.
   *
   * Removing the link on its own was never enough: the guard also resolves
   * TP-born copies and records a `duplicate_dismissed` run, so the ticket
   * stayed out of the review queue and nobody saw it again. Kirsten found five
   * Instacart invoices that way. This reverses all three parts, so the ticket
   * comes back as ordinary work.
   *
   * Deliberately does NOT re-run the AI: the human has just said the machine
   * was wrong, so the ticket returns to the queue for a person to triage.
   */
  async notDuplicate(ticketId, workspaceId, actor) {
    const links = await prisma.ticketLink.findMany({
      where: { workspaceId, ticketId, kind: 'duplicate_of' },
      include: { relatedTicket: { select: { id: true, subject: true, origin: true, nativeNumber: true, freshserviceTicketId: true } } },
    });

    const ticket = await prisma.ticket.findFirst({ where: { id: ticketId, workspaceId } });
    if (!ticket) throw new NotFoundError(`Ticket ${ticketId} not found in this workspace`);

    for (const link of links) {
      await prisma.ticketLink.delete({ where: { id: link.id } }).catch(() => {});
    }
    invalidateRelatedTicketsCache(ticketId, links.map((l) => l.relatedTicketId));

    // Mark the guard's run as reverted so the review queue stops reporting it
    // as a dismissal and the accuracy numbers stay honest.
    const reverted = await prisma.assignmentPipelineRun.updateMany({
      where: { ticketId, workspaceId, decision: 'duplicate_dismissed' },
      data: { decision: 'duplicate_reverted', decidedAt: new Date(), decidedByEmail: actor?.email || null },
    });

    // Reopen a TP-born copy the guard resolved. FS-born keeps its FS status —
    // FreshService owns that field.
    let reopened = false;
    const { default: ticketService } = await import('./ticketService.js');
    if (ticket.origin === 'ticketpulse' && ['Resolved', 'Closed'].includes(ticket.status)) {
      await ticketService.changeStatus(ticketId, workspaceId, 'Open', actor);
      reopened = true;
    }

    const refs = links.map((l) => ticketDisplayRef(l.relatedTicket)).join(', ');
    await ticketService.addPrivateNote(ticketId, workspaceId, {
      bodyText: `Not a duplicate${refs ? ` of ${refs}` : ''} — reopened by ${actor?.name || actor?.email || 'an agent'} and returned to the queue.`,
    }, actor, [], { systemNote: true }).catch(() => {});

    return { unlinked: links.length, reverted: reverted.count, reopened };
  }

  // ---- Parent / child (QA 07-16 #4, Option A) --------------------------
  // Convention: a `parent_of` link is stored as { ticketId: parent,
  // relatedTicketId: child }. Children are real, independently-assigned
  // tickets; the relationship is Ticket-Pulse-authoritative and mirrored to
  // FreshService as a cosmetic pointer note (FS has no writable parent field).

  /**
   * The three facts an integration needs to keep a stored reference resolvable
   * (Simorgh ask 6): where this ticket was MERGED, what its parent is, and how
   * many children it has. Cheap — three indexed lookups, no thread.
   */
  async relationsSummary(ticketId, workspaceId) {
    const pick = { id: true, status: true, origin: true, nativeNumber: true, freshserviceTicketId: true };
    const [mergedLink, parentLink, childCount] = await Promise.all([
      prisma.ticketLink.findFirst({ where: { workspaceId, ticketId, kind: 'merged_into' }, orderBy: { id: 'desc' }, include: { relatedTicket: { select: pick } } }),
      prisma.ticketLink.findFirst({ where: { workspaceId, relatedTicketId: ticketId, kind: 'parent_of' }, include: { ticket: { select: pick } } }),
      prisma.ticketLink.count({ where: { workspaceId, ticketId, kind: 'parent_of' } }),
    ]);
    const asRef = (t) => (t ? { id: t.id, ref: ticketDisplayRef(t), status: t.status } : null);
    return { mergedInto: asRef(mergedLink?.relatedTicket), parent: asRef(parentLink?.ticket), childCount };
  }

  /** { parent: {…}|null, children: [{…}] } for the family cards. */
  async family(ticketId, workspaceId) {
    const [parentLink, childLinks] = await Promise.all([
      prisma.ticketLink.findFirst({
        where: { workspaceId, relatedTicketId: ticketId, kind: 'parent_of' },
        include: { ticket: { select: { id: true, subject: true, status: true, origin: true, nativeNumber: true, freshserviceTicketId: true, assignedTech: { select: { id: true, name: true, photoUrl: true } } } } },
      }),
      prisma.ticketLink.findMany({
        where: { workspaceId, ticketId, kind: 'parent_of' },
        include: { relatedTicket: { select: { id: true, subject: true, status: true, origin: true, nativeNumber: true, freshserviceTicketId: true, assignedTech: { select: { id: true, name: true, photoUrl: true } } } } },
        orderBy: { id: 'asc' },
      }),
    ]);
    // source: 'freshservice' marks a relationship read from FreshService
    // (fsTicketRelationService) — FreshService owns it, so the card shows it
    // without an unlink control.
    const asCard = (t, link) => ({
      id: t.id, linkId: link.id, subject: t.subject, status: t.status,
      displayRef: ticketDisplayRef(t),
      source: link.createdBy === 'freshservice' ? 'freshservice' : 'ticketpulse',
      assignee: t.assignedTech ? { id: t.assignedTech.id, name: t.assignedTech.name, photoUrl: t.assignedTech.photoUrl } : null,
    });
    return {
      parent: parentLink ? asCard(parentLink.ticket, parentLink) : null,
      children: childLinks.map((l) => asCard(l.relatedTicket, l)),
    };
  }

  /** Make `childId` a child of `parentTicketId`. Enforces one-parent-per-child
   *  and forbids cycles (a ticket can't become a child of its own descendant). */
  async setParent(childId, workspaceId, { parentTicketId }, actor) {
    const parentId = Number(parentTicketId);
    if (!Number.isFinite(parentId) || parentId === childId) throw new ValidationError('Pick a different ticket as the parent');
    const [child, parent] = await Promise.all([
      prisma.ticket.findFirst({ where: { id: childId, workspaceId } }),
      prisma.ticket.findFirst({ where: { id: parentId, workspaceId } }),
    ]);
    if (!child) throw new NotFoundError('This ticket no longer exists in the workspace');
    if (!parent) throw new NotFoundError(`Ticket ${parentId} was not found in this workspace — link by its TP-#### or #FS number`);
    for (const [label, t] of [['parent', parent], ['child', child]]) {
      if (['Deleted', 'Spam'].includes(t.status)) throw new ValidationError(`Cannot use a ${t.status.toLowerCase()} ticket as a ${label}`);
    }

    // Cycle guard: the proposed parent must not be a descendant of the child.
    if (await this._isDescendant(parentId, childId, workspaceId)) {
      throw new ValidationError('That would create a loop — the chosen parent is already a descendant of this ticket');
    }

    // One parent per child: replace any existing parent link.
    const existing = await prisma.ticketLink.findFirst({ where: { workspaceId, relatedTicketId: childId, kind: 'parent_of' } });
    if (existing && existing.ticketId !== parentId) {
      await prisma.ticketLink.delete({ where: { id: existing.id } });
      const previousParent = await Promise.resolve()
        .then(() => prisma.ticket.findFirst({ where: { id: existing.ticketId, workspaceId } }))
        .catch(() => null);
      if (previousParent) {
        await this._recordRelation([['parent_removed', child, previousParent], ['child_removed', previousParent, child]], actor, { kind: 'parent_of', replacedBy: ticketDisplayRef(parent) });
      }
    }
    await prisma.ticketLink.upsert({
      where: { ticketId_relatedTicketId_kind: { ticketId: parentId, relatedTicketId: childId, kind: 'parent_of' } },
      update: {},
      create: { workspaceId, ticketId: parentId, relatedTicketId: childId, kind: 'parent_of', createdBy: actor?.email || null },
    });
    invalidateRelatedTicketsCache(childId, parentId, existing?.ticketId ?? []);

    // Setting the same parent again is a no-op and leaves no row.
    if (!existing || existing.ticketId !== parentId) {
      await this._recordRelation([['parent_set', child, parent], ['child_added', parent, child]], actor, { kind: 'parent_of' });
      this._emitRelation(workspaceId, 'ticket.parent_changed', { action: 'parent_set', ticket: ticketRef(child), parent: ticketRef(parent), previousParentId: existing?.ticketId ?? null, actor: actorRef(actor) });
    }

    const who = actor?.name || actor?.email || 'an agent';
    await this._fsPointerNote(child, workspaceId, `Linked as a child of ${ticketDisplayRef(parent)} in Ticket Pulse by ${who}.`);
    await this._fsPointerNote(parent, workspaceId, `${ticketDisplayRef(child)} was linked as a child ticket in Ticket Pulse by ${who}.`);
    logger.info(`Parent/child: ${ticketDisplayRef(child)} is now a child of ${ticketDisplayRef(parent)}`);
    // Roll-up: a new child changes whether the parent (and the previous parent)
    // is ready to close.
    await this._recomputeRollUp(workspaceId, [parentId, existing && existing.ticketId !== parentId ? existing.ticketId : null], actor);
    return this.family(childId, workspaceId);
  }

  /** Add `childTicketId` as a child of `parentId` (the inverse entry point of
   *  setParent — used from the parent's Children card). Returns the parent's
   *  family so the card can refresh. */
  async addChild(parentId, workspaceId, { childTicketId }, actor) {
    const childId = Number(childTicketId);
    if (!Number.isFinite(childId)) throw new ValidationError('Pick a valid child ticket');
    await this.setParent(childId, workspaceId, { parentTicketId: parentId }, actor);
    return this.family(parentId, workspaceId);
  }

  async removeParent(childId, workspaceId, actor) {
    const link = await prisma.ticketLink.findFirst({ where: { workspaceId, relatedTicketId: childId, kind: 'parent_of' } });
    if (!link) throw new NotFoundError('This ticket has no parent to remove');
    if (link.createdBy === 'freshservice') {
      throw new ValidationError('This parent / child link comes from FreshService — change it in FreshService, and Ticket Pulse follows within a few minutes');
    }
    const [child, parent] = await Promise.all([
      prisma.ticket.findFirst({ where: { id: childId, workspaceId } }),
      prisma.ticket.findFirst({ where: { id: link.ticketId, workspaceId } }),
    ]);
    await prisma.ticketLink.delete({ where: { id: link.id } });
    invalidateRelatedTicketsCache(childId, link.ticketId);
    const who = actor?.name || actor?.email || 'an agent';
    if (child && parent) {
      await this._recordRelation([['parent_removed', child, parent], ['child_removed', parent, child]], actor, { kind: 'parent_of' });
      this._emitRelation(workspaceId, 'ticket.parent_changed', { action: 'parent_removed', ticket: ticketRef(child), parent: null, previousParentId: parent.id, actor: actorRef(actor) });
      await this._fsPointerNote(child, workspaceId, `Unlinked from parent ${ticketDisplayRef(parent)} in Ticket Pulse by ${who}.`);
      await this._fsPointerNote(parent, workspaceId, `${ticketDisplayRef(child)} was unlinked as a child in Ticket Pulse by ${who}.`);
    }
    await this._recomputeRollUp(workspaceId, [link.ticketId], actor);
    return { removed: true };
  }

  /** Best-effort roll-up recompute for the given parents (nulls skipped). */
  async _recomputeRollUp(workspaceId, parentIds, actor) {
    try {
      const { default: ticketRollUpService } = await import('./ticketRollUpService.js');
      for (const id of parentIds.filter(Boolean)) await ticketRollUpService.recomputeReadiness(id, workspaceId, { actor });
    } catch (err) {
      logger.warn(`Roll-up recompute after a parent change failed (non-fatal): ${err.message}`);
    }
  }

  /** True if `candidateId` sits anywhere under `rootId` in the parent tree. */
  async _isDescendant(candidateId, rootId, workspaceId, seen = new Set()) {
    if (candidateId === rootId) return true;
    if (seen.has(candidateId)) return false;
    seen.add(candidateId);
    const parentLink = await prisma.ticketLink.findFirst({ where: { workspaceId, relatedTicketId: candidateId, kind: 'parent_of' }, select: { ticketId: true } });
    if (!parentLink) return false;
    return this._isDescendant(parentLink.ticketId, rootId, workspaceId, seen);
  }

  /** Drop a cosmetic note on a ticket's FreshService copy (both origins that
   *  have an FS id), so the relationship is visible in FreshService even though
   *  FS has no native parent/child field to write. Best-effort. */
  async _fsPointerNote(ticket, workspaceId, text) {
    if (!ticket?.freshserviceTicketId) return;
    // FreshService switch: never on an adopted ticket's old FS ticket (a
    // tombstone), and nothing at all for an Off workspace.
    if (ticket.mirrorState === 'adopted') return;
    if (!(await fsGate(workspaceId, 'relations'))) return;
    try {
      const { default: mirrorService } = await import('./mirrorService.js');
      const client = await mirrorService.getInteractiveClient(workspaceId);
      if (client) await client.addPrivateNote(Number(ticket.freshserviceTicketId), text);
    } catch (err) {
      logger.warn(`Parent/child FS pointer note failed (non-fatal): ${err.message}`);
    }
  }
}

const ticketLinkService = new TicketLinkService();
export default ticketLinkService;
