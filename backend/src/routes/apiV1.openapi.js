/**
 * OpenAPI 3.1 spec for the public API — the source of truth for the docs page,
 * and consumable by client/SDK generators. Self-contained (no external refs).
 */

const T = {
  Problem: {
    type: 'object',
    description: 'RFC 9457 problem+json error.',
    properties: {
      type: { type: 'string' }, title: { type: 'string' }, status: { type: 'integer' },
      code: { type: 'string' }, detail: { type: 'string' }, instance: { type: 'string' },
      request_id: { type: 'string' }, errors: { type: 'array', items: { type: 'object' } },
    },
    example: { type: 'https://…/errors/insufficient_scope', title: 'Forbidden', status: 403, code: 'insufficient_scope', detail: "This key is missing the 'tickets:write' scope", request_id: 'req_abc' },
  },
  Pagination: {
    type: 'object',
    properties: {
      next_cursor: { type: 'string', nullable: true, description: 'Opaque cursor for the next page (cursor mode).' },
      limit: { type: 'integer' }, page: { type: 'integer' }, page_size: { type: 'integer' }, total: { type: 'integer' },
    },
  },
  Ticket: {
    type: 'object',
    properties: {
      id: { type: 'integer' }, ref: { type: 'string', example: 'TP-1042' },
      url: { type: 'string', nullable: true, description: 'The ticket in the Ticket Pulse app, for people.' },
      description: { type: 'string', nullable: true, description: 'GET /tickets/{id} only: the opening message as plain text (always: a stored value that holds HTML tags is converted). Plain-text fields carry decoded characters; escape them before putting them in HTML. A picture copied from FreshService reads [Image: picture-N.png]: that file is in GET /tickets/{id}/attachments (same fileName) and downloads from GET /tickets/{id}/attachments/{attachmentId}, subject to the private-note filter.' },
      matchedIn: { type: 'string', enum: ['subject', 'description', 'conversations'], description: 'GET /search/tickets with `in` only: where the best match was.' },
      snippet: { type: 'string', nullable: true, description: 'GET /search/tickets with `in` only: about 300 characters of the description around the first query word. Plain-text fields carry decoded characters; escape them before putting them in HTML.' },
      externalRef: {
        type: 'string', nullable: true, maxLength: 200, example: 'sp-projectrequests-1260',
        description: 'The caller’s stable per-RECORD key (set at creation or once via PATCH). A later POST /tickets carrying the same externalRef UPDATES this ticket (200, resubmitted:true) instead of creating a duplicate. null when the ticket was created without one.',
      },
      formerRef: {
        type: 'string', nullable: true, example: '#900001',
        description: 'Set on tickets adopted from FreshService; the ticket’s previous reference. null on every other ticket. Lifecycle webhook payloads carry it too (`ticket.formerRef`).',
      },
      origin: { type: 'string', enum: ['ticketpulse', 'freshservice'] },
      subject: { type: 'string' }, status: { type: 'string' }, priority: { type: 'integer', enum: [1, 2, 3, 4] },
      type: { type: 'string', nullable: true },
      requester: { type: 'object', nullable: true, properties: { id: { type: 'integer' }, name: { type: 'string' }, email: { type: 'string' } } },
      assignee: { type: 'object', nullable: true, properties: { id: { type: 'integer' }, name: { type: 'string' }, email: { type: 'string', nullable: true } } },
      source: { type: 'integer', nullable: true, description: 'Arrival channel code; GET /meta → sources lists the labels (105 = Office Check-in).' },
      dueBy: { type: 'string', format: 'date-time', nullable: true, description: 'The due date as stored. Echoes what a trusted-intake caller sent on create/PATCH, or the SLA clock’s date.' },
      dueBySetBy: { type: 'string', nullable: true, enum: ['manual', 'sla', null], description: 'manual = a person or a trusted integration set it (never overwritten by the SLA clock); sla = the workspace SLA policy.' },
      firstAutomatedReplyAt: { type: 'string', format: 'date-time', nullable: true, description: 'When automation (an auto-sent Auto-help answer) first answered the requester. Separate from the first agent response, which only a person’s reply sets; null until then.' },
      occurrenceCount: { type: 'integer', description: 'How often the monitoring alert behind this ticket fired (POST /alert-occurrences). 0 = not an alert ticket.' },
      lastOccurrenceAt: { type: 'string', format: 'date-time', nullable: true },
      lastOccurrenceSummary: { type: 'string', nullable: true, maxLength: 300, description: 'The caller’s one-line “why” for the latest occurrence (POST /alert-occurrences `summary`). Kept when a later occurrence sends none.' },
      parked: { type: 'object', nullable: true, description: 'Set while the ticket is parked: waiting on purpose until a date. The ticket is Pending (FreshService sees Pending) and wakes back to Open on `until`; a requester reply or any status change ends it early. Filter the list with ?parked=any|none|until_date|waiting_on|eta|waking7.', properties: { kind: { type: 'string', enum: ['until_date', 'waiting_on', 'eta'] }, until: { type: 'string', format: 'date-time' } } },
      group: { type: 'object', nullable: true, description: 'FreshService group placement (origin:\'freshservice\' in GET /groups). null when the ticket sits in an internal group instead.' },
      internalGroup: {
        type: 'object', nullable: true,
        properties: { id: { type: 'integer' }, name: { type: 'string' } },
        description: 'Internal (Ticket Pulse–native) group placement. `id` matches GET /groups `id` for origin:\'local\' rows and the `internalGroupId` write field.',
        example: { id: 3458, name: 'Project Accounting' },
      },
      category: { type: 'string', nullable: true }, subcategory: { type: 'string', nullable: true },
      tags: { type: 'array', items: { type: 'string' } },
      rejections: { type: 'integer', description: 'Times the ticket bounced back from an assignee' },
      categoryReviewNeeded: { type: 'boolean', description: 'AI flagged the category as a weak fit' },
      isNoise: { type: 'boolean' },
      assignedBy: { type: 'string', nullable: true },
      customFields: {
        type: 'object',
        additionalProperties: true,
        description: 'Workspace custom-field values keyed by definition key (snake_case). {} when none are set. See GET /custom-fields for this workspace’s definitions.',
        example: { client_name: 'ACME Inc', share_point_item_link: 'https://…/DispForm.aspx?ID=1260' },
      },
      ccEmails: {
        type: 'array', items: { type: 'string', format: 'email' },
        description: 'Additional requesters ("Also for") — carbon copies stored on the ticket. Every reply to the requester reaches them; requester-facing lifecycle mails (created/status/resolved) do too when the workspace’s "Also notify additional requesters" toggle is on. [] when none.',
        example: ['manager@example.com', 'assistant@example.com'],
      },
      createdAt: { type: 'string', format: 'date-time' }, updatedAt: { type: 'string', format: 'date-time' },
      resolvedAt: { type: 'string', format: 'date-time', nullable: true },
      resolvedByKind: {
        type: 'string', nullable: true,
        description: 'Who or what resolved/closed the ticket (for example "human", "workflow", "auto_help", "freshservice"; new values may be added). "handover" (4.4.30, additive) means it was handed over to another team (forwarded and closed); treat it like any non-"human" value. Also in the ticket.status_changed webhook (data.ticket.resolvedByKind, extra.resolvedByKind). ticket.handed_over is a Mail Workflows trigger only, not a webhook event.',
      },
    },
  },
  ThreadEntry: {
    type: 'object',
    properties: {
      id: { type: 'integer' }, type: { type: 'string' }, author: { type: 'string' },
      authorType: { type: 'string', nullable: true }, isPrivate: { type: 'boolean' },
      body: { type: 'string', description: 'Plain text (always: a stored value that holds HTML tags is converted). Plain-text fields carry decoded characters; escape them before putting them in HTML. A picture copied from FreshService reads [Image: picture-N.png]: that file is in GET /tickets/{id}/attachments (same fileName) and downloads from GET /tickets/{id}/attachments/{attachmentId}, subject to the private-note filter.' }, at: { type: 'string', format: 'date-time' },
    },
  },
  CreateTicket: {
    type: 'object', required: ['subject', 'requesterEmail'],
    properties: {
      subject: { type: 'string' }, description: { type: 'string' },
      priority: { type: 'integer', enum: [1, 2, 3, 4], default: 2 },
      requesterEmail: { type: 'string', format: 'email' }, requesterName: { type: 'string' },
      dueBy: { type: 'string', format: 'date-time', nullable: true, description: 'A due date already agreed with the requester. Trusted-intake credentials only (403 due_by_requires_trusted_intake otherwise). Stored as a manual due date — the SLA clock never overwrites it.' },
      assignedTechId: { type: 'integer', nullable: true, description: 'The agent who owns this ticket. When given, the assignment pipeline does not run.' },
      assignedTechEmail: { type: 'string', format: 'email', description: 'The owner by e-mail (the key a people sync holds); resolved to assignedTechId. An unknown or inactive address is 400 unknown_agent_email. assignedTechId wins when both are sent.' },
      runAiTriage: { type: 'boolean', default: true },
      addNote: {
        description: 'A private internal note written in the SAME call, after the changes. On a RESUBMISSION (same externalRef) it is appended to the diff note, so the flow gets one note and one event (QA 09-16: one call for a resubmitted record — reopen + fields + note — instead of PATCH followed by POST /notes). A plain string, or { body, bodyHtml?, stage?, agent? } like POST /tickets/{id}/notes. `note` is accepted as an alias.',
        oneOf: [
          { type: 'string', example: 'Power App form was resubmitted. Updated project details have been synchronized.' },
          { type: 'object', required: ['body'], properties: { body: { type: 'string' }, bodyHtml: { type: 'string' }, stage: { type: 'string' }, agent: { type: 'string' } } },
        ],
      },
      category: {
        type: 'string',
        description: 'Category BY NAME, matched case-insensitively against the workspace taxonomy (GET /categories). Unknown names 400 with the allowed values listed. A category you send is kept: AI triage does not change it. Omit to let AI triage classify; on a resubmission, omit it to keep what the team chose since.',
        example: 'Project Setup',
      },
      subcategory: {
        type: 'string',
        description: 'Subcategory BY NAME — must be a child of `category` (validated; a wrong parent 400s naming the valid children).',
        example: 'Quebec',
      },
      customFields: {
        type: 'object',
        additionalProperties: { type: ['string', 'number', 'boolean', 'null'] },
        description: 'Arbitrary structured intake metadata: an object of scalar values. Keys are normalized to snake_case; known keys validate against the workspace’s custom-field definitions; unknown keys AUTO-PROVISION a definition (type inferred, source “api”). Nothing is silently dropped — unusable entries are reported in the create response’s meta.rejectedCustomFields. Caps: ≤40 keys/request, ≤2000 chars per value, ≤200 definitions/workspace. Requires the customfields:write scope.',
        example: { clientName: 'ACME Inc', powerAppRecordId: '1260', sharePointItemLink: 'https://…/DispForm.aspx?ID=1260' },
      },
      ccEmails: {
        type: 'array', items: { type: 'string', format: 'email' },
        description: 'Additional requesters ("Also for"): addresses cc’d on the ticket. Normalized (lowercase), deduped, max 10; invalid addresses 400. They receive every reply to the requester, ride to the FreshService copy as cc_emails, and (workspace toggle) requester-facing lifecycle mails.',
        example: ['manager@example.com'],
      },
      source: {
        type: 'integer',
        description: 'Arrival-channel override (1 Email, 2 Portal, 3 Phone, 9 Walk-up, 102 MS Teams, 103 Agent). Defaults to 100 (API) — only set this when relaying a request that reached you another way.',
      },
      ticketType: {
        type: 'string',
        description: 'Ticket type by name, validated against the workspace type registry (GET /types). Omitted → workspace default. `type` is accepted as an alias.',
      },
      groupId: {
        type: 'integer',
        description: 'FreshService group placement: the `freshserviceId` of an origin:\'freshservice\' group from GET /groups (NOT its `id`). When both groupId and internalGroupId are omitted, the workspace’s default internal group — if configured — is applied automatically.',
      },
      internalGroupId: {
        type: 'integer',
        description: 'Internal (Ticket Pulse–native) group placement: the `id` of an origin:\'local\' group from GET /groups. When both groupId and internalGroupId are omitted, the workspace’s default internal group — if configured — is applied automatically.',
      },
      externalRef: {
        type: 'string', maxLength: 200, example: 'sp-projectrequests-1260',
        description: 'Your stable per-RECORD key (opaque, ≤200 chars, unique per workspace) — e.g. the SharePoint item id behind a Power Apps form: `concat(\'sp-projectrequests-\', triggerOutputs()?[\'body/ID\'])`. First POST with a ref → 201 (created, ref stored). A LATER POST with the same ref is a RESUBMISSION: the existing ticket is updated in place (description appended as a dated revision, changed fields replaced, custom fields merged, a private diff note added) and the response is 200 with top-level `resubmitted: true`. Status and assignee are never touched; a Resolved ticket is reopened (see reopenOnResubmit); a Closed ticket is left alone and a NEW ticket is created linked to it (201 + meta.priorExternalRefTicket). NOT the same as Idempotency-Key (per RUN, retry protection — same key + different body is a 422).',
      },
      reopenOnResubmit: {
        type: 'boolean', default: true,
        description: 'Resubmission only: when the matched ticket is Resolved, reopen it (default). false → leave it Resolved and create a NEW ticket linked to it instead. Closed tickets are never reopened either way.',
      },
      resubmitStrategy: {
        type: 'string', enum: ['append', 'replace'], default: 'append',
        description: 'Resubmission only: how the new description lands. `append` (default) adds a dated “— Resubmitted … —” revision block under the existing text; `replace` overwrites it (the previous text is not recoverable — the description has no history).',
      },
    },
    example: {
      subject: 'Coyote Landslide', description: 'Created from Power Automate', priority: 2,
      requesterEmail: 'jdoe@bgcengineering.ca', requesterName: 'Jane Doe',
      category: 'Project Setup', subcategory: 'Quebec',
      externalRef: 'sp-projectrequests-1260',
      customFields: { clientName: 'ACME Inc', powerAppRecordId: '1260' },
    },
  },
  UpdateTicket: {
    type: 'object',
    properties: {
      status: { type: 'string', example: 'Pending', description: 'Any label from GET /meta statuses. On a FreshService-born ticket the change is written to FreshService first and needs the client permission "may change status on FreshService tickets" (403 fs_status_write_not_enabled otherwise; 409 freshservice_rejected when FreshService refuses). Roll-up and resolution-reason rules apply to both kinds.' }, priority: { type: 'integer', enum: [1, 2, 3, 4] },
      subject: { type: 'string' }, assignedTechId: { type: 'integer', nullable: true, description: 'Reassign (null unassigns). A family parent ticket (onboarding / offboarding) stays with the Comings & Goings owner: any other value is 409 family_parent_locked.' },
      requesterEmail: { type: 'string', format: 'email', description: 'Re-point the ticket at another requester by e-mail (or requesterId). Recorded as a requester change in the ticket history; sends no e-mail. A plus-address of an unattended integration requester (continuit+bri@…) is created unattended on first use. On a FreshService-born ticket the new requester must exist in FreshService.' },
      requesterId: { type: 'integer', description: 'Ticket Pulse requester id — alternative to requesterEmail.' },
      requesterName: { type: 'string', description: 'Name used only when requesterEmail creates a new requester.' },
      assignedTechEmail: { type: 'string', format: 'email', description: 'Reassign by e-mail (resolved to assignedTechId; 400 unknown_agent_email when no active agent has it). "" unassigns.' },
      internalCategoryId: { type: 'integer' }, internalSubcategoryId: { type: 'integer' },
      groupId: { type: 'integer', nullable: true, description: 'Move to a FreshService group: the `freshserviceId` of an origin:\'freshservice\' group (GET /groups). null clears it.' },
      internalGroupId: { type: 'integer', nullable: true, description: 'Move to an internal (TP-native) group: the `id` of an origin:\'local\' group (GET /groups). null clears it. Send the other field as null when switching between group kinds.' },
      category: {
        type: 'string', nullable: true,
        description: 'Category BY NAME (same resolution as create). Explicit internalCategoryId wins when both are sent; `category: null` clears the pair.',
      },
      subcategory: { type: 'string', nullable: true, description: 'Subcategory BY NAME — must be a child of the (new) category.' },
      addNote: {
        description: 'A private internal note written in the SAME call, after the changes (QA 09-16: one call for a resubmitted record — reopen + fields + note — instead of PATCH followed by POST /notes). A plain string, or { body, bodyHtml?, stage?, agent? } like POST /tickets/{id}/notes. `note` is accepted as an alias.',
        oneOf: [
          { type: 'string', example: 'Power App form was resubmitted. Updated project details have been synchronized.' },
          { type: 'object', required: ['body'], properties: { body: { type: 'string' }, bodyHtml: { type: 'string' }, stage: { type: 'string' }, agent: { type: 'string' } } },
        ],
      },
      ccEmails: {
        type: 'array', items: { type: 'string', format: 'email' },
        description: 'Replace the "Also for" additional-requester list (normalized, deduped, max 10; invalid addresses 400). [] clears it. Ticket Pulse–born tickets only — on FreshService-born tickets the list is FreshService-owned (edit it there or through the app’s FS write-back).',
        example: ['manager@example.com', 'assistant@example.com'],
      },
      customFields: {
        type: 'object',
        additionalProperties: { type: ['string', 'number', 'boolean', 'null'] },
        description: 'Merge custom-field values (a null value clears a key). NO auto-provisioning on update — unknown keys 422 `unknown_custom_fields` listing every offender. Requires the customfields:write scope.',
      },
      externalRef: {
        type: 'string', maxLength: 200,
        description: 'SET-ONCE: attach a per-record key to a ticket created without one (so future POST /tickets resubmissions find it). Re-sending the same value is a no-op; a different existing ref → 409 `external_ref_immutable`; a ref another ticket owns → 409 `external_ref_taken`.',
      },
    },
  },
  CustomFieldDefinition: {
    type: 'object',
    properties: {
      key: { type: 'string', example: 'client_name', description: 'Stable snake_case key — what `customFields` objects are keyed by.' },
      label: { type: 'string', example: 'Client Name' },
      type: { type: 'string', enum: ['text', 'number', 'select', 'boolean', 'date'] },
      options: { type: 'array', items: { type: 'string' }, description: 'Allowed values (select type only).' },
      source: { type: 'string', enum: ['manual', 'api'], description: '“api” = auto-provisioned by ticket-create intake; “manual” = created by an admin in Settings.' },
    },
  },
  Message: {
    type: 'object', required: ['body'],
    properties: {
      body: { type: 'string', description: 'Plain text. A body carrying formatting tags (<p>, <b>, <br>, …) with no bodyHtml is read as HTML. When bodyHtml is sent too, a body carrying formatting tags is dropped and bodyHtml wins: the stored text is worked out from bodyHtml. Any known HTML tag in body counts (not only formatting ones): to send literal tags as text, escape them (&lt;b&gt;).' }, bodyHtml: { type: 'string', description: 'Optional HTML version of the message (sanitized). A plain-text body sent with it is kept as the text.' },
      stage: { type: 'string', enum: ['tier1', 'tier2', 'tier3'], nullable: true, description: 'Which stage of the calling system wrote this. Rendered into the author: "Simorgh · Tier 2 (Rostam)". Notes only.' },
      agent: { type: 'string', maxLength: 60, nullable: true, description: 'Display name of the sub-agent for that stage, e.g. "Rostam". Notes only.' },
    },
  },
  SimilarSearchOptions: {
    type: 'object',
    properties: {
      limit: { type: 'integer', minimum: 1, maximum: 20, default: 5 },
      minScore: { type: 'number', minimum: 0, maximum: 1, default: 0.5 },
      status: { type: 'array', items: { type: 'string', enum: ['open', 'pending', 'resolved', 'closed'] }, default: ['open', 'pending'], description: 'Base statuses. Resolved/closed history is large — pair it with updatedFrom.' },
      updatedFrom: { type: 'string', format: 'date-time' },
      excludeExternalRefPrefix: { type: 'string', description: 'Skip tickets whose externalRef starts with this (e.g. continuit:).' },
      requesterEmail: { type: 'string', format: 'email', description: 'Boost (+0.05) for tickets from this requester; not a filter.' },
      department: { type: 'string', description: 'Office name (e.g. Fredericton). Same office lifts the score, a different named office lowers it; not a filter.' },
    },
  },
  SimilarSearch: { allOf: [{ type: 'object', required: ['text'], properties: { text: { type: 'string', minLength: 3, maxLength: 4000 } } }, { $ref: '#/components/schemas/SimilarSearchOptions' }] },
  SimilarHit: {
    type: 'object',
    properties: {
      id: { type: 'integer' }, ref: { type: 'string', example: 'TP-1591' }, subject: { type: 'string' },
      status: { type: 'string' }, baseStatus: { type: 'string', enum: ['open', 'pending', 'resolved', 'closed'] },
      score: { type: 'number', description: 'Calibrated 0–1, comparable across calls for the same meta.scoreModel.' },
      matchedOn: { type: 'string', enum: ['semantic', 'keyword', 'both'] },
      requester: { type: 'object', nullable: true, properties: { name: { type: 'string' }, email: { type: 'string' } } },
      assignee: { type: 'object', nullable: true, properties: { name: { type: 'string' }, email: { type: 'string', nullable: true } } },
      department: { type: 'string', nullable: true }, office: { type: 'string', nullable: true },
      createdAt: { type: 'string', format: 'date-time' }, updatedAt: { type: 'string', format: 'date-time' },
      dueBy: { type: 'string', format: 'date-time', nullable: true },
      externalRef: { type: 'string', nullable: true },
      externalReferences: { type: 'array', items: { type: 'object', properties: { system: { type: 'string' }, id: { type: 'string' } } } },
      url: { type: 'string' }, snippet: { type: 'string', nullable: true, description: 'Plain-text fields carry decoded characters; escape them before putting them in HTML.' },
    },
  },
  SimilarMeta: {
    type: 'object',
    properties: {
      scoreModel: { type: 'string', example: '2026-09-23' },
      thresholds: { type: 'object', properties: { likely: { type: 'number', example: 0.7 }, possible: { type: 'number', example: 0.6 } } },
      semantic: { type: 'boolean', description: 'false = embeddings were unavailable for this call; keyword and references only.' },
      candidates: { type: 'integer' }, embedded: { type: 'integer' }, truncated: { type: 'boolean' }, tookMs: { type: 'integer' },
    },
  },
  ExternalReferenceInput: {
    type: 'object', required: ['incidentId'],
    properties: {
      system: { type: 'string', default: 'sentinel', maxLength: 50 },
      incidentId: { type: 'string', maxLength: 200, description: 'The record id in the other system (alias: externalId).' },
      incidentNumber: { type: 'string', maxLength: 50 },
      alertId: { type: 'string', maxLength: 200, description: 'When sent, the alert is recorded once per workspace — a retry with the same alert id is recognised.' },
      url: { type: 'string', format: 'uri', description: 'https only' },
      time: { type: 'string', format: 'date-time' },
    },
  },
  ExternalReference: {
    type: 'object',
    properties: {
      id: { type: 'integer' }, system: { type: 'string' }, incidentId: { type: 'string' }, incidentNumber: { type: 'string', nullable: true },
      alertId: { type: 'string', nullable: true }, url: { type: 'string', nullable: true }, time: { type: 'string', format: 'date-time', nullable: true }, addedAt: { type: 'string', format: 'date-time' },
    },
  },
  AlertOccurrence: {
    type: 'object', required: ['fingerprint', 'title', 'requesterEmail'],
    properties: {
      fingerprint: { type: 'string', minLength: 8, maxLength: 200, description: 'Stable key of the alert: detection + affected object. Stored as the ticket externalRef. Recommended: "sentinel:" + SHA-256 hex.' },
      fingerprintDisplay: { type: 'string', maxLength: 300, description: 'Readable form; stored in the custom field alert_fingerprint.' },
      title: { type: 'string', minLength: 3, maxLength: 500 },
      description: { type: 'string', maxLength: 100000, description: 'HTML (sanitised) or plain text. Used on create only.' },
      occurrenceNote: { type: 'string', maxLength: 20000, description: 'Extra HTML for the repeat/reopen note; Ticket Pulse writes the heading, count, time and incident link itself.' },
      severity: { type: 'string', enum: ['Low', 'Medium', 'High', 'Critical', 'Informational'], description: 'Maps to priority 1/2/3/4. Informational is refused (422 informational_not_ticketed).' },
      priority: { type: 'integer', enum: [1, 2, 3, 4], description: 'Overrides severity. A repeat only ever RAISES priority.' },
      reopenWithinDays: { type: 'integer', minimum: 0, maximum: 90, default: 7 },
      note: { type: 'boolean', default: true, description: 'false = a repeat occurrence only adds 1 to the count, sets last seen and records the reference: no private note. A reopen always writes its note.' },
      summary: { type: 'string', maxLength: 300, description: 'One line on why this occurrence happened (e.g. "same persistence rule, signed IT tooling on bgc2744"). Shown on the ticket and returned as occurrence.summary / lastOccurrenceSummary. Alias: lastEvidence. Over 300 characters is a 400.' },
      requesterEmail: { type: 'string', format: 'email' }, requesterName: { type: 'string' },
      category: { type: 'string' }, subcategory: { type: 'string' }, ticketType: { type: 'string' },
      groupId: { type: 'integer' }, internalGroupId: { type: 'integer' },
      tags: { type: 'array', items: { type: 'string' }, maxItems: 10, description: 'Tag names (must exist).' },
      customFields: { type: 'object', additionalProperties: true },
      reference: { $ref: '#/components/schemas/ExternalReferenceInput' },
    },
  },
  Contact: { type: 'object', properties: { id: { type: 'integer' }, name: { type: 'string' }, email: { type: 'string', nullable: true }, phone: { type: 'string', nullable: true }, department: { type: 'string', nullable: true }, jobTitle: { type: 'string', nullable: true }, location: { type: 'string', nullable: true }, unattended: { type: 'boolean' } } },
  Task: { type: 'object', properties: { id: { type: 'integer' }, title: { type: 'string' }, description: { type: 'string', nullable: true }, status: { type: 'string', enum: ['open', 'in_progress', 'done'] }, assignee: { type: 'object', nullable: true }, dueAt: { type: 'string', format: 'date-time', nullable: true } } },
  ApprovalVerdict: {
    type: 'object',
    description: 'One definitive approval answer for one ticket. `approval.isApproved` and `approval.state` are present on EVERY 200 — never conditionally absent.',
    properties: {
      ticket: {
        type: 'object',
        properties: {
          id: { type: 'integer', description: 'Internal id — the one in the deep link.' },
          ref: { type: 'string', example: 'TP-1042', description: 'Canonical display reference.' },
          reference: { type: 'string', nullable: true, description: 'The reference you sent, echoed back.' },
          type: { type: 'string', nullable: true, example: 'Service Request' },
          subject: { type: 'string', nullable: true },
          status: { type: 'string', description: 'Lifecycle status — distinct from the approval state.' },
          url: { type: 'string', description: 'Human-facing ticket page (a different host from this API).' },
          createdAt: { type: 'string', format: 'date-time' },
          updatedAt: { type: 'string', format: 'date-time' },
          externalReferences: {
            type: 'array',
            description: 'The same request in other systems. TP-born tickets are mirrored into FreshService, so most carry a FRESHSERVICE entry — either number resolves on this endpoint.',
            items: { type: 'object', properties: { system: { type: 'string', enum: ['FRESHSERVICE'] }, id: { type: 'string' } } },
          },
        },
      },
      approval: {
        type: 'object',
        properties: {
          state: {
            type: 'string',
            enum: ['NOT_REQUESTED', 'PENDING', 'INFO_REQUESTED', 'EXPIRED', 'REJECTED', 'CANCELLED', 'APPROVED'],
            description: 'The complete, stable enum. APPROVED is the ONLY value that means approved. INFO_REQUESTED = an approver asked the requester a question. EXPIRED = still pending and the emailed decision link has lapsed (a coordinator can still decide it in-app). Ticket Pulse has no delegated, automated, multi-stage or partially-approved states, so those values are never returned.',
          },
          isApproved: { type: 'boolean', description: 'The boolean to gate on. True only when state = APPROVED.' },
          source: { type: 'string', enum: ['ticketpulse', 'freshservice'], nullable: true, description: 'Which system holds the decisive approval: a Ticket Pulse approval request, or the FreshService approval on the ticket (counted since 17 Sep 2026). Null when nobody asked anywhere.' },
          freshserviceStatus: { type: 'string', nullable: true, description: 'FreshService approval_status_name as last synced (Approved, Requested, Rejected, Cancelled, Not Requested), for the operator.' },
          requirement: { type: 'string', enum: ['NOT_MODELLED'], description: 'Ticket Pulse has no per-ticket-type approval requirement — approval is a manual request against a category. NOT_REQUESTED therefore means “nobody asked”, which is not the same as “not needed”.' },
          scope: { type: 'string', enum: ['hardware', 'category', 'ticket'], description: 'hardware (no category sent — only approval categories flagged as laptop approvals, plus a FreshService approval) · category (one named category) · ticket (`category=any`).' },
          category: { type: 'string', nullable: true, example: 'New Computer Upgrade' },
          decidedAt: { type: 'string', format: 'date-time', nullable: true, description: 'When the decisive decision was made. A granted approval never expires here — apply your own age policy to this value.' },
          expiresAt: { type: 'string', format: 'date-time', nullable: true, description: 'Set only while a request is PENDING/EXPIRED (30 days from the request).' },
          approvers: {
            type: 'array',
            description: 'The decisive request group. One approval request fans out to every manager on the category and the FIRST decision wins — approval is any-of, never all-of.',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string', nullable: true }, email: { type: 'string' },
                decision: { type: 'string' }, decidedAt: { type: 'string', format: 'date-time', nullable: true },
                decidedVia: { type: 'string', nullable: true, enum: ['link', 'app', 'ticket_closed', null], description: 'ticket_closed = nobody decided: the ticket was closed while the request waited, so it ended as not needed.' },
              },
            },
          },
          requestCount: { type: 'integer', description: 'How many distinct approval requests exist in scope, ever.' },
        },
      },
      requester: { type: 'object', nullable: true, properties: { name: { type: 'string', nullable: true }, email: { type: 'string', nullable: true } } },
      asset: { type: 'object', nullable: true, description: 'The Assetron device held for (ON_HOLD) or assigned by (ASSIGNED) the approval on this ticket — the first one when the request holds several: { system: ASSETRON, assetId, reservationId, state, serialNumber, assetTag, make, model, recipient { email, name } }. null when none. Always present.' },
      assets: { type: 'array', items: { type: 'object' }, description: 'Every Assetron device of that approval request (up to 5), in item order, each shaped like `asset`. [] when none. Always present.' },
    },
  },
};

const ref = (n) => ({ $ref: `#/components/schemas/${n}` });

function op(summary, scope, { tag, body, responseRef, status = 200, list = false, meta, extraResponses, parameters } = {}) {
  const successSchema = list
    ? { type: 'object', properties: { success: { type: 'boolean' }, data: { type: 'object', properties: { items: { type: 'array', items: responseRef || {} }, pagination: { $ref: '#/components/schemas/Pagination' } } } } }
    : { type: 'object', properties: { success: { type: 'boolean' }, data: responseRef || { type: 'object' } } };
  if (meta) successSchema.properties.meta = meta;
  const responses = {
    [status]: {
      description: 'OK',
      content: { 'application/json': { schema: successSchema } },
    },
    400: { $ref: '#/components/responses/Problem' },
    401: { $ref: '#/components/responses/Problem' },
    403: { $ref: '#/components/responses/Problem' },
    404: { $ref: '#/components/responses/Problem' },
    429: { $ref: '#/components/responses/Problem' },
    ...(extraResponses || {}),
  };
  const o = { summary, tags: [tag], security: [{ apiKey: [] }], responses };
  if (scope) o['x-required-scope'] = scope;
  if (body) o.requestBody = { required: true, content: { 'application/json': { schema: body } } };
  if (parameters) o.parameters = parameters;
  return o;
}

// Custom-field list filters (Custom Fields Activation Phase 2): documented as
// templated query-param names because the real names are per-workspace
// (`cf_client_name`, `cf_amount_gte`, …). Unknown keys are ignored silently.
const CF_FILTER_PARAMETERS = [
  // Reconciliation filters (Simorgh E2).
  { name: 'reference', in: 'query', required: false, schema: { type: 'string' }, description: 'Tickets linked to one record in another system, as <system>:<id> — e.g. reference=sentinel:5f3c1a2e-… for every ticket that came from that Sentinel incident.' },
  { name: 'ids', in: 'query', required: false, schema: { type: 'string' }, description: 'Batch read: comma-separated ticket ids or TP-refs (≤ 200), e.g. ids=1601,1602 or ids=TP-1601,TP-1602.' },
  { name: 'externalRef', in: 'query', required: false, schema: { type: 'string' }, description: 'Exact match on the caller’s own key (set at create). Wins over externalRefPrefix.' },
  { name: 'sort', in: 'query', required: false, schema: { type: 'string', enum: ['createdAt', 'updatedAt', 'priority', 'status', 'subject', 'requester', 'dueBy', 'occurrences'] }, description: 'Order of the list. occurrences = most occurrences first (ties: latest occurrence). A sort pages by offset (?page=, default 1) — the cursor walks newest-first only.' },
  { name: 'dir', in: 'query', required: false, schema: { type: 'string', enum: ['asc', 'desc'], default: 'desc' } },
  { name: 'externalRefPrefix', in: 'query', required: false, schema: { type: 'string' }, description: 'Prefix match, e.g. simorgh: for “everything of mine”.' },
  { name: 'updatedFrom', in: 'query', required: false, schema: { type: 'string', format: 'date-time' }, description: 'Only tickets changed at or after this instant — a watermark for reconciliation.' },
  { name: 'updatedTo', in: 'query', required: false, schema: { type: 'string', format: 'date-time' } },
  { name: 'tag', in: 'query', required: false, schema: { type: 'string' }, description: 'Tag name; repeat or comma-separate for any-of.' },
  {
    name: 'cf_{key}',
    in: 'query',
    schema: { type: 'string' },
    description: 'Filter by a custom-field value ({key} = a definition key from GET /custom-fields). Equals for select/boolean/number fields; case-insensitive CONTAINS for text; a date-only value matches that whole day on date fields. Unknown keys are ignored.',
  },
  {
    name: 'cf_{key}_gte',
    in: 'query',
    schema: { type: 'string' },
    description: 'Lower bound (inclusive) for a number or date custom field.',
  },
  {
    name: 'cf_{key}_lte',
    in: 'query',
    schema: { type: 'string' },
    description: 'Upper bound (inclusive) for a number or date custom field. Date-only values are inclusive of that whole day.',
  },
];

// Intake-transparency meta on the create response (FR 08-05 #1): what didn't
// land, what got rejected inside customFields, and what auto-provisioned.
const CREATE_TICKET_META = {
  type: 'object',
  description: 'Intake transparency: what didn’t land and what was auto-provisioned.',
  properties: {
    ignoredFields: {
      type: 'array', items: { type: 'string' },
      description: 'Unknown TOP-LEVEL body keys that were dropped. Extra intake data belongs inside `customFields`, where it is stored and auto-provisioned.',
    },
    rejectedCustomFields: {
      type: 'array',
      items: { type: 'object', properties: { key: { type: 'string' }, reason: { type: 'string' } } },
      description: 'customFields entries that could not be stored, with a machine-readable reason (invalid_key, too_many_keys, value_too_long, definition_cap_reached, or a type-coercion message). The ticket is still created.',
    },
    provisionedCustomFields: {
      type: 'array', items: { type: 'string' },
      description: 'Keys for which a new custom-field definition was auto-provisioned (source “api”) by this request.',
    },
    // Resubmission upsert (Mega 08-31 Phase PA)
    resubmitted: {
      type: 'boolean',
      description: 'true when the request matched an existing ticket and UPDATED it (HTTP 200, top-level `resubmitted: true` too); false on a fresh create (HTTP 201).',
    },
    ticketRef: { type: 'string', nullable: true, description: 'Resubmission only: the updated ticket’s ref (TP-1042).' },
    changedFields: {
      type: 'array', items: { type: 'string' },
      description: 'Resubmission only: which fields actually changed (subject, priority, ticketType, category, groupId, internalGroupId, ccEmails, description, customFields, status). [] when the body was identical — nothing was written and no note was added.',
    },
    reopened: { type: 'boolean', description: 'Resubmission only: the ticket was Resolved and has been reopened.' },
    aiRetriage: {
      type: 'object', properties: { queued: { type: 'boolean' }, mode: { type: 'string', enum: ['classify'] } },
      description: 'Resubmission only: whether a classification-only AI pass was queued (subject/description changed AND the ticket is unassigned or AI-categorized). The full assignment pipeline never re-runs on a resubmission.',
    },
    matchedBy: {
      type: 'string', enum: ['external_ref', 'custom_field_key', 'subject_heuristic'],
      description: 'Resubmission only: how the existing ticket was found — the body’s externalRef, the workspace’s configured custom-field key (e.g. power_app_record_id), or the deprecated requester+subject heuristic.',
    },
    resubmissionAmbiguous: {
      type: 'boolean',
      description: 'Create only: the (deprecated) heuristic saw MORE THAN ONE plausible existing ticket, so a new ticket was created instead of guessing. `resubmissionCandidates` lists their refs. Send externalRef to make matching exact.',
    },
    resubmissionCandidates: { type: 'array', items: { type: 'string' } },
    priorExternalRefTicket: {
      type: 'object', nullable: true,
      properties: { id: { type: 'integer' }, ref: { type: 'string' }, status: { type: 'string' }, reason: { type: 'string', enum: ['closed', 'reopen_declined', 'freshservice_owned'] } },
      description: 'Create only: the externalRef matched a ticket that could not be updated (Closed, or reopenOnResubmit:false on a Resolved one) — this new ticket is linked related_to it and now owns the externalRef.',
    },
    linkedToTicket: { type: 'integer', nullable: true, description: 'Create only: id of the prior ticket this successor was linked to.' },
  },
};

// Worked 200 for a resubmission (Phase PA): same endpoint, same body shape,
// different status — the existing ticket was updated, not duplicated.
const RESUBMITTED_200 = {
  description: 'Resubmission: the externalRef (or the workspace’s custom-field bridge key) matched an existing ticket, which was UPDATED in place. Top-level `resubmitted: true`; `meta.changedFields` says what changed ([] = identical body, nothing written).',
  content: {
    'application/json': {
      schema: {
        type: 'object',
        properties: { success: { type: 'boolean' }, resubmitted: { type: 'boolean', enum: [true] }, data: ref('Ticket'), meta: CREATE_TICKET_META },
      },
      example: {
        success: true, resubmitted: true,
        data: { id: 501, ref: 'TP-1042', externalRef: 'sp-projectrequests-1260', subject: 'Coyote Landslide', status: 'Open', priority: 3 },
        meta: {
          resubmitted: true, ticketRef: 'TP-1042', changedFields: ['priority', 'description'], reopened: false,
          aiRetriage: { queued: false }, matchedBy: 'external_ref', ignoredFields: [], rejectedCustomFields: [], provisionedCustomFields: [],
        },
      },
    },
  },
};

// Worked 400 for a category name that doesn't resolve (docs promise the
// allowed values are listed so senders can self-correct).
const CATEGORY_VALIDATION_400 = {
  description: 'Validation error (problem+json). Unknown category/subcategory names list the allowed values.',
  content: {
    'application/problem+json': {
      schema: ref('Problem'),
      example: {
        type: 'about:blank', title: 'Validation failed', status: 400, code: 'validation_failed',
        detail: 'Unknown category "Acounts Payable" for this workspace. Allowed categories: Project Setup, Proposal Setup, Client Maintenance…',
        request_id: 'req_abc',
      },
    },
  },
};

const UNKNOWN_CUSTOM_FIELDS_422 = {
  description: 'Unknown custom-field key(s) on update (problem+json). PATCH never auto-provisions — definitions are created in Settings or at ticket creation.',
  content: {
    'application/problem+json': {
      schema: ref('Problem'),
      example: {
        type: 'about:blank', title: 'Unknown custom fields', status: 422, code: 'unknown_custom_fields',
        detail: 'Unknown custom field key(s): client_nane. Definitions are created in Settings or auto-provisioned at ticket creation — see GET /api/v1/custom-fields for this workspace\'s fields.',
        errors: [{ field: 'customFields.client_nane', code: 'unknown_field' }],
        request_id: 'req_abc',
      },
    },
  },
};

/**
 * Every `code` the API can put in a problem+json body, with its status. Kept
 * here so the docs page and the spec never drift from what the routes throw
 * (hourly review 14 Sep: 13 codes were thrown but documented nowhere).
 */
export const PROBLEM_CODES = Object.freeze([
  { code: 'invalid_request', status: 400, meaning: 'The request body or query is malformed or fails validation; `errors` lists fields where known.' },
  { code: 'validation_failed', status: 400, meaning: 'A field value is not acceptable (e.g. an unknown category name); `detail` lists the allowed values.' },
  { code: 'invalid_ticket_reference', status: 400, meaning: 'The ticket identifier is not an id, a TP-ref or a #FreshService number.' },
  { code: 'invalid_user', status: 400, meaning: 'The user reference (e.g. assignee) does not resolve.' },
  { code: 'user_required', status: 400, meaning: 'A user reference is required for this call.' },
  { code: 'invalid_window', status: 400, meaning: 'The requested time window is invalid or too wide.' },
  { code: 'resolution_reason_required', status: 400, meaning: 'Resolving or closing a Security-category ticket needs a `resolutionReason` (see GET /meta → resolutionReasons).' },
  { code: 'invalid_resolution_reason', status: 400, meaning: '`resolutionReason` is not one of the documented values.' },
  { code: 'resolution_note_required', status: 400, meaning: 'Reason `other` needs a `resolutionNote` saying what.' },
  { code: 'resolution_note_too_long', status: 400, meaning: '`resolutionNote` exceeds the maximum length.' },
  { code: 'api_key_required', status: 401, meaning: 'No credential was sent.' },
  { code: 'invalid_api_key', status: 401, meaning: 'Unknown, disabled, revoked or expired API key.' },
  { code: 'invalid_token', status: 401, meaning: 'The OAuth access token is invalid or expired, or its client is disabled.' },
  { code: 'unauthorized', status: 401, meaning: 'Authentication failed for another reason.' },
  { code: 'insufficient_scope', status: 403, meaning: 'The credential lacks a scope this call needs; `detail` names it.' },
  { code: 'ip_not_allowed', status: 403, meaning: 'The request came from an address outside the credential’s IP allowlist.' },
  { code: 'test_mode_read_only', status: 403, meaning: 'A tp_test_ key attempted a write.' },
  { code: 'read_only_role', status: 403, meaning: 'Personal key: the person’s access is read-only today, so the key reads but changes nothing.' },
  { code: 'personal_key_owner_has_no_access', status: 403, meaning: 'Personal key: the person it belongs to no longer has access to the workspace.' },
  { code: 'personal_key_not_allowed', status: 403, meaning: 'Personal key: the person’s API access was removed by an admin.' },
  { code: 'personal_key_not_allowed_here', status: 403, meaning: 'Personal key: this call is not open to personal keys (it can’t create new tickets or requesters, split tickets, add external references or record monitoring alerts).' },
  { code: 'coordinator_required', status: 403, meaning: 'Personal key of an agent: merging, re-parenting and adding children need a coordinator or admin role, as in the app.' },
  { code: 'personal_key_required', status: 403, meaning: 'Only a personal key (tpu_…) may call this route (GET /me/guide).' },
  { code: 'fs_status_write_not_enabled', status: 403, meaning: 'The ticket belongs to FreshService and this credential may not change its status.' },
  { code: 'forbidden', status: 403, meaning: 'Refused for another policy reason.' },
  { code: 'not_found', status: 404, meaning: 'No such ticket / resource in this workspace.' },
  { code: 'approval_category_not_found', status: 404, meaning: 'The named approval category does not exist in this workspace.' },
  { code: 'conflict', status: 409, meaning: 'The write conflicts with current state.' },
  { code: 'external_ref_immutable', status: 409, meaning: 'The ticket already carries a different `externalRef`; it is set once.' },
  { code: 'external_ref_taken', status: 409, meaning: 'Another ticket in the workspace already carries that `externalRef`.' },
  { code: 'idempotency_in_flight', status: 409, meaning: 'A request with the same Idempotency-Key is still being processed; retry shortly.' },
  { code: 'family_parent_locked', status: 409, meaning: 'The ticket is the parent of an onboarding / offboarding family: it stays with the Comings & Goings owner, so its assignee cannot be changed through the API (detail names the family and the owner). Assigning it to that owner is allowed; reassign it in Ticket Pulse.' },
  { code: 'open_children', status: 409, meaning: 'The ticket cannot be resolved or closed while a child ticket is open; the detail names them. Close the children first. A new-laptop ticket waits for its "Return old laptop" child this way.' },
  { code: 'laptop_return_open', status: 409, meaning: 'The ticket is a laptop return and cannot be resolved or closed yet. Finish the laptop return first, on the ticket in Ticket Pulse: choose the person, or say what happened to each laptop. The detail says which is missing.' },
  { code: 'precondition_failed', status: 412, meaning: 'A conditional header did not match.' },
  { code: 'unknown_custom_fields', status: 422, meaning: 'PATCH carried custom-field keys with no definition; `errors` lists every offender.' },
  { code: 'idempotency_key_reused', status: 422, meaning: 'The Idempotency-Key was reused with a different request body.' },
  { code: 'rate_limited', status: 429, meaning: 'Over the per-credential (or per-IP) limit; honour `Retry-After`.' },
  { code: 'internal_error', status: 500, meaning: 'Unexpected failure; quote `request_id` when reporting it.' },
  { code: 'upstream_error', status: 502, meaning: 'FreshService (or another upstream) answered with an error.' },
  { code: 'service_unavailable', status: 503, meaning: 'Temporarily unable to serve (e.g. the FreshService rate-limit queue timed out); retry.' },
]);

/**
 * Personal keys (4.4.05): the facts the spec (`info.x-personal-keys`) and the
 * docs page both state. Keep in step with personalApiKeyService.ABILITIES.
 */
export const PERSONAL_KEYS_DOC = Object.freeze({
  prefix: 'tpu_',
  rateLimitPerMinute: 60,
  actsAs: 'The person who made the key, in the workspace they made it in. Replies carry their name, their signature and the app’s e-mail template; the conversation shows “Sent with API key ‘<name>’”; ticket history rows have actorKind personal_key.',
  checkedEveryCall: [
    'the key is not revoked, switched off or past its end date (401 invalid_api_key)',
    'the person is still on the workspace’s API access list (403 personal_key_not_allowed)',
    'the person still has access to the workspace (403 personal_key_owner_has_no_access)',
    'the person’s role today: a read-only person’s key can read only (403 read_only_role)',
  ],
  abilities: [
    { id: 'read', scopes: ['tickets:read', 'conversations:read', 'attachments:read', 'agents:read', 'groups:read', 'categories:read', 'types:read', 'tags:read', 'contacts:read', 'search:read'], always: true },
    { id: 'reply', scopes: ['conversations:write', 'attachments:write'] },
    { id: 'update', scopes: ['tickets:write', 'tags:write'] },
    { id: 'tasks', scopes: ['tasks:read', 'tasks:write', 'timeentries:read', 'timeentries:write'] },
  ],
  never: [
    'can’t create new tickets (POST /tickets, POST /tickets/{id}/split)',
    'can’t create new requesters (requesterEmail / requesterName on PATCH; an existing requesterId is fine)',
    'can’t add external references (POST /tickets/{id}/references) or record monitoring alerts (/alert-occurrences)',
    'merge, re-parent and add-child need a coordinator or admin role, as in the app (403 coordinator_required for agents)',
    'approvals, custom-field writes, creating tags',
    'webhooks, keys, members, settings',
    'trusted intake, due dates, FreshService status writes',
  ],
  webhookMarker: 'When a personal key resolves or closes a ticket, the ticket.status_changed webhook carries `data.extra.resolvedVia: "personal_key"` (additive). `resolvedByKind` stays "human" and `actor` is the person.',
  expiry: 'Required: 30, 90 (default), 180 or 365 days. The owner is e-mailed 7 days before. Rotating gives a new secret (and a new key id) with the same settings.',
  undo: 'None. A reply is e-mailed at once; there is no undo-send window.',
  idempotency: 'Send Idempotency-Key on replies and notes; a retry with the same key returns the first answer (24 h).',
  warnings: ['signature_removed', 'requester_unattended', 'requester_automated'],
  guide: 'GET /me/guide returns a Markdown guide for the person’s AI assistant (also in the profile page). It never contains the secret.',
});

export function buildOpenApiSpec(baseUrl) {
  return {
    openapi: '3.1.0',
    info: {
      title: 'Ticket Pulse Integration API',
      version: '2.0.0',
      description: [
        'Key-authenticated, workspace-scoped integration API — a FreshService-replacement surface.',
        '',
        '**Auth:** `Authorization: Bearer tp_live_…` (or `tp_test_…`). Each key carries explicit scopes.',
        '**Errors:** RFC 9457 `application/problem+json` with a stable `code`.',
        '**Every response** carries `X-Request-Id` and `X-RateLimit-*`; `429` includes `Retry-After`.',
        '**Idempotency:** send `Idempotency-Key: <uuid>` on writes to make retries safe (per RUN — same key + different body is a 422).',
        '**Resubmissions:** send `externalRef` (your per-RECORD key) on `POST /tickets` — a re-POST for a known record UPDATES the ticket (200, `resubmitted: true`) instead of creating a duplicate.',
        '**Pagination:** list endpoints support `?cursor=` (keyset) or `?page=&pageSize=` (offset).',
        '**Personal keys:** `Authorization: Bearer tpu_…` — a key that acts as ONE person, limited to what their role allows in the app today; 60 requests a minute. See `x-personal-keys`.',
      ].join('\n'),
      'x-personal-keys': PERSONAL_KEYS_DOC,
      'x-problem-codes': PROBLEM_CODES.map((c) => ({ ...c })),
    },
    servers: [{ url: `${baseUrl}/api/v1` }],
    security: [{ apiKey: [] }, { oauth2: [] }],
    components: {
      securitySchemes: {
        apiKey: { type: 'http', scheme: 'bearer', description: 'API key (tp_live_… / tp_test_…) issued in Settings → API Keys' },
        personalKey: { type: 'http', scheme: 'bearer', description: 'Personal API key (tpu_…) a person makes in their own profile, when an admin has given them API access. Every call runs as that person, re-checked against their access and role on every call. 60 requests a minute.' },
        oauth2: { type: 'oauth2', description: 'Built-in OAuth2 client-credentials — exchange a client at /oauth/token for a bearer token.', flows: { clientCredentials: { tokenUrl: `${baseUrl}/api/v1/oauth/token`, scopes: {} } } },
      },
      parameters: {
        cursor: { name: 'cursor', in: 'query', schema: { type: 'string' }, description: 'Opaque keyset cursor from a prior response.' },
        limit: { name: 'pageSize', in: 'query', schema: { type: 'integer', maximum: 100, default: 25 }, description: 'Page size (alias: limit).' },
        page: { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
        idempotencyKey: { name: 'Idempotency-Key', in: 'header', schema: { type: 'string' }, description: 'Retry-safety key (UUID recommended).' },
      },
      responses: {
        Problem: { description: 'Error (problem+json)', content: { 'application/problem+json': { schema: ref('Problem') } } },
      },
      schemas: T,
    },
    paths: {
      '/oauth/token': {
        post: {
          summary: 'OAuth2 client-credentials token exchange',
          tags: ['auth'], security: [],
          requestBody: { required: true, content: { 'application/x-www-form-urlencoded': { schema: { type: 'object', required: ['grant_type', 'client_id', 'client_secret'], properties: { grant_type: { type: 'string', enum: ['client_credentials'] }, client_id: { type: 'string' }, client_secret: { type: 'string' } } } } } },
          responses: {
            200: { description: 'Access token', content: { 'application/json': { schema: { type: 'object', properties: { access_token: { type: 'string' }, token_type: { type: 'string', example: 'Bearer' }, expires_in: { type: 'integer' }, scope: { type: 'string' } } } } } },
            400: { description: 'OAuth2 error', content: { 'application/json': { schema: { type: 'object', properties: { error: { type: 'string' }, error_description: { type: 'string' } } } } } },
            401: { description: 'invalid_client' },
          },
        },
      },
      '/me': { get: op('Identity, workspace, and limits for the calling credential. With a personal key: authType personal_key, actsAs { name, email, technicianId, role }, key { name, prefix, scopes, abilities, expiresAt }, rateLimit.perMinute 60', null, { tag: 'discovery' }) },
      '/me/guide': {
        get: {
          ...op('Personal keys only: the Markdown guide for the person’s AI assistant (base URL, what this key can do today, reply and note examples, body format, errors). Never contains the secret.', null, {
            tag: 'personal keys',
            responseRef: { type: 'object', properties: { markdown: { type: 'string' }, filename: { type: 'string', example: 'ticket-pulse-api-guide.md' } } },
            extraResponses: { 403: { description: 'personal_key_required — called with an integration key or OAuth token' } },
          }),
          security: [{ personalKey: [] }],
        },
      },
      '/meta': { get: op('Enumerations: priorities, statuses, ticket types', null, { tag: 'discovery' }) },
      '/tickets': {
        get: op('List tickets (cursor or offset; filters mirror the queue, incl. cf_* custom-field filters)', 'tickets:read', { tag: 'tickets', responseRef: ref('Ticket'), list: true, parameters: CF_FILTER_PARAMETERS }),
        post: op('Create a ticket — or update it when externalRef matches (resubmission upsert)', 'tickets:write', {
          tag: 'tickets', body: ref('CreateTicket'), responseRef: ref('Ticket'), status: 201,
          meta: CREATE_TICKET_META, extraResponses: { 200: RESUBMITTED_200, 400: CATEGORY_VALIDATION_400 },
        }),
      },
      '/tickets/{id}': {
        get: op('Get a ticket with its public conversation', 'tickets:read', { tag: 'tickets', responseRef: ref('Ticket') }),
        patch: op('Update a ticket (status/priority/assignee/fields/custom fields)', 'tickets:write', {
          tag: 'tickets', body: ref('UpdateTicket'), responseRef: ref('Ticket'),
          extraResponses: { 400: CATEGORY_VALIDATION_400, 422: UNKNOWN_CUSTOM_FIELDS_422 },
        }),
      },
      '/tickets/{id}/park': {
        post: op('Park the ticket until a date: it goes to Pending and wakes back to Open on `until`. Up to six months; a reason is required. Parking again replaces the park. Waiting on the requester is not a park (use the Pending Response status) — 400 park_requester_use_pending_response.', 'tickets:write', { tag: 'tickets', status: 201, body: { type: 'object', required: ['kind', 'until', 'reason'], properties: { kind: { type: 'string', enum: ['until_date', 'waiting_on', 'eta'], description: 'until_date = nothing to do before the date; waiting_on = waiting on a colleague / vendor / team (wakes on the chase-on date); eta = in progress with an ETA.' }, until: { type: 'string', format: 'date-time', description: 'Wake date (a bare YYYY-MM-DD wakes at 08:00 Pacific). At most six months ahead.' }, reason: { type: 'string', maxLength: 500 }, waitingOn: { type: 'array', description: 'Required for waiting_on.', items: { type: 'object', properties: { technicianId: { type: 'integer' }, email: { type: 'string' }, name: { type: 'string' } } } } } } }),
        delete: op('End the park now — the ticket reopens', 'tickets:write', { tag: 'tickets' }),
      },
      '/tickets/{id}/split': { post: op('Split a conversation out of this ticket into a new one', 'tickets:write', { tag: 'tickets', status: 201, body: { type: 'object', required: ['subject'], properties: { subject: { type: 'string', maxLength: 500 }, entryIds: { type: 'array', items: { type: 'integer' }, description: 'Thread entries to carry over. They are COPIED, never moved — an FS-sourced entry moved off its ticket would be resurrected by the next FreshService sync. Omit for a child with no history.' }, description: { type: 'string' }, requesterId: { type: 'integer', description: 'Defaults to the parent ticket’s requester.' }, priority: { type: 'integer' }, internalCategoryId: { type: 'integer' }, internalSubcategoryId: { type: 'integer' }, assignedTechId: { type: 'integer' }, moveAttachments: { type: 'boolean', description: 'Default true: attachments tied to the copied messages move to the new ticket. Ticket-level attachments always stay on the parent.' }, notifyRequester: { type: 'boolean', description: 'Default false.' } } } }) },
      '/tickets/{id}/merge': { post: op('Merge another ticket into this one', 'tickets:write', { tag: 'tickets', body: { type: 'object', description: 'Name the surviving ticket with `target` (id or display reference) or the older numeric `targetTicketId`. The ticket in the URL is closed into it.', properties: { target: { oneOf: [{ type: 'integer' }, { type: 'string' }], description: 'A ticket id, or any display reference the URL accepts: "TP-1504", "SR-242218", "#242218".' }, targetTicketId: { oneOf: [{ type: 'integer' }, { type: 'string' }], description: 'A ticket id, or any display reference the URL accepts: "TP-1504", "SR-242218", "#242218".' }, notifyRequester: { type: 'boolean' }, resolutionReason: { type: 'string', description: 'Reason stamped on the closed source. Default "duplicate" — a Security-category source demands one.' }, resolutionNote: { type: 'string' } } } }) },
      '/tickets/{id}/family': { get: op('Parent + children of a ticket', 'tickets:read', { tag: 'tickets' }) },
      '/tickets/{id}/children': { post: op('Add a child to this ticket (the parent’s side of PUT …/parent)', 'tickets:write', { tag: 'tickets', status: 201, body: { type: 'object', required: ['child'], properties: { child: { oneOf: [{ type: 'integer' }, { type: 'string' }], description: 'A ticket id or display reference ("TP-1504", "SR-242218", "#242218").' } } } }) },
      '/tickets/{id}/merge-many': { post: op('Merge several tickets into this one — sequential, one result per source, at most 20', 'tickets:write', { tag: 'tickets', body: { type: 'object', required: ['sources'], properties: { sources: { type: 'array', maxItems: 20, items: { oneOf: [{ type: 'integer' }, { type: 'string' }], description: 'A ticket id or display reference ("TP-1504", "SR-242218", "#242218").' } }, notifyRequester: { type: 'boolean' } } } }) },
      '/tickets/{id}/links': {
        get: op('Links on this ticket (related_to, duplicate_of, parent_of, merged_into) with the other ticket by reference', 'tickets:read', { tag: 'tickets', responseRef: { type: 'array', items: { type: 'object', properties: { id: { type: 'integer' }, kind: { type: 'string' }, direction: { type: 'string', enum: ['out', 'in'] }, label: { type: 'string', nullable: true }, other: { type: 'object', properties: { id: { type: 'integer' }, ref: { type: 'string' }, subject: { type: 'string' }, status: { type: 'string' } } } } } } }),
        post: op('Link this ticket to another (related_to or duplicate_of). The URL ticket is the one that changes.', 'tickets:write', { tag: 'tickets', status: 201, body: { type: 'object', required: ['related', 'kind'], properties: { related: { oneOf: [{ type: 'integer' }, { type: 'string' }], description: 'A ticket id or display reference ("TP-1504", "SR-242218", "#242218").' }, kind: { type: 'string', enum: ['related_to', 'duplicate_of'] } } } }),
      },
      '/tickets/{id}/links/{linkId}': { delete: op('Remove a related_to / duplicate_of link (parent_of and merged_into have their own lifecycles)', 'tickets:write', { tag: 'tickets', parameters: [{ name: 'linkId', in: 'path', required: true, schema: { type: 'integer' } }] }) },
      '/tickets/{id}/parent': {
        put: op('Set this ticket’s parent', 'tickets:write', { tag: 'tickets', body: { type: 'object', description: 'Name the parent with `parent` (id or display reference) or the older numeric `parentTicketId`.', properties: { parent: { oneOf: [{ type: 'integer' }, { type: 'string' }], description: 'A ticket id, or any display reference the URL accepts: "TP-1504", "SR-242218", "#242218".' }, parentTicketId: { oneOf: [{ type: 'integer' }, { type: 'string' }], description: 'A ticket id, or any display reference the URL accepts: "TP-1504", "SR-242218", "#242218".' } } } }),
        delete: op('Detach from parent', 'tickets:write', { tag: 'tickets' }),
      },
      '/tickets/{id}/conversations': { get: op('Full conversation thread (incl. private notes)', 'conversations:read', { tag: 'conversations', responseRef: ref('ThreadEntry') }) },
      '/tickets/{id}/replies': { post: op('Add a public reply (emails the requester). With a personal key the reply goes out as the person (name, signature, template); a trailing copy of their own signature is dropped and the answer carries `warnings` (signature_removed, requester_unattended, requester_automated).', 'conversations:write', { tag: 'conversations', body: ref('Message'), status: 201 }) },
      '/tickets/{id}/notes': { post: op('Add a private internal note (optionally stamped with the caller’s stage/agent)', 'conversations:write', { tag: 'conversations', body: ref('Message'), status: 201 }) },
      '/tickets/{id}/activities': {
        get: op('Audit trail: who changed what and when — status, assignee, fields, and every relation change (parent_set, parent_removed, child_added, child_removed, linked, unlinked, merged_into, merged_from, split_into, split_from, task_status_changed). Approval rows (approval_*) carry `details.summary` (one templated sentence) and people as `{ name, email }`; since 4.4.38 they never carry `details.excerpt` or approval-conversation text, and a credential that may not read private notes gets no approval notes (the summary loses its quoted note). Read-only', 'tickets:read', {
          tag: 'tickets',
          parameters: [{ name: 'limit', in: 'query', required: false, schema: { type: 'integer', default: 100, maximum: 500 } }],
          responseRef: { type: 'array', items: { type: 'object', properties: { id: { type: 'integer' }, type: { type: 'string' }, performedBy: { type: 'string', nullable: true }, actorKind: { type: 'string', nullable: true }, at: { type: 'string', format: 'date-time' }, details: { type: 'object', nullable: true } } } },
        }),
      },
      '/tickets/{id}/tasks': {
        get: op('List a ticket’s tasks', 'tasks:read', { tag: 'tasks', responseRef: ref('Task') }),
        post: op('Add a task (200 with `existing: true` when the externalRef already exists on this ticket, else 201)', 'tasks:write', { tag: 'tasks', body: { type: 'object', required: ['title'], properties: { title: { type: 'string' }, description: { type: 'string', maxLength: 4000, description: 'Plain text; line breaks are kept and shown. Over 4,000 characters is a 400 (never cut short).' }, assignedTechId: { type: 'integer', description: 'Leave out to make the task the ticket owner’s: the owner is alerted and gets the due reminder.' }, externalRef: { type: 'string', maxLength: 200, description: 'Your own key for this task. A repeat with the same externalRef on the same ticket returns the existing task (`existing: true`) instead of creating a twin.' }, dueAt: { type: 'string', format: 'date-time' }, remindBeforeMinutes: { type: 'integer', enum: [15, 30, 45, 60, 120] }, notifyAgent: { type: 'boolean' } } }, responseRef: ref('Task'), status: 201 }),
      },
      '/tickets/{id}/tasks/{taskId}': {
        patch: op('Update a task (status/description/assignee)', 'tasks:write', { tag: 'tasks', body: ref('Task'), responseRef: ref('Task') }),
        delete: op('Delete a task', 'tasks:write', { tag: 'tasks' }),
      },
      '/tickets/{id}/attachments': { get: op('List attachments', 'attachments:read', { tag: 'attachments' }) },
      '/tickets/{id}/attachments/{attachmentId}': { get: op('Download an attachment', 'attachments:read', { tag: 'attachments' }) },
      '/hardware/handout-check': {
        get: op('Can this person be handed a laptop or desktop? — the asset-handout gate', 'approvals:read', {
          tag: 'approvals',
          parameters: [
            {
              name: 'user', in: 'query', required: true, schema: { type: 'string' }, example: 'jsmith@bgcengineering.ca',
              description: 'The person the asset is being assigned to. An e-mail address or a bare username — both resolve. New hires have no requester record and are matched from the new-hire ticket subject instead.',
            },
            {
              name: 'windowDays', in: 'query', required: false, schema: { type: 'integer', default: 180, minimum: 1, maximum: 730 },
              description: 'How far back a hardware ticket still counts as covering this handout.',
            },
          ],
          responseRef: {
            type: 'object',
            properties: {
              decision: { type: 'string', enum: ['ALLOW', 'HOLD', 'NO_TICKET'], description: 'ALLOW — a hardware ticket covers this handout and nothing is holding it. HOLD — an approval exists and has not been granted. NO_TICKET — Ticket Pulse has no record; a process gap to show the operator, not proof of wrongdoing.' },
              isApproved: { type: 'boolean', description: 'True only when an approval was explicitly granted. Most legitimate handouts are ALLOW with isApproved false — gate on `decision`, not on this.' },
              reason: { type: 'string', description: 'One sentence, safe to show an operator verbatim.' },
              approval: { type: 'object', properties: { source: { type: 'string', enum: ['ticketpulse', 'freshservice'], nullable: true, description: 'Which system holds the decisive approval — Ticket Pulse rows or the FreshService approval on the ticket (17 Sep 2026).' }, state: { type: 'string', enum: ['NOT_REQUESTED', 'PENDING', 'INFO_REQUESTED', 'EXPIRED', 'REJECTED', 'CANCELLED', 'APPROVED'] }, decidedAt: { type: 'string', format: 'date-time', nullable: true }, decidedBy: { type: 'string', nullable: true }, category: { type: 'string', nullable: true } } },
              ticket: { type: 'object', nullable: true, properties: { ref: { type: 'string' }, freshserviceId: { type: 'string', nullable: true }, subject: { type: 'string' }, status: { type: 'string' }, category: { type: 'string', nullable: true }, subcategory: { type: 'string', nullable: true }, url: { type: 'string' } } },
              otherTickets: { type: 'array', items: { type: 'object' } },
              person: { type: 'object', properties: { query: { type: 'string' }, matchedBy: { type: 'string', nullable: true, enum: ['requester_email', 'ticket_subject', 'subject_name', null] }, email: { type: 'string', nullable: true }, name: { type: 'string', nullable: true } } },
              excluded: { type: 'array', description: 'Hardware tickets this person filed AS AN IT AGENT for somebody else ("Request for Cristian Orellana : Laptop"). They never count as the agent’s own handout — listed so a surprising NO_TICKET is explainable.', items: { type: 'object' } },
              scope: { type: 'object', description: 'Which categories and window answered this, so a surprising answer is explainable without calling us.' },
              checkedAt: { type: 'string', format: 'date-time' },
            },
          },
        }),
      },
      '/tickets/{id}/approval': {
        get: op('The approval verdict for one ticket — use when an agent typed a ticket reference', 'approvals:read', {
          tag: 'approvals',
          responseRef: ref('ApprovalVerdict'),
          parameters: [{
            name: 'category', in: 'query', required: false, schema: { type: 'string' }, example: 'New Computer Upgrade',
            description: 'Optional. Omit it and the verdict is scoped to whatever Ticket Pulse currently treats as a hardware approval — we own that list so you never have to name it. Pass an explicit category to scope to one, or `any` for a ticket-wide verdict. Unknown name → 404 `approval_category_not_found` listing the valid ones.',
          }],
        }),
      },
      '/tickets/{id}/approvals': {
        get: op('List approvals on a ticket (raw rows — prefer /approval for a verdict)', 'approvals:read', {
          tag: 'approvals',
          responseRef: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'integer' },
                status: { type: 'string', enum: ['pending', 'info_requested', 'approved', 'rejected', 'cancelled', 'expired', 'escalated', 'forwarded'] },
                approverEmail: { type: 'string' },
                approverName: { type: 'string', nullable: true },
                requestedBy: { type: 'string', description: 'E-mail of the agent who asked.' },
                requestNote: { type: 'string', nullable: true },
                decisionNote: { type: 'string', nullable: true },
                condition: { type: 'string', nullable: true, description: 'Approvals v3: the condition attached to an approval ("approve with condition"); null when approved outright or not decided.' },
                tier: { type: 'integer', description: 'Approval tier this row sits on (1 = first tier).' },
                decidedAt: { type: 'string', format: 'date-time', nullable: true },
                createdAt: { type: 'string', format: 'date-time' },
              },
              example: { id: 88, status: 'approved', approverEmail: 'neville@example.com', approverName: 'Neville', requestedBy: 'mehdi@example.com', requestNote: 'Please approve', decisionNote: null, condition: 'UAT only — production needs a separate review', tier: 2, decidedAt: '2026-09-16T20:10:00.000Z', createdAt: '2026-09-16T18:12:00.000Z' },
            },
          },
        }),
        post: op('Request approval against a category', 'approvals:write', { tag: 'approvals', body: { type: 'object', required: ['approvalCategoryId'], properties: { approvalCategoryId: { type: 'integer' }, note: { type: 'string' } } }, status: 201 }),
      },
      '/tags': { get: op('List the workspace tag palette', 'tags:read', { tag: 'taxonomy' }) },
      '/alert-occurrences': { post: op('Record ONE monitoring alert (Sentinel integration; Simorgh uses it for one “[Rule Tuning]” ticket per noisy rule). Ticket Pulse finds the ticket by `fingerprint` and, in one step: creates it (201, action "created"); or counts a repeat on the open ticket with a note (none with `note: false`) and raises its priority if the alert is more severe (200, "occurrence"); or reopens a ticket resolved/closed within `reopenWithinDays` (200, "reopened"); or, after that window, creates a new ticket linked to the old one (201, "created" + previousTicket). A retried call with an alert id already recorded changes nothing (200, "duplicate"). Two simultaneous first calls make one ticket.', 'tickets:write', { tag: 'tickets', status: 201, extraResponses: { 200: { description: 'occurrence / reopened / duplicate' }, 422: { $ref: '#/components/responses/Problem' } }, body: ref('AlertOccurrence') }) },
      '/tickets/{id}/references': {
        get: op('List the records in other systems this ticket belongs to (e.g. Sentinel incidents)', 'tickets:read', { tag: 'tickets', responseRef: { type: 'array', items: ref('ExternalReference') } }),
        post: op('Add references (duplicates skipped): body { references: [...] } or { reference: {...} }, at most 50', 'tickets:write', { tag: 'tickets', body: { type: 'object', properties: { references: { type: 'array', maxItems: 50, items: ref('ExternalReferenceInput') }, reference: ref('ExternalReferenceInput') } }, responseRef: { type: 'array', items: ref('ExternalReference') } }),
      },
      '/tickets/{id}/tags': {
        put: op('Replace a ticket’s tag set', 'tags:write', { tag: 'taxonomy', body: { type: 'object', properties: { tagIds: { type: 'array', items: { type: 'integer' } } } } }),
        post: op('Add ONE tag, keeping the others (by `tagId` or `name`). Use this — not PUT — to tag a ticket someone else also tags. With `createIfMissing: true` (needs the `tags:create` scope) a name not yet in the palette is created first. The response carries `tag: { id, name, color, created }`.', 'tags:write', { tag: 'taxonomy', body: { type: 'object', properties: { tagId: { type: 'integer' }, name: { type: 'string', description: 'Case-insensitive tag name, e.g. continuit. Trimmed, inner whitespace collapsed, at most 60 characters.' }, createIfMissing: { type: 'boolean', description: 'Create the tag when no tag of that name exists (tags:create scope). A tag an administrator retired is refused with 409 tag_retired.' }, color: { type: 'string', enum: ['slate', 'red', 'orange', 'amber', 'emerald', 'sky', 'blue', 'violet', 'pink'], description: 'Colour for a tag created by this call (default slate). Ignored when the tag already exists.' } } } }),
      },
      '/tickets/{id}/tags/{tag}': { delete: op('Remove ONE tag (by id or name), keeping the others', 'tags:write', { tag: 'taxonomy', parameters: [{ name: 'tag', in: 'path', required: true, schema: { type: 'string' }, description: 'Tag id or name' }] }) },
      '/contacts': { get: op('List/search requesters — `q` (name/e-mail contains), `location` (Entra office, contains), `email` (exact), `limit` (≤ 500). Rows carry department and jobTitle (FreshService or Entra, whichever is filled).', 'contacts:read', { tag: 'directory', parameters: [{ name: 'q', in: 'query', required: false, schema: { type: 'string' } }, { name: 'location', in: 'query', required: false, schema: { type: 'string' } }, { name: 'email', in: 'query', required: false, schema: { type: 'string', format: 'email' } }, { name: 'limit', in: 'query', required: false, schema: { type: 'integer', default: 100, maximum: 500 } }], responseRef: ref('Contact') }) },
      '/contacts/{id}': { get: op('Get a requester', 'contacts:read', { tag: 'directory', responseRef: ref('Contact') }) },
      '/agents': { get: op('List agents/technicians: id, name, email, isActive, freshserviceId (string), location (office), photoUrl, origin (freshservice|local), groups[] (id, name, origin, freshserviceId). `?active=true` (or `?includeInactive=false`) narrows to active.', 'agents:read', { tag: 'directory', parameters: [{ name: 'active', in: 'query', required: false, schema: { type: 'boolean' } }, { name: 'includeInactive', in: 'query', required: false, schema: { type: 'boolean', default: true } }], responseRef: { type: 'array', items: { type: 'object', properties: { id: { type: 'integer' }, name: { type: 'string' }, email: { type: 'string', nullable: true }, isActive: { type: 'boolean' }, freshserviceId: { type: 'string', nullable: true }, location: { type: 'string', nullable: true }, photoUrl: { type: 'string', nullable: true }, origin: { type: 'string', enum: ['freshservice', 'local'] }, groups: { type: 'array', items: { type: 'object', properties: { id: { type: 'integer' }, name: { type: 'string' }, origin: { type: 'string' }, freshserviceId: { type: 'string', nullable: true } } } } } } } }) },
      '/groups': {
        get: op('List groups — both kinds: origin:\'freshservice\' rows are addressed on tickets via groupId = their freshserviceId; origin:\'local\' rows via internalGroupId = their id', 'groups:read', {
          tag: 'directory',
          responseRef: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'integer', description: 'Ticket Pulse row id. For origin:\'local\' groups this is what ticket writes take as `internalGroupId`.' },
                name: { type: 'string' },
                description: { type: 'string', nullable: true },
                origin: { type: 'string', enum: ['freshservice', 'local'], description: '\'freshservice\' = synced from FS; \'local\' = internal (TP-native) group.' },
                freshserviceId: { type: 'string', nullable: true, description: 'FreshService group id (origin:\'freshservice\' only). This — NOT `id` — is what ticket writes take as `groupId`.' },
              },
              example: { id: 3458, name: 'Project Accounting', description: null, origin: 'local', freshserviceId: null },
            },
          },
        }),
      },
      '/categories': { get: op('List categories & subcategories: id, name, parentId, description, isActive. Active only unless `?includeInactive=true`.', 'categories:read', { tag: 'taxonomy', parameters: [{ name: 'includeInactive', in: 'query', required: false, schema: { type: 'boolean', default: false } }] }) },
      '/types': { get: op('List ticket types', 'types:read', { tag: 'taxonomy' }) },
      '/custom-fields': { get: op('List active custom-field definitions (incl. API-provisioned)', 'customfields:read', { tag: 'taxonomy', responseRef: { type: 'array', items: ref('CustomFieldDefinition') } }) },
      '/search/tickets': { get: op('Search tickets (?query=…). Without `in`: substring on subject, requester and ticket number. With `in=subject,description,conversations`: full-text (English stemming), subject hits first, then description, then conversation text; `limit` ≤ 50; `conversations` needs conversations:read.', 'search:read', { tag: 'tickets', responseRef: ref('Ticket'), list: true, parameters: [
        { name: 'query', in: 'query', required: true, schema: { type: 'string' } },
        { name: 'in', in: 'query', required: false, schema: { type: 'string', example: 'subject,description,conversations' } },
        { name: 'limit', in: 'query', required: false, schema: { type: 'integer', default: 25, maximum: 50 } },
        { name: 'cursor', in: 'query', required: false, description: 'With `in`: pagination.next_cursor from the previous page. The best 500 matches are ranked once, then filtered; pagination.truncated is true when there were more.', schema: { type: 'string' } },
        { name: 'type', in: 'query', required: false, description: 'Comma list: Incident, Service Request, Change.', schema: { type: 'string' } },
        { name: 'status', in: 'query', required: false, description: 'Comma list of status names. Default: every status except Deleted and Spam.', schema: { type: 'string' } },
        { name: 'createdFrom', in: 'query', required: false, description: 'Created on or after (createdAt). A date-only value (YYYY-MM-DD) means that whole day in the workspace time zone (Pacific by default): From = 00:00, To = 23:59:59.999 (QA 11-30; before, a date-only From was UTC midnight). A full date-time is used as given.', schema: { type: 'string', format: 'date-time' } },
        { name: 'createdTo', in: 'query', required: false, description: 'Created on or before (createdAt). A date-only value (YYYY-MM-DD) means that whole day in the workspace time zone (Pacific by default): From = 00:00, To = 23:59:59.999 (QA 11-30; before, a date-only From was UTC midnight). A full date-time is used as given.', schema: { type: 'string', format: 'date-time' } },
        { name: 'updatedFrom', in: 'query', required: false, schema: { type: 'string', format: 'date-time' } },
        { name: 'updatedTo', in: 'query', required: false, schema: { type: 'string', format: 'date-time' } },
        { name: 'resolvedFrom', in: 'query', required: false, description: 'Resolved on or after (resolvedAt). Also on GET /tickets. A date-only value (YYYY-MM-DD) means that whole day in the workspace time zone (Pacific by default): From = 00:00, To = 23:59:59.999 (QA 11-30; before, a date-only From was UTC midnight). A full date-time is used as given.', schema: { type: 'string', format: 'date-time' } },
        { name: 'resolvedTo', in: 'query', required: false, description: 'Resolved on or before (resolvedAt). Also on GET /tickets. A date-only value (YYYY-MM-DD) means that whole day in the workspace time zone (Pacific by default): From = 00:00, To = 23:59:59.999 (QA 11-30; before, a date-only From was UTC midnight). A full date-time is used as given.', schema: { type: 'string', format: 'date-time' } },
        { name: 'requesterEmail', in: 'query', required: false, description: 'Comma list; exact, case-insensitive. Also on GET /tickets.', schema: { type: 'string' } },
        { name: 'assigneeEmail', in: 'query', required: false, description: 'Comma list of agent e-mails; exact, case-insensitive. Also on GET /tickets.', schema: { type: 'string' } },
      ] }) },
      '/search/similar': { post: op('Is there already a ticket for this? Hybrid search for free text — semantic (ticket embeddings) + keyword (full-text on subject and description) + references (TP-1234, #241406 score 1). `score` is calibrated (meta.scoreModel): ≥ 0.7 likely the same work, ≥ 0.6 worth asking. Default statuses open + pending; tickets without an embedding are still found by the keyword half.', 'search:read', { tag: 'tickets', body: ref('SimilarSearch'), responseRef: { type: 'array', items: ref('SimilarHit') }, meta: ref('SimilarMeta') }) },
      '/search/similar/batch': { post: op('The same search for up to 20 texts in one call (one embedding request). data = { <key>: [hits] }.', 'search:read', { tag: 'tickets', body: { allOf: [ref('SimilarSearchOptions'), { type: 'object', required: ['items'], properties: { items: { type: 'array', maxItems: 20, items: { type: 'object', required: ['text'], properties: { key: { type: 'string', maxLength: 100 }, text: { type: 'string', maxLength: 4000 } } } } } }] }, responseRef: { type: 'object', additionalProperties: { type: 'array', items: ref('SimilarHit') } }, meta: ref('SimilarMeta') }) },
    },
  };
}

// ------------------------------------------------ self-contained docs page

export function renderDocsPage(baseUrl) {
  const spec = buildOpenApiSpec(baseUrl);
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const byTag = {};
  for (const [path, methods] of Object.entries(spec.paths)) {
    for (const [method, o] of Object.entries(methods)) {
      const tag = o.tags?.[0] || 'other';
      (byTag[tag] ||= []).push({ method, path, summary: o.summary, scope: o['x-required-scope'] });
    }
  }
  const sections = Object.entries(byTag).map(([tag, rows]) => `
    <h2>${esc(tag)}</h2>
    <table><tbody>${rows.map((r) => `<tr>
      <td class="m ${r.method}">${r.method.toUpperCase()}</td>
      <td class="p">${esc(r.path)}</td>
      <td>${esc(r.summary)}</td>
      <td class="s">${esc(r.scope || '—')}</td></tr>`).join('')}</tbody></table>`).join('');

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Ticket Pulse API</title>
<style>:root{color-scheme:light dark}body{font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:#0f172a;background:#f8fafc;max-width:920px;margin:0 auto;padding:2rem 1rem;line-height:1.55}
h1{font-size:1.5rem;margin:0 0 .3rem}h2{font-size:1rem;text-transform:uppercase;letter-spacing:.06em;color:#2563eb;margin:1.6rem 0 .4rem}
p{color:#475569}code{background:#eef2f7;border-radius:4px;padding:1px 5px;font-family:ui-monospace,monospace;font-size:.85em}
table{border-collapse:collapse;width:100%;font-size:.85rem;margin-bottom:.5rem}td{padding:.45rem .55rem;border-bottom:1px solid #e2e8f0;vertical-align:top}
.m{font-weight:700;font-size:.7rem;width:52px}.get{color:#0369a1}.post{color:#047857}.put{color:#b45309}.patch{color:#7c3aed}.delete{color:#dc2626}
.p{font-family:ui-monospace,monospace;font-size:.8rem;white-space:nowrap}.s{font-family:ui-monospace,monospace;font-size:.72rem;color:#64748b;white-space:nowrap}
.card{background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:1rem 1.2rem;margin:1rem 0}
pre{background:#0f172a;color:#e2e8f0;border-radius:8px;padding:.7rem .9rem;overflow-x:auto;font-family:ui-monospace,monospace;font-size:.78rem;line-height:1.5;margin:.5rem 0}
@media(prefers-color-scheme:dark){body{background:#0b1220;color:#e6edf7}code{background:#1e293b}.card{background:#111a2b;border-color:#1f2c3f}td{border-color:#1f2c3f}p{color:#94a3b8}pre{background:#060b14;border:1px solid #1f2c3f}}</style></head>
<body>
<h1>Ticket Pulse Integration API <span style="font-size:.7rem;color:#64748b">v${spec.info.version}</span></h1>
<p>Key-authenticated, workspace-scoped. Machine-readable spec: <a href="openapi.json">openapi.json</a>.</p>
<div class="card">
<b>Authentication — two options, both workspace-scoped</b><br>
<b>1. API key</b> (simplest). Issue one per workspace in <b>Settings → API Keys</b>, scoped to exactly what the integration needs. A <code>tp_test_…</code> key is <b>read-only</b> — safe to build against; switch to a <code>tp_live_…</code> key to make changes (writes with a test key return <code>403 test_mode_read_only</code>).
<pre>curl ${baseUrl}/api/v1/me \\
  -H "Authorization: Bearer tp_live_xxx"</pre>
<b>2. OAuth2 client-credentials</b> (for apps). Create a client in <b>Settings → API Keys → OAuth clients</b>, then exchange it for a short-lived token:
<pre>curl -X POST ${baseUrl}/api/v1/oauth/token \\
  -d grant_type=client_credentials \\
  -d client_id=tpc_xxx -d client_secret=tps_xxx
# → { "access_token": "eyJ…", "token_type": "Bearer", "expires_in": 3600 }
curl ${baseUrl}/api/v1/tickets -H "Authorization: Bearer eyJ…"</pre>
Both resolve to a single workspace; a credential can never read or write another workspace's data.
<br><br><b>Conventions</b><br>
• Errors are <code>application/problem+json</code> (RFC 9457) with a stable <code>code</code>.<br>
• Every response carries <code>X-Request-Id</code> and <code>X-RateLimit-Limit/Remaining/Reset</code>; <code>429</code> includes <code>Retry-After</code>.<br>
• Send <code>Idempotency-Key: &lt;uuid&gt;</code> on writes so a retry never double-applies (per run; same key + different body → 422).<br>
• Send <code>externalRef</code> (your per-record key) on <code>POST /tickets</code> — a re-POST for a known record <b>updates</b> the ticket (<code>200</code>, <code>resubmitted: true</code>) instead of duplicating it.<br>
• Lists page by <code>?cursor=</code> (keyset, use the returned <code>next_cursor</code>) or <code>?page=&amp;pageSize=</code>.
</div>
<h2>Personal keys</h2>
<div class="card">
<b>3. Personal API key</b> (<code>tpu_…</code>). A person makes one in their own profile once an admin has given them API access (Members → API keys). It <b>acts as them</b>: ${esc(PERSONAL_KEYS_DOC.actsAs)}<br><br>
<b>Checked on every call:</b><br>${PERSONAL_KEYS_DOC.checkedEveryCall.map((c) => `• ${esc(c)}`).join('<br>')}<br><br>
<b>What it can do</b> (chosen when it is made; read is always on):<br>${PERSONAL_KEYS_DOC.abilities.map((a) => `• <code>${a.id}</code>: ${a.scopes.map((s) => `<code>${s}</code>`).join(' ')}`).join('<br>')}<br>
<b>Limits on what it does:</b> ${PERSONAL_KEYS_DOC.never.map(esc).join('; ')}.<br>
<b>Webhooks:</b> ${esc(PERSONAL_KEYS_DOC.webhookMarker)}<br><br>
<b>Limits:</b> ${PERSONAL_KEYS_DOC.rateLimitPerMinute} requests a minute per key. ${esc(PERSONAL_KEYS_DOC.expiry)} <b>No undo:</b> ${esc(PERSONAL_KEYS_DOC.undo)} ${esc(PERSONAL_KEYS_DOC.idempotency)}
<pre>curl -X POST ${baseUrl}/api/v1/tickets/TP-1234/replies \\
  -H "Authorization: Bearer tpu_xxx" -H "Content-Type: application/json" \\
  -H "Idempotency-Key: 6f1d2c3a-reply-1" \\
  -d '{ "body": "&lt;p&gt;Hi Dana,&lt;/p&gt;&lt;p&gt;The VPN profile is fixed. Could you try connecting again?&lt;/p&gt;" }'
# → 201 { "success": true, "data": { "entryId": 9001, "emailed": true }, "warnings": [] }</pre>
Don't put a signature, a sign-off name or the earlier e-mails in the body: Ticket Pulse adds the person's signature, the company template and the quoted history itself (a trailing copy of their signature is dropped, <code>warnings: ["signature_removed"]</code>). ${esc(PERSONAL_KEYS_DOC.guide)}
</div>
${sections}
<h2>Error codes</h2>
<p>Every error is <code>application/problem+json</code> with a stable <code>code</code> (also in the spec as <code>info.x-problem-codes</code>). Branch on the code, not on the text.</p>
<table><tr><th>code</th><th>status</th><th>meaning</th></tr>
${PROBLEM_CODES.map((c) => `<tr><td><code>${esc(c.code)}</code></td><td>${c.status}</td><td>${esc(c.meaning)}</td></tr>`).join('')}
</table>

<h2>Ticket intake enrichment</h2>
<p><code>POST /tickets</code> accepts more than the basics — senders can classify the ticket against the workspace
taxonomy <b>by name</b> and attach arbitrary structured metadata that Ticket Pulse keeps, displays, and can automate on.</p>
<div class="card">
<b>Create-body fields</b>
<table><tbody>
<tr><td class="p">subject</td><td><b>Required.</b> Short summary.</td></tr>
<tr><td class="p">description</td><td>Plain text or HTML body.</td></tr>
<tr><td class="p">priority</td><td>1 Low · 2 Medium (default) · 3 High · 4 Urgent.</td></tr>
<tr><td class="p">requesterEmail</td><td><b>Required.</b> The requester is found or created by this address.</td></tr>
<tr><td class="p">requesterName</td><td>Display name for a new requester.</td></tr>
<tr><td class="p">runAiTriage</td><td>Default <code>true</code> — AI classifies + recommends an assignee. Set <code>false</code> when your integration sets the category itself.</td></tr>
<tr><td class="p">category</td><td>Category <b>by name</b>, matched case-insensitively against the workspace taxonomy (<code>GET /categories</code>).</td></tr>
<tr><td class="p">subcategory</td><td>Subcategory <b>by name</b> — must be a child of <code>category</code>.</td></tr>
<tr><td class="p">customFields</td><td>Object of scalar values — your structured metadata. Stored on the ticket, shown on the ticket page, usable in workflow conditions. Needs the <code>customfields:write</code> scope.</td></tr>
<tr><td class="p">ccEmails</td><td>Array of addresses cc’d on the ticket.</td></tr>
<tr><td class="p">source</td><td>Arrival channel override (1 Email, 2 Portal, 3 Phone, 9 Walk-up, 102 MS Teams, 103 Agent). Defaults to 100 = API.</td></tr>
<tr><td class="p">ticketType</td><td>Type by name from the workspace registry (<code>GET /types</code>); omitted → workspace default.</td></tr>
</tbody></table>
Anything else at the top level is dropped and reported back in <code>meta.ignoredFields</code> —
extra intake data belongs <b>inside <code>customFields</code></b>, where it is kept.
</div>
<div class="card">
<b>Category validation</b><br>
Names resolve case-insensitively against the workspace's <b>active</b> taxonomy; a subcategory must belong to the
resolved category. An unknown name fails the whole request with a <code>400</code> problem+json that lists the
allowed values, so senders can self-correct:
<pre>{
  "title": "Validation failed", "status": 400, "code": "validation_failed",
  "detail": "Unknown category \\"Acounts Payable\\" for this workspace.
             Allowed categories: Project Setup, Proposal Setup, Client Maintenance…",
  "request_id": "req_abc"
}</pre>
Nothing is created on a validation failure — safe to retry after fixing the name.
</div>
<div class="card">
<b>Custom fields — semantics</b><br>
• <b>Keys normalize</b> to <code>snake_case</code> (<code>clientName</code> → <code>client_name</code>; spaces/hyphens/dots → underscores;
must then match <code>[a-z][a-z0-9_]{1,59}</code>).<br>
• <b>Known keys</b> validate against the definition's type (text / number / select / boolean / date).<br>
• <b>Unknown keys auto-provision</b> a definition on create: type inferred from the first value
(boolean / number / ISO-date / text), label prettified from the key, marked <code>source: "api"</code>, active immediately.
Admins curate these in <b>Settings → Ticket Ops → Custom fields</b> (relabel, retype, retire).<br>
• <b>Nothing is silently dropped</b> — entries that can't be stored come back in
<code>meta.rejectedCustomFields</code> as <code>{key, reason}</code>
(<code>invalid_key</code>, <code>too_many_keys</code>, <code>value_too_long</code>, <code>definition_cap_reached</code>, or a type-coercion message);
the ticket is still created.<br>
• <b>Caps:</b> ≤ 40 keys per request · ≤ 2,000 chars per value · ≤ 200 definitions per workspace.<br>
• <b>Updates:</b> <code>PATCH /tickets/{id}</code> merges values but <b>never auto-provisions</b> — unknown keys return
<code>422 unknown_custom_fields</code> naming every offender. Creation is the intake path.<br>
• <code>GET /custom-fields</code> lists the workspace's active definitions (<code>customfields:read</code>).<br>
• <b>Filtering:</b> <code>GET /tickets?cf_&lt;key&gt;=&lt;value&gt;</code> filters the list by a custom field (equals for select/boolean/number, case-insensitive contains for text) — plus <code>cf_&lt;key&gt;_gte</code>/<code>cf_&lt;key&gt;_lte</code> ranges for number/date fields; unknown keys are ignored.
</div>
<div class="card">
<b>Worked example</b> — a Power App / SharePoint project-setup request:
<pre>curl -X POST ${baseUrl}/api/v1/tickets \\
  -H "Authorization: Bearer tp_live_xxx" \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: 08585287-the-flow-run-id" \\
  -d '{
  "subject": "Coyote Landslide",
  "description": "Created from Power Automate",
  "externalRef": "sp-projectrequests-1260",
  "priority": 2,
  "requesterEmail": "jdoe@bgcengineering.ca",
  "requesterName": "Jane Doe",
  "category": "Project Setup",
  "subcategory": "Quebec",
  "customFields": {
    "clientName": "ACME Inc",
    "clientLocation": "Quebec",
    "projectOrProposalName": "Coyote Landslide",
    "powerAppRecordId": "1260",
    "sharePointItemLink": "https://example.sharepoint.com/sites/ProjectProposalSetup/Lists/Project%20Requests/DispForm.aspx?ID=1260",
    "powerAppFormLink": "https://apps.powerapps.com/play/…",
    "sourceSystem": "Power App / Coreshack",
    "sourceRequestType": "Project Setup"
  }
}'</pre>
Response (<code>201</code>) — note the snake_cased keys and the intake transparency in <code>meta</code>:
<pre>{
  "success": true,
  "data": {
    "id": 501, "ref": "TP-1042", "origin": "ticketpulse",
    "subject": "Coyote Landslide", "status": "Open", "priority": 2,
    "category": "Project Setup", "subcategory": "Quebec",
    "customFields": {
      "client_name": "ACME Inc", "client_location": "Quebec",
      "project_or_proposal_name": "Coyote Landslide", "power_app_record_id": "1260",
      "share_point_item_link": "https://example.sharepoint.com/…?ID=1260",
      "power_app_form_link": "https://apps.powerapps.com/play/…",
      "source_system": "Power App / Coreshack", "source_request_type": "Project Setup"
    }, "…": "…"
  },
  "meta": {
    "ignoredFields": [],
    "rejectedCustomFields": [],
    "provisionedCustomFields": ["client_name", "client_location", "project_or_proposal_name",
      "power_app_record_id", "share_point_item_link", "power_app_form_link",
      "source_system", "source_request_type"]
  }
}</pre>
Want <code>sourceRequestType</code> to drive the category automatically? Build it as a workflow —
condition <code>custom:source_request_type is "Project Setup"</code> → update-ticket “Category by name”.
The installable <b>API intake router</b> template (Settings → Mail Workflows → Templates) is exactly this.
</div>
<h2>Groups — two identifier spaces</h2>
<p><code>GET /groups</code> lists <b>both kinds</b> of group, distinguished by <code>origin</code>:
<code>origin: "freshservice"</code> rows are synced from FreshService and are addressed on tickets via
<b><code>groupId</code> = their <code>freshserviceId</code></b> (not their <code>id</code>);
<code>origin: "local"</code> rows are internal (Ticket Pulse–native) groups addressed via
<b><code>internalGroupId</code> = their <code>id</code></b>. Tickets read back the placement as
<code>group</code> (FS) or <code>internalGroup</code> (internal). When a create sends neither field, the
workspace's default internal group — if configured — applies automatically.</p>
<div class="card">
<b>Worked example — assign a ticket to the internal “Project Accounting” group</b><br>
1. Find the group and note its <code>origin</code> + the right identifier:
<pre>curl ${baseUrl}/api/v1/groups -H "Authorization: Bearer tp_live_xxx"
# → { "success": true, "data": [
#      { "id": 3458, "name": "Project Accounting", "origin": "local",  "freshserviceId": null },
#      { "id": 12,   "name": "IT Operations",      "origin": "freshservice", "freshserviceId": "1000210021" } ] }</pre>
2. <code>origin</code> is <code>"local"</code> → use its <code>id</code> as <code>internalGroupId</code> on create…
<pre>curl -X POST ${baseUrl}/api/v1/tickets \\
  -H "Authorization: Bearer tp_live_xxx" -H "Content-Type: application/json" \\
  -d '{ "subject": "New AP project", "requesterEmail": "jdoe@bgcengineering.ca",
        "internalGroupId": 3458 }'</pre>
…or move an existing ticket with PATCH (clear the other field when switching kinds):
<pre>curl -X PATCH ${baseUrl}/api/v1/tickets/TP-1076 \\
  -H "Authorization: Bearer tp_live_xxx" -H "Content-Type: application/json" \\
  -d '{ "internalGroupId": 3458, "groupId": null }'</pre>
3. The response reads it back under <code>internalGroup</code>:
<pre>{ "data": { "ref": "TP-1076", "group": null,
  "internalGroup": { "id": 3458, "name": "Project Accounting" }, "…": "…" } }</pre>
For a FreshService group instead, send <code>"groupId": 1000210021</code> (the row's
<code>freshserviceId</code>) — sending its <code>id</code> (12) would be rejected as an unknown group.
</div>
<h2>Calling from Power Apps / Power Automate</h2>
<p>The recommended shape: a cloud flow (SharePoint trigger or Power Apps V2 trigger) with the built-in
<b>HTTP</b> action. <b>The HTTP connector is Premium</b> — covered by Power Automate Premium / Process or
Power Apps Premium licenses (flows running in context of a premium-licensed canvas app are covered by it).
The free “Send an HTTP request” actions (SharePoint, Office 365) only reach Microsoft endpoints and cannot call this API.</p>
<div class="card">
<b>HTTP action configuration</b>
<table><tbody>
<tr><td class="p">Method</td><td><code>POST</code></td></tr>
<tr><td class="p">URI</td><td><code>${baseUrl}/api/v1/tickets</code></td></tr>
<tr><td class="p">Headers</td><td><code>Content-Type: application/json</code><br><code>Authorization: Bearer tp_live_…</code> (a plain header row — leave the action's “Authentication” dropdown on <b>None</b>; it has no API-key mode)<br><code>Idempotency-Key: workflow()?['run']?['name']</code> — per <b>run</b> (retry protection)</td></tr>
<tr><td class="p">Body <code>externalRef</code></td><td><code>concat('sp-projectrequests-', triggerOutputs()?['body/ID'])</code> — per <b>record</b>: a re-submitted item <b>updates</b> its ticket (<code>200</code>, <code>resubmitted: true</code>) instead of creating another. See “Resubmissions” below.</td></tr>
<tr><td class="p">Settings → Secure Inputs</td><td><b>On</b> once the flow works — hides the key (and body) from run history.</td></tr>
<tr><td class="p">Settings → Retry policy</td><td>Default is fine — see the retry note below.</td></tr>
</tbody></table>
Body — insert dynamic content where marked <code>«»</code>:
<pre>{
  "subject": "New project request: «Title»",
  "description": "Submitted by «Created By DisplayName» («Created By Email»).",
  "priority": 2,
  "requesterEmail": "«Created By Email»",
  "requesterName": "«Created By DisplayName»",
  "category": "Project Setup",
  "subcategory": "«Region choice value»",
  "customFields": {
    "clientName": "«Client column»",
    "powerAppRecordId": "«ID»",
    "sharePointItemLink": "«Link to item»",
    "sourceSystem": "Power App / SharePoint",
    "sourceRequestType": "«Request type choice value»"
  }
}</pre>
<b>Escaping gotcha:</b> dynamic tokens dropped into a hand-typed JSON string are <b>not</b> escaped — a title
containing <code>"</code> or a newline produces invalid JSON and a 400. Keep free text out of hand-built strings
(compose the body as an object / <code>setProperty()</code> chain), or run risky fields through
<code>replace(replace(«v», '\\', '\\\\'), '"', '\\"')</code>. Constrained fields (choice columns, emails, IDs) are safe as-is.
</div>
<div class="card">
<b>Retries &amp; idempotency</b><br>
Power Automate auto-retries an action on 408, 429 and 5xx (up to 12 times on most plans) — each retry
<b>re-sends the POST</b>. The <code>Idempotency-Key</code> header is what makes that safe: same key + same body → the
cached response replays, no duplicate ticket. Key it per <b>run</b> (<code>workflow()?['run']?['name']</code>) — retries
of one run share it. Same key with a <i>different</i> body → <code>422 idempotency_key_reused</code>. Our <code>429</code>s carry
<code>Retry-After</code>, which the retry runtime honors.
<br><br>
<b>Do not key it per record.</b> A resubmitted form sends a <i>different</i> body for the <i>same</i> record — under a per-record
idempotency key that is a <code>422</code> before the resubmission logic ever runs. Per-record identity belongs in the body field
<code>externalRef</code> (next card).
</div>
<div class="card">
<b>Resubmissions — <code>externalRef</code></b><br>
Send your stable per-record key in the body: <code>"externalRef": "@{concat('sp-projectrequests-', triggerOutputs()?['body/ID'])}"</code>
(≤200 chars, unique per workspace). First POST for a record → <code>201</code>, ref stored. A later POST with the same ref →
<code>200</code> with top-level <code>"resubmitted": true</code>: the existing ticket is <b>updated</b> — changed fields replaced,
the new description <b>appended</b> as a dated “— Resubmitted … —” block (never overwritten), custom fields merged, a private
diff note added; <code>meta.changedFields</code> lists what changed (<code>[]</code> = identical re-send, nothing written).
<b>Status and assignee are never touched.</b> A Resolved ticket is reopened (<code>reopenOnResubmit: false</code> opts out); a
Closed ticket stays closed and a <b>new</b> linked ticket is created (<code>201</code>, <code>meta.priorExternalRefTicket</code>).
Branch the flow on <code>outputs('HTTP')?['statusCode']</code> (201 create vs 200 update) if the SharePoint write-back should
only run once.<br><br>
<b>Already sending <code>customFields.powerAppRecordId</code>?</b> Ask a Ticket Pulse admin to set Settings → Ticket Ops →
<i>API resubmissions</i> → “Match on a custom field” to that field — resubmissions then match with today's payload
(<code>meta.matchedBy: "custom_field_key"</code>), no flow change needed. Adding <code>externalRef</code> is still the
recommended end state.
</div>
<div class="card">
<b>Reading the response</b> — add a <b>Parse JSON</b> action over <code>body('HTTP')</code>:
<pre>{ "type": "object", "properties": {
  "success": { "type": "boolean" },
  "data": { "type": "object", "properties": {
    "id": { "type": "integer" }, "ref": { "type": "string" },
    "subject": { "type": "string" }, "status": { "type": "string" },
    "category": { "type": ["string", "null"] }, "createdAt": { "type": "string" } } },
  "resubmitted": { "type": "boolean" },
  "meta": { "type": "object", "properties": {
    "resubmitted": { "type": "boolean" },
    "changedFields": { "type": "array" },
    "reopened": { "type": "boolean" },
    "ignoredFields": { "type": "array" },
    "rejectedCustomFields": { "type": "array" },
    "provisionedCustomFields": { "type": "array" } } } } }</pre>
Write <code>ref</code> / <code>id</code> back to the source item (SharePoint “Update item”) so the record links to its ticket.
<br><br>
<b>Failures (4xx):</b> add a Parse JSON on the error branch (<b>Configure run after → has failed</b>) with the
problem+json shape — <code>{ "title", "status", "code", "detail", "request_id" }</code> — then alert on
<code>code</code>/<code>detail</code>. Quote <code>request_id</code> when contacting us. Watch for: <code>api_key_required</code> /
<code>invalid_api_key</code> (401), <code>insufficient_scope</code> (403 — the key needs <code>customfields:write</code> for
custom fields), <code>validation_failed</code> (400 — check <code>detail</code> for the allowed category values),
<code>test_mode_read_only</code> (403 — swap the <code>tp_test_</code> key for a live one).
</div>
<div class="card">
<b>Storing the key</b> — best: a Power Platform <b>environment variable of type Secret</b> backed by Azure Key Vault
(retrieved in-flow via the Dataverse <code>RetrieveEnvironmentVariableSecretValue</code> unbound action, with Secure
Outputs on). Acceptable: a plain-text environment variable + Secure Inputs on the HTTP action. Never paste the key
into many flows by hand — rotation becomes guesswork.
<br><br>
<b>Custom connector instead of HTTP?</b> Worth it when several flows/makers call Ticket Pulse (the key is entered
once per connection, never visible in flow definitions) or you want the API as a canvas-app data source. Note the
connector wizard requires <b>OpenAPI 2.0 (Swagger)</b> — it does not import our 3.1 <a href="openapi.json">openapi.json</a>
as-is; hand-build a minimal 2.0 file with just <code>POST /tickets</code> (+ <code>GET /tickets/{id}</code>), auth type
<b>API Key</b>, parameter name <code>Authorization</code>, location <code>Header</code> — and users must paste
<code>Bearer tp_live_…</code> <b>including the “Bearer ” prefix</b> when creating a connection. Same premium licensing as HTTP.
</div>
<h2>Outbound webhooks</h2>
<p>Events: <code>ticket.created</code>, <code>ticket.status_changed</code>, <code>ticket.assigned</code>, <code>ticket.reply_received</code> (a requester replied — payload <code>extra</code> carries <code>sentBy</code> (<code>requester</code> | <code>cc</code> | <code>workflow_recipient</code> | <code>other</code>), <code>closedMinutes</code> (minutes since the ticket closed; <code>null</code> when it is not Resolved/Closed), <code>replyReopens24h</code> (reopens by replies in the last 24 hours), <code>replyToWorkflowEmail</code> and, when a reply workflow in the workspace reads it, <code>replyVerdict</code> (<code>thanks</code> | <code>auto_reply</code> | <code>still_broken</code> | <code>new_request</code> | <code>question</code> | <code>reply</code>); <code>from</code> / <code>fromEmail</code> is the sender's address), <code>ticket.public_reply_added</code>, <code>ticket.note_added</code> (private notes — payload <code>extra</code> carries <code>entryId</code>, <code>author</code>, <code>authorType</code>, <code>stage</code>, <code>agent</code>, <code>bodyText</code>), <code>ticket.tags_changed</code>, <code>ticket.custom_fields_changed</code>, <code>ticket.fields_updated</code> (field edits by a person / the API / a workflow / FreshService — payload <code>extra</code> carries <code>actorKind</code>, <code>source</code>, <code>changedFields</code> and <code>changes{from,to}</code>), <code>approval.requested</code>, <code>approval.decided</code>.</p>
<p>Subscribe in <b>Settings → API Keys → Outbound webhooks</b>. Deliveries follow the <a href="https://www.standardwebhooks.com">Standard Webhooks</a> spec — headers <code>webhook-id</code>, <code>webhook-timestamp</code>, <code>webhook-signature</code> (<code>v1,&lt;base64 HMAC-SHA256 of id.timestamp.body&gt;</code>, secret <code>whsec_…</code>). Verify with a constant-time compare and a timestamp tolerance; treat <code>webhook-id</code> as an idempotency key. Legacy <code>X-TicketPulse-Signature</code> headers are sent in parallel during migration. Failed deliveries retry with exponential backoff and are visible (with a redeliver action) in the webhook’s delivery log.</p>
<p><b>Personal keys:</b> ${esc(PERSONAL_KEYS_DOC.webhookMarker)}</p>
</body></html>`;
}

export default { buildOpenApiSpec, renderDocsPage };
