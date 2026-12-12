-- Mail thread gaps (12 Dec 2026): find the tickets an Outlook conversation lives on.
-- mailConversationService.conversationEntriesSql reads exactly this expression.
-- Additive. One CONCURRENTLY statement per file (CONCURRENTLY cannot run inside a
-- transaction); applied to production by hand before merge, then recorded.
-- Prisma 5 cannot express an expression index, so schema.prisma does not declare it:
-- NEVER accept a `prisma migrate diff` that proposes dropping it.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "ticket_thread_entries_mail_conversation_idx" ON "ticket_thread_entries" ((raw_payload #>> '{mailThread,conversationId}')) WHERE (raw_payload #>> '{mailThread,conversationId}') IS NOT NULL;
