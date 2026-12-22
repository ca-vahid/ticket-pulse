/**
 * Adaptive Cards for Teams notifications (plans/TEAMS_NOTIFICATIONS_PLAN.md).
 *
 * House style "D2-a" (Vahid, 30 Sep 2026): a coloured banner holding the
 * linked subject, "#ref · 👤 requester" under it and, in a column on the
 * right, a big icon with one word for what happened (no row of its own).
 * Below: a framed facts panel (Category › Subcategory · ● Priority · Due),
 * the new text for this event, and the ticket description as formatted
 * text (first part, the rest behind "Show full description").
 * Containers use Teams styles (accent / emphasis / borders) so the card holds
 * up in dark mode. Buttons are Action.Execute (Universal Actions) so the bot
 * answers with the refreshed card in place. Schema 1.5.
 */

import { decodeEntities, storedTextIsMarkup } from '../utils/htmlText.js';

const SCHEMA = 'http://adaptivecards.io/schemas/adaptive-card.json';

/** Event key → icon, the one word in the banner, the heading over the new text, banner style. */
export const EVENT_META = {
  assigned: { icon: '🎫', word: 'Assigned', heading: 'Assigned to you', banner: 'accent' },
  unassigned_from_me: { icon: '↪️', word: 'Reassigned', heading: 'Reassigned away from you', banner: 'accent' },
  requester_replied: { icon: '💬', word: 'Reply', heading: 'The requester replied', banner: 'accent' },
  teammate_update: { icon: '📝', word: 'Update', heading: 'New note or reply', banner: 'accent' },
  status_changed: { icon: '🔄', word: 'Status', heading: 'Status changed', banner: 'accent' },
  reopened: { icon: '↩️', word: 'Reopened', heading: 'Reopened', banner: 'warning' },
  park_woke: { icon: '⏰', word: 'Woke up', heading: 'Parked ticket woke up', banner: 'accent' },
  sla_pre_breach: { icon: '⏳', word: 'Due soon', heading: 'SLA about to breach', banner: 'warning' },
  sla_breach: { icon: '🔥', word: 'Overdue', heading: 'SLA breached', banner: 'attention' },
  approval_waiting: { icon: '✅', word: 'Approval', heading: 'Approval waiting for you', banner: 'accent' },
  approval_question: { icon: '❓', word: 'Approval', heading: 'A question for you', banner: 'accent' },
  survey_response: { icon: '⭐', word: 'Survey', heading: 'Survey response', banner: 'accent' },
  // QA 11-17 #4 and #3.
  survey_result: { icon: '⭐', word: 'Survey', heading: 'Survey result', banner: 'accent' },
  on_call_start: { icon: '📟', word: 'On call', heading: 'Your on-call week starts', banner: 'accent' },
  group_unassigned: { icon: '🆕', word: 'New', heading: 'New unassigned ticket', banner: 'accent' },
  test: { icon: '👋', word: 'Test', heading: 'Test message', banner: 'accent' },
  av_submitted: { icon: '🗓️', word: 'Vacation Pulse', heading: 'Time away', banner: 'accent' },
  av_decided: { icon: '🗓️', word: 'Vacation Pulse', heading: 'Time away decided', banner: 'accent' },
  av_reminder: { icon: '⏰', word: 'Vacation Pulse', heading: 'Time away starts', banner: 'accent' },
  av_approval_waiting: { icon: '🙋', word: 'Vacation Pulse', heading: 'Time-away approval waiting', banner: 'accent' },
};

const PRIORITY = { 1: ['Low', 'Default'], 2: ['Medium', 'Good'], 3: ['High', 'Warning'], 4: ['Urgent', 'Attention'] };

const clip = (s, n) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
// Adaptive Card markdown treats [ ] ( ) * _ as syntax; a subject may contain them.
const mdSafe = (s) => String(s || '').replace(/([[\]()*_`])/g, '\\$1');

/** HTML (ticket description, reply body) → Adaptive Card markdown: bold, italics, links, lists, paragraphs. */
export function htmlToCardMarkdown(html) {
  let s = String(html || '');
  s = s.replace(/<(script|style)[\s\S]*?<\/\1>/gi, '');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<\/(p|div|h[1-6]|tr|blockquote)>/gi, '\n\n').replace(/<(p|div|h[1-6]|blockquote)[^>]*>/gi, '');
  s = s.replace(/<ol[^>]*>([\s\S]*?)<\/ol>/gi, (_m, inner) => {
    let n = 0;
    return `\n${inner.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_x, li) => `${++n}. ${li.trim()}\n`)}\n`;
  });
  s = s.replace(/<li[^>]*>/gi, '\n- ').replace(/<\/li>/gi, '').replace(/<\/?(ul|ol)[^>]*>/gi, '\n');
  s = s.replace(/<(b|strong)[^>]*>([\s\S]*?)<\/\1>/gi, (_m, _t, x) => (x.trim() ? `**${x.trim()}**` : ''));
  s = s.replace(/<(i|em)[^>]*>([\s\S]*?)<\/\1>/gi, (_m, _t, x) => (x.trim() ? `_${x.trim()}_` : ''));
  s = s.replace(/<a[^>]*href="(https?:[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href, x) => `[${x.replace(/<[^>]+>/g, '').trim() || href}](${href})`);
  s = s.replace(/<[^>]+>/g, '');
  // Every entity decoded once, after the tags go (shared decoder, Dec 2026). Card text is
  // markdown, never HTML, so decoded brackets are safe here.
  s = decodeEntities(s).replace(/\u00a0/g, ' ');
  s = s.replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n');
  // Pasted bullet glyphs at a line start become list items; other single line breaks become paragraphs.
  s = s.split('\n').map((l) => l.replace(/^[•·▪◦‣§]\s+/, '- ')).join('\n');
  s = s.replace(/([^\n])\n(?!- |\d+\. |\n)/g, '$1\n\n').replace(/\n{3,}/g, '\n\n').trim();
  return s;
}

/**
 * Plain text (a reply or note typed without HTML) → the same markdown, escaping nothing but keeping paragraphs.
 * 4.4.81: a stored "plain" value that really is markup (FreshService's description_text, older
 * notes) is read as the HTML it is, so the card never shows the tags — checked against `companion`
 * (its HTML) when there is one, else by the strict trigger, so "use <b> for bold" stays text.
 */
export function textToCardMarkdown(text, companion = null) {
  if (storedTextIsMarkup(text, companion)) return htmlToCardMarkdown(text);
  return String(text || '').replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').replace(/([^\n])\n(?!\n)/g, '$1\n\n').trim();
}

/** First part (≈ limit chars, cut on a paragraph) + the rest. */
export function splitLong(md, limit = 900) {
  if (!md || md.length <= limit) return [md || '', ''];
  const cut = md.lastIndexOf('\n', limit);
  const at = cut > limit * 0.5 ? cut : limit;
  return [md.slice(0, at).trim(), md.slice(at).trim()];
}

const text = (t, extra = {}) => ({ type: 'TextBlock', text: t, wrap: true, ...extra });
const label = (t) => text(t, { size: 'Small', isSubtle: true, weight: 'Bolder', wrap: false });

/** The banner: linked title + sub-line on the left, big icon + one word on the right. */
// The title is plain bold text in the theme's own colour (a markdown link is
// Teams' fixed link blue, unreadable on the dark-mode banner); the whole
// banner is the link instead, and "↗" says so.
function banner({ style = 'accent', title, url, subline, icon, word }) {
  return {
    type: 'Container',
    style,
    bleed: true,
    ...(url ? { selectAction: { type: 'Action.OpenUrl', url, title: 'Open' } } : {}),
    items: [{
      type: 'ColumnSet',
      columns: [
        {
          type: 'Column',
          width: 'stretch',
          items: [
            text(`${title}${url ? '  ↗' : ''}`, { size: 'Large', weight: 'Bolder' }),
            ...(subline ? [text(subline, { size: 'Small', spacing: 'Small' })] : []),
          ],
        },
        {
          type: 'Column',
          width: 'auto',
          verticalContentAlignment: 'Center',
          items: [
            text(icon, { size: 'ExtraLarge', horizontalAlignment: 'Center', spacing: 'None', wrap: false }),
            text(word, { size: 'Small', weight: 'Bolder', horizontalAlignment: 'Center', spacing: 'None', wrap: false }),
          ],
        },
      ],
    }],
  };
}

/** Framed facts panel: Category › Subcategory | ● Priority | Due. */
function factsPanel(t) {
  const [pw, pc] = PRIORITY[t.priority] || [t.priorityLabel || '—', 'Default'];
  const cat = t.categoryTop ? `🗂️ ${mdSafe(t.categoryTop)}${t.categorySub ? ` › **${mdSafe(t.categorySub)}**` : ''}` : '🗂️ Not categorised yet';
  return {
    type: 'Container',
    showBorder: true,
    roundedCorners: true,
    spacing: 'Medium',
    items: [{
      type: 'ColumnSet',
      columns: [
        { type: 'Column', width: 'stretch', items: [label('CATEGORY'), text(cat, { spacing: 'None' })] },
        { type: 'Column', width: 'auto', items: [label('PRIORITY'), text(`● ${pw}`, { color: pc, weight: 'Bolder', spacing: 'None', wrap: false })] },
        { type: 'Column', width: 'auto', items: [label('DUE'), text(t.dueLabel || '—', { spacing: 'None', wrap: false, color: t.overdue ? 'Attention' : 'Default' })] },
      ],
    }],
  };
}

/** Long markdown: the first part always, the rest behind a toggle. */
function longText(id, md, { heading = null, framed = false, toggleTitle = 'Show full description', startHidden = false } = {}) {
  const [head, rest] = splitLong(md);
  if (!head) return [];
  const blocks = [
    ...(heading ? [label(heading)] : []),
    text(head, { spacing: heading ? 'Small' : 'Medium' }),
    ...(rest ? [
      text(rest, { id: `${id}-more`, isVisible: false, spacing: 'Small' }),
      { type: 'ActionSet', spacing: 'Small', actions: [{ type: 'Action.ToggleVisibility', title: 'Show more', targetElements: [`${id}-more`] }] },
    ] : []),
  ];
  if (startHidden) {
    // Collapsed entirely: one link reveals it (used for the ticket description on update cards).
    return [
      { type: 'ActionSet', spacing: 'Medium', actions: [{ type: 'Action.ToggleVisibility', title: toggleTitle, targetElements: [`${id}-all`] }] },
      { type: 'Container', id: `${id}-all`, isVisible: false, items: [text([head, rest].filter(Boolean).join('\n\n'), { spacing: 'Small' })] },
    ];
  }
  return framed ? [{ type: 'Container', style: 'emphasis', showBorder: true, roundedCorners: true, spacing: 'Medium', items: blocks }] : blocks;
}

const inputCard = (id, placeholder, verb, title, data) => ({
  type: 'Action.ShowCard',
  title,
  card: {
    type: 'AdaptiveCard',
    body: [{ type: 'Input.Text', id, placeholder, isMultiline: true, isRequired: true, errorMessage: 'Write something first' }],
    actions: [{ type: 'Action.Execute', title: verb === 'reply' ? 'Send reply' : 'Add note', verb, data, style: 'positive' }],
  },
});

const wrapCard = (body, actions) => ({ type: 'AdaptiveCard', $schema: SCHEMA, version: '1.5', body, actions, msteams: { width: 'Full' } });

/**
 * The ticket card.
 * t: { id, workspaceId, ref, subject, url, canWrite, isUnassigned, categoryTop, categorySub, priority, priorityLabel,
 *      dueLabel, overdue, requesterName, requesterPlace, descriptionMd }
 * lines: [{ eventKey, text (markdown), who }] — newest first; the first sets the banner.
 * outcome: { icon, word, heading, detail } — after a button press.
 */
export function ticketCard(t, lines = [], { outcome = null, actionsOff = false } = {}) {
  const first = lines[0] || { eventKey: 'assigned' };
  const meta = EVENT_META[first.eventKey] || EVENT_META.assigned;
  const data = { ticketId: t.id, workspaceId: t.workspaceId };
  const who = t.requesterName ? `👤 ${t.requesterName}${t.requesterPlace ? ` · ${t.requesterPlace}` : ''}` : null;
  const body = [
    banner({
      style: outcome ? 'emphasis' : meta.banner,
      title: t.subject || 'Ticket',
      url: t.url,
      subline: [t.ref, who].filter(Boolean).join(' · '),
      icon: outcome?.icon || meta.icon,
      word: outcome?.word || (lines.length > 1 ? `${lines.length} updates` : meta.word),
    }),
    factsPanel(t),
  ];

  if (outcome) {
    body.push(text(`**${outcome.heading}**${outcome.detail ? ` — ${outcome.detail}` : ''}`, { spacing: 'Medium' }));
  } else {
    // What happened: for an assignment the description is the news; for anything else the new text is.
    const updates = lines.filter((l) => !['assigned', 'group_unassigned'].includes(l.eventKey) && l.text);
    updates.slice(0, 4).forEach((l, i) => {
      const m = EVENT_META[l.eventKey] || EVENT_META.teammate_update;
      body.push(...longText(`u${i}`, l.text, { heading: `${m.icon} ${(l.who ? `${l.who} — ` : '') + m.heading}`.toUpperCase(), framed: true }));
    });
    const newsIsDescription = updates.length === 0;
    body.push(...longText('d', t.descriptionMd, newsIsDescription ? {} : { startHidden: true, toggleTitle: 'Show ticket description' }));
  }

  const actions = [];
  if (!actionsOff && !outcome) {
    if (t.isUnassigned) actions.push({ type: 'Action.Execute', title: '✋ Take it', verb: 'take', data, style: 'positive' });
    actions.push({ type: 'Action.OpenUrl', title: 'Open ticket', url: t.url });
    if (t.canWrite) {
      actions.push(inputCard('noteText', 'Internal note — never e-mailed', 'note', 'Add note', data));
      actions.push(inputCard('replyText', 'Reply to the requester', 'reply', 'Reply', data));
    }
    actions.push({ type: 'Action.Execute', title: '💤 Snooze 4 hours', verb: 'snooze', data, mode: 'secondary' });
    actions.push({ type: 'Action.Execute', title: '🔕 Mute this ticket', verb: 'mute', data, mode: 'secondary' });
  } else {
    actions.push({ type: 'Action.OpenUrl', title: 'Open ticket', url: t.url });
  }
  return wrapCard(body, actions);
}

/** Outcome presets for card actions. */
export const OUTCOMES = {
  taken: { icon: '✋', word: 'Yours', heading: 'Taken by you', detail: 'It is in your queue now.' },
  already: { icon: '👥', word: 'Taken', heading: 'Already assigned', detail: 'Someone took it before you.' },
  note: { icon: '📝', word: 'Noted', heading: 'Note added' },
  reply: { icon: '📤', word: 'Sent', heading: 'Reply sent' },
  snooze: { icon: '💤', word: 'Snoozed', heading: 'Snoozed for 4 hours', detail: 'You will hear about this ticket again after that.' },
  mute: { icon: '🔕', word: 'Muted', heading: 'Muted', detail: 'Unmute it in Ticket Pulse → Mail & alerts.' },
};

/**
 * Approval card for the named approver.
 * a: { approvalId, ticketId, workspaceId, categoryName, ref, subject, requesterName, throughName, askedByName, noteMd, decisionUrl, tierLabel }
 * stage: 'ask' | { confirm: 'approved'|'rejected' } | { done: 'approved'|'rejected'|'closed', detail, headline?, word? }
 *   (headline/word: a card closed from somewhere else — 5 Oct 2026)
 */
export function approvalCard(a, stage = 'ask', { error = null } = {}) {
  const data = { approvalId: a.approvalId, ticketId: a.ticketId, workspaceId: a.workspaceId, decisionUrl: a.decisionUrl };
  let icon = '✅';
  let word = 'Approval';
  let style = 'accent';
  if (stage?.done) {
    icon = stage.done === 'approved' ? '👍' : stage.done === 'rejected' ? '⛔' : 'ℹ️';
    word = stage.word || (stage.done === 'approved' ? 'Approved' : stage.done === 'rejected' ? 'Declined' : 'Closed');
    style = 'emphasis';
  } else if (stage?.confirm) {
    icon = stage.confirm === 'approved' ? '👍' : '⛔';
    word = 'Confirm';
    style = stage.confirm === 'approved' ? 'good' : 'attention';
  }
  const body = [
    banner({
      style,
      title: a.categoryName || a.subject || 'Approval',
      url: a.decisionUrl,
      subline: [a.ref, a.categoryName && a.subject ? clip(a.subject, 80) : null].filter(Boolean).join(' · '),
      icon,
      word,
    }),
    {
      type: 'Container',
      showBorder: true,
      roundedCorners: true,
      spacing: 'Medium',
      items: [{
        type: 'ColumnSet',
        columns: [
          { type: 'Column', width: 'stretch', items: [
            label('FOR'), text(`👤 ${a.requesterName || '—'}`, { spacing: 'None' }),
            ...(a.throughName ? [text(`Requested through ${a.throughName}`, { spacing: 'None', size: 'Small', isSubtle: true })] : []),
          ] },
          { type: 'Column', width: 'stretch', items: [label('ASKED BY'), text(a.askedByName || '—', { spacing: 'None' })] },
          ...(a.tierLabel ? [{ type: 'Column', width: 'auto', items: [label('TIER'), text(a.tierLabel, { spacing: 'None', wrap: false })] }] : []),
        ],
      }],
    },
  ];
  if (error) body.push(text(`⚠️ ${error}`, { color: 'Attention', spacing: 'Medium' }));

  const actions = [];
  if (stage?.done) {
    body.push(text(`**${stage.headline || (stage.done === 'approved' ? 'You approved this' : stage.done === 'rejected' ? 'You declined this' : 'Already decided')}**${stage.detail ? ` — ${stage.detail}` : ''}`, { spacing: 'Medium' }));
    actions.push({ type: 'Action.OpenUrl', title: 'Open the approval', url: a.decisionUrl });
  } else {
    const heading = `WHY ${String(a.askedByName || 'THE AGENT').split(' ')[0].toUpperCase()} IS ASKING`;
    const pictures = (a.noteImages || []).filter((img) => img?.url).slice(0, 6);
    if (pictures.length) {
      // 19 Oct 2026: pictures pasted into the note, each opening full size on a click.
      body.push({
        type: 'Container', style: 'emphasis', showBorder: true, roundedCorners: true, spacing: 'Medium',
        items: [
          ...(a.noteMd ? longText('n', a.noteMd, { heading }) : [label(heading)]),
          ...pictures.map((img) => ({ type: 'Image', url: img.url, altText: img.name || 'Picture from the request', size: 'Stretch', spacing: 'Small', selectAction: { type: 'Action.OpenUrl', url: img.url } })),
        ],
      });
    } else if (a.noteMd) body.push(...longText('n', a.noteMd, { heading, framed: true }));
    if (stage?.confirm) {
      const rejecting = stage.confirm === 'rejected';
      body.push({
        type: 'Input.Text',
        id: 'decisionNote',
        label: rejecting ? 'Reason (required — the agents read it)' : 'Note (optional)',
        isMultiline: true,
        isRequired: rejecting,
        errorMessage: 'Add a reason for not approving',
        spacing: 'Medium',
      });
      actions.push({ type: 'Action.Execute', title: rejecting ? 'Yes, do not approve' : 'Yes, approve', verb: 'approval.confirm', data: { ...data, decision: stage.confirm }, style: rejecting ? 'destructive' : 'positive' });
      actions.push({ type: 'Action.Execute', title: 'Go back', verb: 'approval.back', data, associatedInputs: 'none' });
    } else {
      actions.push({ type: 'Action.Execute', title: '👍 Approve', verb: 'approval.prepare', data: { ...data, decision: 'approved' }, style: 'positive' });
      actions.push({ type: 'Action.Execute', title: '⛔ Decline', verb: 'approval.prepare', data: { ...data, decision: 'rejected' } });
      actions.push({ type: 'Action.OpenUrl', title: '❓ Ask a question', url: `${a.decisionUrl}${a.decisionUrl.includes('?') ? '&' : '?'}intent=ask` });
      actions.push({ type: 'Action.OpenUrl', title: 'Open the approval', url: a.decisionUrl, mode: 'secondary' });
    }
  }
  return wrapCard(body, actions);
}

/**
 * Daily digest. rows: [{ ref, subject, dueLabel, overdue, priority, url }]; counts: { open, overdue, dueToday }
 * since (QA 11-17 #2, a later digest in the day): { label, summary, total }:
 *   label   'Since your 9:00 AM PT digest' (the banner title)
 *   summary '3 new unassigned tickets · 2 tickets assigned to you'
 *   total   how many tickets were assigned since (rows are those; "more" counts against it)
 */
export function digestCard({ name, counts, rows, queueUrl, held = [], since = null }) {
  const tile = (n, what, color = 'Default') => ({
    type: 'Column',
    width: 'stretch',
    // Labels wrap: on a phone the column is narrow and "OVERDUE" came out "OVERD…".
    items: [text(String(n), { size: 'ExtraLarge', weight: 'Bolder', color, spacing: 'None', wrap: false }), text(what, { size: 'Small', isSubtle: true, weight: 'Bolder', spacing: 'None' })],
  });
  const body = [
    banner({
      title: since ? since.label : `Your tickets today${name ? `, ${name.split(' ')[0]}` : ''}`,
      url: queueUrl,
      subline: new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'America/Vancouver' }),
      icon: since ? '🕒' : '☀️',
      word: 'Digest',
    }),
    ...(since ? [text(`**${since.label}:** ${since.summary}`, { spacing: 'Medium' })] : []),
    {
      type: 'Container',
      showBorder: true,
      roundedCorners: true,
      spacing: 'Medium',
      items: [{ type: 'ColumnSet', columns: [tile(counts.open, 'OPEN'), tile(counts.overdue, 'OVERDUE', counts.overdue ? 'Attention' : 'Default'), tile(counts.dueToday, 'DUE TODAY', counts.dueToday ? 'Warning' : 'Default')] }],
    },
  ];
  // 16 Nov 2026 (Vahid, on a phone): subject, ref and due date in three side-by-
  // side columns left the subject at a dozen letters. Each ticket is now two
  // lines that use the full width: the subject (up to two lines), then a small
  // line with the priority, the ref and the due date.
  if (since && rows.length) body.push(label('ASSIGNED TO YOU SINCE THEN'));
  rows.slice(0, 10).forEach((r, i) => {
    const [pword, pc] = PRIORITY[r.priority] || ['', 'Default'];
    const due = r.dueLabel ? (r.overdue ? `🔥 overdue · was due ${r.dueLabel}` : `due ${r.dueLabel}`) : 'no due date';
    body.push({
      type: 'Container',
      spacing: i === 0 ? 'Medium' : 'Small',
      separator: i > 0,
      selectAction: { type: 'Action.OpenUrl', url: r.url },
      items: [
        text(`**${mdSafe(clip(r.subject, 120))}**`, { spacing: 'None', maxLines: 2 }),
        {
          type: 'RichTextBlock',
          spacing: 'None',
          inlines: [
            { type: 'TextRun', text: '● ', color: pc, size: 'Small' },
            { type: 'TextRun', text: `${[pword, r.ref].filter(Boolean).join(' · ')} · `, size: 'Small', isSubtle: true },
            { type: 'TextRun', text: due, size: 'Small', color: r.overdue ? 'Attention' : 'Default', isSubtle: !r.overdue },
          ],
        },
      ],
    });
  });
  // "more" counts against the real number of open tickets, not the rows passed in.
  const shown = Math.min(rows.length, 10);
  const totalRows = since ? Number(since.total) : Number(counts?.open);
  const more = Math.max(0, (Number.isFinite(totalRows) ? totalRows : rows.length) - shown);
  if (more > 0) body.push(text(`…and ${more} more`, { size: 'Small', isSubtle: true, spacing: 'Small' }));
  if (held.length) {
    const lines = held.slice(0, 8).map((h) => `- ${EVENT_META[h.eventKey]?.icon || '•'} ${EVENT_META[h.eventKey]?.heading || 'Update'} — ${clip(h.summary, 110)}`).join('\n');
    const extra = held.length > 8 ? `\n\n…and ${held.length - 8} more` : '';
    body.push({ type: 'Container', style: 'emphasis', showBorder: true, roundedCorners: true, spacing: 'Medium', items: [label(since ? 'HELD SINCE THEN' : 'HELD FOR THIS DIGEST'), text(lines + extra, { spacing: 'Small' })] });
  }
  return wrapCard(body, [{ type: 'Action.OpenUrl', title: 'Open my tickets', url: queueUrl }]);
}

/** Welcome / help / test cards in the same banner style. */
export function textCard(title, lines = [], actions = [], { icon = '👋', word = 'Ticket Pulse' } = {}) {
  return wrapCard([
    banner({ title, icon, word }),
    ...lines.map((l, i) => text(l, { spacing: i === 0 ? 'Medium' : 'Small' })),
  ], actions);
}

/**
 * QA 11-17 #3: the on-call person, once, at the start of their on-call period.
 * o: { sentence, rangeLabel, url }
 *   sentence   "You're on call for after-hours support this week, Mon 16 Nov 5:00 PM PT to Mon 23 Nov 5:00 PM PT."
 *   url        the on-call page (optional)
 */
export function onCallStartCard({ sentence, url = null } = {}) {
  const meta = EVENT_META.on_call_start;
  return wrapCard([
    banner({ title: "You're on call", url, icon: meta.icon, word: meta.word }),
    text(sentence || "You're on call for after-hours support.", { spacing: 'Medium' }),
  ], url ? [{ type: 'Action.OpenUrl', title: 'Open the on-call page', url }] : []);
}

/**
 * QA 11-17 #4: one survey result. Team-safe: a single result, never a total,
 * an average or a ranking.
 * s: { ratingLabel, score, outOf, comment, ref, subject, url, agentName, requesterName, source, updated }
 *   source 'ticketpulse' | 'freshservice' (the line under the banner says which survey)
 */
export function surveyResultCard(s = {}) {
  const meta = EVENT_META.survey_result;
  const score = Number(s.score);
  const outOf = Number(s.outOf) || 5;
  const rating = Number.isFinite(score) && score > 0
    ? `${s.ratingLabel ? `${s.ratingLabel} · ` : ''}${score} of ${outOf}`
    : (s.ratingLabel || 'Answered');
  const comment = clip(s.comment, 400);
  const body = [
    banner({
      title: s.subject || 'Ticket',
      url: s.url,
      subline: [s.ref, s.requesterName ? `👤 ${s.requesterName}` : null].filter(Boolean).join(' · '),
      icon: meta.icon,
      word: meta.word,
    }),
    {
      type: 'Container',
      showBorder: true,
      roundedCorners: true,
      spacing: 'Medium',
      items: [{
        type: 'ColumnSet',
        columns: [
          { type: 'Column', width: 'stretch', items: [label(s.updated ? 'RATING (CHANGED)' : 'RATING'), text(`⭐ ${mdSafe(rating)}`, { spacing: 'None', weight: 'Bolder' })] },
          { type: 'Column', width: 'stretch', items: [label('HANDLED BY'), text(mdSafe(s.agentName || 'Nobody assigned'), { spacing: 'None' })] },
        ],
      }],
    },
  ];
  if (comment) {
    body.push({ type: 'Container', style: 'emphasis', showBorder: true, roundedCorners: true, spacing: 'Medium', items: [label('COMMENT'), text(`"${mdSafe(comment)}"`, { spacing: 'Small' })] });
  }
  body.push(text(s.source === 'freshservice' ? 'From the FreshService satisfaction survey.' : 'From the Ticket Pulse "How did we do?" survey.', { size: 'Small', isSubtle: true, spacing: 'Small' }));
  return wrapCard(body, s.url ? [{ type: 'Action.OpenUrl', title: 'Open ticket', url: s.url }] : []);
}

export default { EVENT_META, OUTCOMES, ticketCard, approvalCard, digestCard, textCard, onCallStartCard, surveyResultCard, htmlToCardMarkdown, textToCardMarkdown, splitLong };

// ---------------------------------------------------------------- Autofill (QA 10-01 #3)

const AUTOFILL_PRIORITY_CHOICES = [
  { title: 'Low', value: '1' }, { title: 'Medium', value: '2' }, { title: 'High', value: '3' }, { title: 'Urgent', value: '4' },
];

/**
 * The Autofill card an agent gets back after sending the bot a screenshot or
 * a pasted chat. One card, updated in place through its life:
 *   stage 'reading'   - the AI is reading it
 *   stage 'ready'     - the proposal + small inputs + Create / Open / Discard
 *   stage 'error'     - plain words, plus the web link when it helps
 *   stage 'created'   - "Created TP-1234" + Open
 *   stage 'discarded' / 'expired'
 *
 * m: { draftId, t, workspaceName, otherWorkspaces: [{id,name}], canCreate, openUrl, ticketsUrl,
 *      subject, requesterName, requesterEmail, requesterCandidates: [{name,email}],
 *      categoryTop, categorySub, priority, descriptionMd, missing: [label], notes: [text],
 *      assignOptions: [{title,value}], assignDefault, requesterPickDefault, opened, ticketRef, ticketUrl, message, error, title }
 *
 * 5 Oct 2026: on a card that can create, "Open in Ticket Pulse" is an Execute
 * that saves the card's choices onto the draft first (a link cannot read the
 * inputs), then the card comes back with the link itself (opened: true).
 */
export function autofillCard(m = {}, stage = 'ready') {
  const data = { draftId: m.draftId, t: m.t };
  const sub = ['Autofill', m.workspaceName].filter(Boolean).join(' · ');

  if (stage === 'reading') {
    return wrapCard([
      banner({ title: 'Reading your message…', subline: sub, icon: '⏳', word: 'Autofill' }),
      text(m.message || 'Ticket Pulse is reading the text and pictures you sent. This takes a few seconds; the card fills in by itself.', { spacing: 'Medium' }),
    ], []);
  }
  if (stage === 'error') {
    const actions = [];
    if (m.openUrl) actions.push({ type: 'Action.OpenUrl', title: 'Open in Ticket Pulse', url: m.openUrl });
    else if (m.ticketsUrl) actions.push({ type: 'Action.OpenUrl', title: 'Open Ticket Pulse', url: m.ticketsUrl });
    return wrapCard([
      banner({ style: 'attention', title: m.title || 'Autofill could not help with that', subline: sub, icon: '⚠️', word: 'Autofill' }),
      text(m.error || 'Something went wrong.', { spacing: 'Medium' }),
    ], actions);
  }
  if (stage === 'created') {
    return wrapCard([
      banner({ style: 'good', title: `Created ${m.ticketRef || 'the ticket'}`, url: m.ticketUrl, subline: [m.subject ? clip(m.subject, 90) : null, m.workspaceName].filter(Boolean).join(' · '), icon: '✅', word: 'Created' }),
      text(m.message || 'The ticket is in Ticket Pulse with your pictures attached.', { spacing: 'Medium' }),
    ], m.ticketUrl ? [{ type: 'Action.OpenUrl', title: 'Open', url: m.ticketUrl }] : []);
  }
  if (stage === 'discarded' || stage === 'expired') {
    const expired = stage === 'expired';
    return wrapCard([
      banner({ style: 'emphasis', title: expired ? 'This draft has expired' : 'Discarded', subline: sub, icon: expired ? '⌛' : '🗑️', word: expired ? 'Expired' : 'Discarded' }),
      text(expired ? 'Drafts last 30 minutes. Send the pictures or text again for a fresh one.' : 'Nothing was created. Send the bot another screenshot or chat whenever you need a ticket.', { spacing: 'Medium' }),
    ], []);
  }

  // ---- ready
  const [pw, pc] = PRIORITY[m.priority] || ['Medium', 'Good'];
  const who = m.requesterName || m.requesterEmail
    ? `👤 ${mdSafe(m.requesterName || m.requesterEmail)}${m.requesterName && m.requesterEmail ? ` · ${m.requesterEmail}` : ''}`
    : '👤 Not sure yet';
  const cat = m.categoryTop
    ? `🗂️ ${mdSafe(m.categoryTop)}${m.categorySub ? ` › **${mdSafe(m.categorySub)}**` : ''}`
    : '🗂️ AI will classify it';
  const body = [
    banner({ title: m.subject || 'New ticket', subline: sub, icon: '✨', word: 'Autofill' }),
    {
      type: 'Container',
      showBorder: true,
      roundedCorners: true,
      spacing: 'Medium',
      items: [{
        type: 'ColumnSet',
        columns: [
          { type: 'Column', width: 'stretch', items: [label('REQUESTER'), text(who, { spacing: 'None' })] },
          { type: 'Column', width: 'stretch', items: [label('CATEGORY'), text(cat, { spacing: 'None' })] },
          { type: 'Column', width: 'auto', items: [label('PRIORITY'), text(`● ${pw}`, { color: pc, weight: 'Bolder', spacing: 'None', wrap: false })] },
        ],
      }],
    },
  ];
  if (m.descriptionMd) {
    const [head] = splitLong(m.descriptionMd, 600);
    body.push({ type: 'Container', style: 'emphasis', showBorder: true, roundedCorners: true, spacing: 'Medium', items: [label('DESCRIPTION'), text(head, { spacing: 'Small' })] });
  }
  if (m.missing?.length) body.push(text(`⚠️ **Still needed:** ${m.missing.join(', ')}`, { color: 'Warning', spacing: 'Medium' }));
  for (const n of m.notes || []) body.push(text(`ℹ️ ${n}`, { size: 'Small', isSubtle: true, spacing: 'Small' }));
  if (m.error) body.push(text(`⚠️ ${m.error}`, { color: 'Attention', spacing: 'Medium' }));
  if (m.opened) body.push(text('✅ **Your choices are saved.** Open Ticket Pulse to finish there; this card updates once the ticket exists.', { color: 'Good', spacing: 'Medium' }));

  const actions = [];
  if (m.opened && m.openUrl) actions.push({ type: 'Action.OpenUrl', title: 'Open in Ticket Pulse ↗', url: m.openUrl, style: 'positive' });
  if (m.canCreate) {
    // Small, pre-filled inputs: fix the obvious without leaving Teams.
    body.push({ type: 'Input.Text', id: 'subject', label: 'Subject', value: m.subject || '', maxLength: 500, spacing: 'Medium' });
    const picks = (m.requesterCandidates || []).filter((c) => c?.email);
    if (picks.length) {
      body.push({
        type: 'Input.ChoiceSet', id: 'requesterPick', label: 'Requester (a few people fit)', style: 'compact', placeholder: 'Pick the requester',
        ...(m.requesterPickDefault ? { value: m.requesterPickDefault } : {}),
        choices: picks.map((c) => ({ title: `${c.name || c.email} (${c.email})`, value: c.email })),
      });
    }
    body.push({ type: 'Input.Text', id: 'requesterEmail', label: picks.length ? '…or their e-mail' : 'Requester e-mail', value: m.requesterEmail || '', placeholder: 'name@company.com', style: 'Email' });
    body.push({
      type: 'ColumnSet',
      spacing: 'Small',
      columns: [
        { type: 'Column', width: 'stretch', items: [{ type: 'Input.ChoiceSet', id: 'priority', label: 'Priority', style: 'compact', value: String(m.priority || 2), choices: AUTOFILL_PRIORITY_CHOICES }] },
        { type: 'Column', width: 'stretch', items: [{ type: 'Input.ChoiceSet', id: 'assign', label: 'Assign to', style: 'filtered', value: m.assignDefault || 'me', choices: m.assignOptions?.length ? m.assignOptions : [{ title: 'Me', value: 'me' }] }] },
      ],
    });
    actions.push({ type: 'Action.Execute', title: 'Create ticket', verb: 'autofill.create', data, style: m.opened ? 'default' : 'positive' });
    if (!m.opened && m.openUrl) actions.push({ type: 'Action.Execute', title: 'Open in Ticket Pulse', verb: 'autofill.open', data });
  } else if (m.openUrl && !m.opened) {
    actions.push({ type: 'Action.OpenUrl', title: 'Open in Ticket Pulse', url: m.openUrl });
  }
  if (m.otherWorkspaces?.length) {
    actions.push({
      type: 'Action.ShowCard',
      title: 'Another workspace',
      card: {
        type: 'AdaptiveCard',
        body: [{ type: 'Input.ChoiceSet', id: 'workspaceId', label: 'Read it again for', style: 'compact', value: String(m.otherWorkspaces[0].id), choices: m.otherWorkspaces.map((w) => ({ title: w.name, value: String(w.id) })) }],
        actions: [{ type: 'Action.Execute', title: 'Read again', verb: 'autofill.rerun', data }],
      },
    });
  }
  actions.push({ type: 'Action.Execute', title: 'Discard', verb: 'autofill.discard', data, associatedInputs: 'none', mode: 'secondary' });
  return wrapCard(body, actions);
}

// ---------------------------------------------------------------- Teams assistant (5 Nov 2026)

/**
 * The answer card of the Teams assistant (plans/TEAMS_BOT_COMMANDS_PLAN.md).
 * Built by the server from tool rows, never from model text: the only free
 * text is `lead` (already checked: its numbers appear in the tool results).
 * a: {
 *   title, subline, icon, word, style,
 *   lead,                      one sentence under the banner
 *   sections: [{ heading, empty, rows: [{ title, line, right, rightColor, url }], more, moreUrl, moreLabel }],
 *   note,                      small print ("Answered without AI just now")
 *   links: [{ title, url }],   page links at the foot
 *   buttons: [Action.Execute], e.g. "Make a ticket from this"
 *   turnId,                    adds the Useful / Not right feedback buttons
 * }
 */
export const ASSISTANT_ROWS_SHOWN = 8;

export function assistantCard(a = {}) {
  const body = [banner({ style: a.style || 'accent', title: a.title || 'Ticket Pulse', subline: a.subline || null, icon: a.icon || '💬', word: a.word || 'Ask' })];
  if (a.lead) body.push(text(a.lead, { spacing: 'Medium' }));
  for (const [si, s] of (a.sections || []).entries()) {
    const items = [];
    if (s.heading) items.push(label(String(s.heading).toUpperCase()));
    const rows = (s.rows || []).slice(0, ASSISTANT_ROWS_SHOWN);
    if (!rows.length && s.empty) items.push(text(s.empty, { size: 'Small', isSubtle: true, spacing: 'Small' }));
    for (const r of rows) {
      items.push({
        type: 'ColumnSet',
        spacing: 'Small',
        ...(r.url ? { selectAction: { type: 'Action.OpenUrl', url: r.url, title: 'Open' } } : {}),
        columns: [
          {
            type: 'Column',
            width: 'stretch',
            items: [
              text(`**${mdSafe(clip(r.title, 90))}**`, { spacing: 'None' }),
              ...(r.line ? [text(mdSafe(clip(r.line, 140)), { size: 'Small', isSubtle: true, spacing: 'None' })] : []),
            ],
          },
          ...(r.right ? [{ type: 'Column', width: 'auto', verticalContentAlignment: 'Center', items: [text(r.right, { size: 'Small', spacing: 'None', wrap: false, color: r.rightColor || 'Default' })] }] : []),
        ],
      });
    }
    const hidden = Math.max(0, (Number(s.more) || 0) + Math.max(0, (s.rows || []).length - ASSISTANT_ROWS_SHOWN));
    if (hidden > 0) {
      items.push(text(s.moreUrl ? `…and ${hidden} more — [${s.moreLabel || 'see them all'}](${s.moreUrl})` : `…and ${hidden} more`, { size: 'Small', isSubtle: true, spacing: 'Small' }));
    }
    if (items.length) body.push({ type: 'Container', id: `s${si}`, spacing: 'Medium', separator: si > 0, items });
  }
  if (a.note) body.push(text(`ℹ️ ${a.note}`, { size: 'Small', isSubtle: true, spacing: 'Medium' }));
  const actions = [
    ...(a.buttons || []),
    ...(a.links || []).filter((l) => l?.url).slice(0, 3).map((l) => ({ type: 'Action.OpenUrl', title: l.title, url: l.url })),
  ];
  if (a.turnId) {
    actions.push({ type: 'Action.Execute', title: '👍 Useful', verb: 'assist.feedback', data: { turnId: a.turnId, value: 'useful' }, mode: 'secondary' });
    actions.push({ type: 'Action.Execute', title: '👎 Not right', verb: 'assist.feedback', data: { turnId: a.turnId, value: 'not_right' }, mode: 'secondary' });
  }
  return wrapCard(body, actions);
}

/** "Is this a request for IT, or a question for me?" — two buttons that carry the text. */
export function assistantUnsureCard(q) {
  const data = { q: String(q || '').slice(0, 600) };
  return wrapCard([
    banner({ title: 'Is this a request for IT, or a question for me?', subline: clip(q, 120), icon: '🤔', word: 'Ask' }),
    text('A request becomes a new ticket (you check it before it is created). A question gets an answer from your tickets, approvals and time away.', { size: 'Small', isSubtle: true, spacing: 'Medium' }),
  ], [
    { type: 'Action.Execute', title: '🎫 A request for IT', verb: 'assist.route', data: { ...data, choice: 'request' } },
    { type: 'Action.Execute', title: '💬 A question for you', verb: 'assist.route', data: { ...data, choice: 'question' } },
  ]);
}

/** What the assistant can do, with three example questions as buttons. */
export function assistantHelpCard({ examples = [], links = [], note = null } = {}) {
  return wrapCard([
    banner({ title: 'Ask me about your work', subline: 'Your tickets, approvals and time away, in plain words', icon: '💬', word: 'Ask' }),
    text('- **Approvals** — "show me the approvals waiting for me"\n- **Time away** — "any vacation requests I need to approve?", "how many vacation days do I have left?"\n- **Tickets** — "my overdue tickets", "status of TP-1042"\n- **Who is out** — "who\'s out today?"', { spacing: 'Medium' }),
    text('I only read: approve or decline from the approval card, and change tickets in Ticket Pulse. Paste a screenshot or a long chat and I fill in a new ticket for you.', { size: 'Small', isSubtle: true, spacing: 'Small' }),
    ...(note ? [text(`ℹ️ ${note}`, { size: 'Small', isSubtle: true, spacing: 'Small' })] : []),
  ], [
    ...examples.slice(0, 3).map((q) => ({ type: 'Action.Execute', title: q, verb: 'assist.ask', data: { q } })),
    ...links.filter((l) => l?.url).slice(0, 2).map((l) => ({ type: 'Action.OpenUrl', title: l.title, url: l.url })),
  ]);
}
