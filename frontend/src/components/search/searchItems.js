/**
 * Search results page: every row becomes an "item" with the address it leads
 * to (`href`, a real link) and `open({ newTab })` for the keyboard; ticket
 * rows also have `preview()` (the peek panel, QA 12-21). Where a
 * row goes depends on who is looking (agents never get a technician page they
 * would be bounced from) and on the row's workspace (another workspace
 * switches first, then opens the ticket).
 *
 * ctx: { canOpenTechnician, currentWorkspaceId, peek(ticketId), navigate(path, opts),
 *        switchWorkspace(id, { landOn }), from, history }
 */
import { viewAllSearch } from '../tickets/TicketSearchBox';

function openNewTab(href) {
  window.open(href, '_blank', 'noopener');
}

function otherWorkspace(row, ctx) {
  return Boolean(row?.workspaceId && ctx.currentWorkspaceId && Number(row.workspaceId) !== Number(ctx.currentWorkspaceId));
}

function ticketItem(kind, row, ticketId, ctx, keyPrefix) {
  const href = `/tickets/${ticketId}`;
  const elsewhere = otherWorkspace(row, ctx);
  return {
    key: `${keyPrefix}-${row.workspaceId || 'w'}-${row.id}`,
    kind,
    row,
    href,
    elsewhere,
    // QA 12-21: a click (or Enter) opens the full ticket at once — client-side, no reload.
    open: ({ newTab = false } = {}) => {
      if (elsewhere) { ctx.switchWorkspace(Number(row.workspaceId), { landOn: href }); return; }
      if (newTab) { openNewTab(href); return; }
      ctx.navigate(href);
    },
    // The preview (peek) panel: the row's eye button, Space or Shift+Enter.
    // A row from another workspace has no peek here: it switches and opens.
    preview: () => {
      if (elsewhere) { ctx.switchWorkspace(Number(row.workspaceId), { landOn: href }); return; }
      ctx.peek(ticketId);
    },
  };
}

/**
 * The Tickets list filtered by a text on the search's own scope: every status
 * and the same created window the search counted (the last 12 months, or All
 * time for `history: 'all'`) — so the person's stored list window (7 / 90 days)
 * never hides rows the search promised.
 */
export function ticketsTextHref(text, { history } = {}) {
  return `/tickets?${viewAllSearch(text, { allTime: history === 'all' })}`;
}

/** The results page for a text, on the scope the header dropdown showed ({ scope: 'all'|'ws', history: 'all'|'recent' }). */
export function searchPageHref(text, { scope, history } = {}) {
  const params = new URLSearchParams();
  params.set('q', String(text || '').trim());
  if (scope === 'all') params.set('scope', 'all');
  if (history === 'all') params.set('history', 'all');
  return `/search?${params.toString()}`;
}

/**
 * May this viewer open /technician/:id? Exactly DashboardRoute's rule
 * (AdminRoute.jsx): a non-agent with view-tier access, or anyone the Dashboard
 * grant lets in (`viewOnly`). An agent with an admin workspace role is still
 * bounced unless granted.
 */
export function canOpenTechnicianPage({ user, opsTier, dashboardViewOnly }) {
  return (user?.role !== 'agent' && Boolean(opsTier)) || Boolean(dashboardViewOnly);
}

/** Modified or middle click: leave it to the browser (new tab / window). */
export function isModifiedClick(e) {
  return Boolean(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || (e.button !== undefined && e.button !== 0));
}

function linkItem(kind, row, key, href, ctx, state = undefined) {
  return {
    key,
    kind,
    row,
    href,
    open: ({ newTab = false } = {}) => {
      if (newTab) { openNewTab(href); return; }
      ctx.navigate(href, state ? { state } : undefined);
    },
  };
}

/** A row link's click: plain click → item.open(); modified click → the browser's new tab. */
export function rowClick(item) {
  return (e) => {
    if (!item.elsewhere && isModifiedClick(e)) return;
    e.preventDefault();
    item.open();
  };
}

export function agentHref(agent, canOpenTechnician) {
  return canOpenTechnician ? `/technician/${agent.id}` : `/tickets?assignee=${encodeURIComponent(agent.id)}`;
}

/** Items for one area's rows, in order. */
export function itemsFor(areaId, rows, ctx) {
  const list = rows || [];
  switch (areaId) {
  case 'tickets':
    return list.map((t) => ticketItem('ticket', t, t.id, ctx, 't'));
  case 'similar':
    return list.map((t) => ticketItem('similar', t, t.id, ctx, 'm'));
  case 'conversations':
    return list.map((c) => ticketItem('conversation', c, c.ticketId, ctx, 'c'));
  case 'knowledge':
    return list.map((a) => linkItem('knowledge', a, `k-${a.id}`, `/knowledge/articles/${a.id}`, ctx));
  case 'requesters':
    return list.map((r) => linkItem('requester', r, `r-${r.id}`, `/requesters/${r.id}`, ctx, { from: ctx.from }));
  case 'agents':
    return list.map((a) => ({ ...linkItem('agent', a, `a-${a.id}`, agentHref(a, ctx.canOpenTechnician), ctx), plain: !ctx.canOpenTechnician }));
  case 'tasks':
    return list.map((task) => linkItem('task', task, `task-${task.id}`, `/tickets/${task.ticket?.id}?tab=tasks`, ctx));
  case 'departments':
    return list.map((d) => linkItem('department', d, `d-${d.name}`, ticketsTextHref(d.name, { history: ctx.history }), ctx));
  case 'pages':
    return list.map((p) => linkItem('page', p, `p-${p.id}`, p.path, ctx));
  default:
    return [];
  }
}

/**
 * The "Go to" band: at most three confident destinations — the ticket whose
 * ref was typed exactly, the best Knowledge article (fit ≥ 0.6), the best
 * page or setting (label match score ≥ 80).
 */
export function goToItems({ ref, tickets, knowledge, pages }, ctx) {
  const out = [];
  if (ref) {
    const hit = (tickets || []).find((t) => String(t.displayRef || '').toLowerCase() === ref.label.toLowerCase());
    if (hit) out.push({ ...ticketItem('ticket', hit, hit.id, ctx, 'g-t'), goto: 'ticket' });
  }
  const article = (knowledge || [])[0];
  if (article && Number(article.score) >= 0.6) {
    out.push({ ...linkItem('knowledge', article, `g-k-${article.id}`, `/knowledge/articles/${article.id}`, ctx), goto: 'knowledge' });
  }
  const page = (pages || [])[0];
  if (page && Number(page.score) >= 80) {
    out.push({ ...linkItem('page', page, `g-p-${page.id}`, page.path, ctx), goto: 'page' });
  }
  return out.slice(0, 3);
}
