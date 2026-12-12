-- Mail thread gaps (12 Dec 2026): held mail of an Outlook conversation that was filed on a ticket.
-- mailConversationService.conversationHeldSql reads exactly this expression.
-- Additive. One CONCURRENTLY statement per file (CONCURRENTLY cannot run inside a
-- transaction); applied to production by hand before merge, then recorded.
-- Prisma 5 cannot express an expression index, so schema.prisma does not declare it:
-- NEVER accept a `prisma migrate diff` that proposes dropping it.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "mailbox_held_messages_conversation_idx" ON "mailbox_held_messages" ((email_payload->>'conversationId')) WHERE (email_payload->>'conversationId') IS NOT NULL;
