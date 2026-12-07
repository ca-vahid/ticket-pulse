/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { Suspense } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

// Perf Phase 2C: every routed page is its own chunk. Each route must show the
// Suspense fallback (the shell's footprint, or a plain light spinner on the
// public token pages) and then the page. Pages are mocked: this pins the
// routing + lazy + fallback contract, not the pages themselves.
vi.mock('../components/nav/SideRail', () => ({ default: () => <nav aria-label="Primary navigation" /> }));
vi.mock('../pages/Login', () => ({ default: () => <h1>Login page</h1> }));
vi.mock('../pages/WorkspacePicker', () => ({ default: () => <h1>WorkspacePicker page</h1> }));
vi.mock('../pages/Dashboard', () => ({ default: () => <h1>Dashboard page</h1> }));
vi.mock('../pages/TechnicianDetailNew', () => ({ default: () => <h1>TechnicianDetailNew page</h1> }));
vi.mock('../pages/Settings', () => ({ default: () => <h1>Settings page</h1> }));
vi.mock('../pages/Visuals', () => ({ default: () => <h1>Visuals page</h1> }));
vi.mock('../pages/TimelineExplorer', () => ({ default: () => <h1>TimelineExplorer page</h1> }));
vi.mock('../pages/AssignmentReview', () => ({ default: () => <h1>AssignmentReview page</h1> }));
vi.mock('../pages/Analytics', () => ({ default: () => <h1>Analytics page</h1> }));
vi.mock('../pages/WorkflowsPage', () => ({ default: () => <h1>WorkflowsPage page</h1> }));
vi.mock('../pages/SummitTaxonomyWorkshop', () => ({ default: () => <h1>SummitTaxonomyWorkshop page</h1> }));
vi.mock('../pages/SummitVote', () => ({ default: () => <h1>SummitVote page</h1> }));
vi.mock('../pages/SummitReport', () => ({ default: () => <h1>SummitReport page</h1> }));
vi.mock('../pages/PublicTicketStatus', () => ({ default: () => <h1>PublicTicketStatus page</h1> }));
vi.mock('../pages/PublicTicketEscalation', () => ({ default: () => <h1>PublicTicketEscalation page</h1> }));
vi.mock('../pages/PublicTicketUrgency', () => ({ default: () => <h1>PublicTicketUrgency page</h1> }));
vi.mock('../pages/PublicTicketFeedback', () => ({ default: () => <h1>PublicTicketFeedback page</h1> }));
vi.mock('../pages/PublicApprovalDecision', () => ({ default: () => <h1>PublicApprovalDecision page</h1> }));
vi.mock('../pages/PublicApprovalReply', () => ({ default: () => <h1>PublicApprovalReply page</h1> }));
vi.mock('../pages/MyCompetencies', () => ({ default: () => <h1>MyCompetencies page</h1> }));
vi.mock('../pages/Notifications', () => ({ default: () => <h1>Notifications page</h1> }));
vi.mock('../pages/ProfilePage', () => ({ default: () => <h1>ProfilePage page</h1> }));
vi.mock('../pages/Tickets', () => ({ default: () => <h1>Tickets page</h1> }));
vi.mock('../pages/TicketCreate', () => ({ default: () => <h1>TicketCreate page</h1> }));
vi.mock('../pages/MailReview', () => ({ default: () => <h1>MailReview page</h1> }));
vi.mock('../pages/TicketDetail', () => ({ default: () => <h1>TicketDetail page</h1> }));
vi.mock('../pages/TicketShortLink', () => ({ default: () => <h1>TicketShortLink page</h1> }));
vi.mock('../pages/ApprovalsInbox', () => ({ default: () => <h1>ApprovalsInbox page</h1> }));
vi.mock('../pages/Knowledge', () => ({ default: () => <h1>Knowledge page</h1> }));
vi.mock('../pages/Onboarding', () => ({ default: () => <h1>Onboarding page</h1> }));
vi.mock('../pages/Availability', () => ({ default: () => <h1>Availability page</h1> }));
vi.mock('../pages/OnCall', () => ({ default: () => <h1>OnCall page</h1> }));
vi.mock('../pages/RequesterDetail', () => ({ default: () => <h1>RequesterDetail page</h1> }));

const lazyPages = await import('./lazyPages');
const { pageForPath, prefetchRoute, resetPrefetchedForTests } = lazyPages;
const { default: RouteFallback, isPlainFallbackPath, isBareFallbackPath } = await import('../components/nav/RouteFallback');

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetPrefetchedForTests({ enabled: false });
});

// One address per page (each page chunk loads once per test run, so each is
// opened first here). [address, page, fallback variant]
const ROUTES = [
  ['/login', 'Login', 'light'],
  ['/workspace', 'WorkspacePicker', 'light'],
  ['/dashboard', 'Dashboard', 'shell'],
  ['/technician/42', 'TechnicianDetailNew', 'shell'],
  ['/settings', 'Settings', 'shell'],
  ['/visuals', 'Visuals', 'shell'],
  ['/timeline', 'TimelineExplorer', 'shell'],
  ['/assignments/run/9', 'AssignmentReview', 'shell'],
  ['/analytics/category-map', 'Analytics', 'shell'],
  ['/workflows/library', 'WorkflowsPage', 'shell'],
  ['/summit-taxonomy', 'SummitTaxonomyWorkshop', 'shell'],
  ['/summit/vote/tok-1', 'SummitVote', 'light'],
  ['/summit/report/tok-2', 'SummitReport', 'light'],
  ['/ticket-status/tok-3', 'PublicTicketStatus', 'light'],
  ['/ticket-escalation/tok-4', 'PublicTicketEscalation', 'light'],
  ['/ticket-urgency/tok-5', 'PublicTicketUrgency', 'light'],
  ['/feedback/tok-6', 'PublicTicketFeedback', 'light'],
  ['/approval/tok-7', 'PublicApprovalDecision', 'light'],
  ['/approval-reply/tok-8', 'PublicApprovalReply', 'light'],
  ['/my-competencies', 'MyCompetencies', 'bare'],
  ['/mail-alerts', 'Notifications', 'bare'],
  ['/profile', 'ProfilePage', 'bare'],
  ['/tickets', 'Tickets', 'shell'],
  ['/tickets/new', 'TicketCreate', 'shell'],
  ['/tickets/mail-review', 'MailReview', 'shell'],
  ['/tickets/1234', 'TicketDetail', 'shell'],
  ['/approvals/categories', 'ApprovalsInbox', 'shell'],
  ['/knowledge/articles/12', 'Knowledge', 'shell'],
  ['/onboarding/people', 'Onboarding', 'shell'],
  ['/vacation-pulse/team', 'Availability', 'shell'],
  ['/on-call', 'OnCall', 'shell'],
  ['/requesters/77', 'RequesterDetail', 'shell'],
];

function renderRoute(path, Page) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Suspense fallback={<RouteFallback />}>
        <Routes>
          <Route path="*" element={<Page />} />
        </Routes>
      </Suspense>
    </MemoryRouter>,
  );
}

describe('lazy routes render their fallback, then the page', () => {
  test.each(ROUTES)('%s → %s (%s fallback)', async (path, name, variant) => {
    const Page = pageForPath(path);
    expect(Page).toBe(lazyPages[name]);
    renderRoute(path, Page);

    const fallback = screen.getByTestId('route-fallback');
    expect(screen.getByRole('status')).toHaveTextContent('Loading...');
    expect(fallback).toHaveAttribute('data-variant', variant);
    if (variant === 'shell') {
      // Signed-in pages keep the shell's footprint: the rail stays put.
      expect(fallback).toHaveClass('md:pl-[58px]');
      expect(screen.getByRole('navigation', { name: 'Primary navigation' })).toBeInTheDocument();
    } else {
      // Public token pages, sign-in and the picker stay light; the agent's own
      // pages (no rail) follow the theme. Neither shows chrome.
      expect(fallback.classList.contains('tp-light')).toBe(variant === 'light');
      expect(screen.queryByRole('navigation', { name: 'Primary navigation' })).not.toBeInTheDocument();
    }

    expect(await screen.findByRole('heading', { name: `${name} page` })).toBeInTheDocument();
    expect(screen.queryByTestId('route-fallback')).not.toBeInTheDocument();
  });

  test('a page whose chunk is already in mounts straight away (no fallback)', () => {
    renderRoute('/tickets', pageForPath('/tickets'));
    expect(screen.queryByTestId('route-fallback')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Tickets page' })).toBeInTheDocument();
  });
});

describe('pageForPath', () => {
  test('the most specific ticket address wins', () => {
    expect(pageForPath('/tickets/new')).toBe(lazyPages.TicketCreate);
    expect(pageForPath('/tickets/mail-review')).toBe(lazyPages.MailReview);
    expect(pageForPath('/tickets/88')).toBe(lazyPages.TicketDetail);
    expect(pageForPath('/tickets')).toBe(lazyPages.Tickets);
    expect(pageForPath('/tickets?view=board')).toBe(lazyPages.Tickets);
  });

  test('aliases share a page; unknown addresses prefetch nothing', () => {
    expect(pageForPath('/availability')).toBe(lazyPages.Availability);
    expect(pageForPath('/vacation-pulse')).toBe(lazyPages.Availability);
    expect(pageForPath('/analytics')).toBe(lazyPages.Analytics);
    expect(pageForPath('/')).toBeNull();
    expect(pageForPath('/TP-1876')).toBeNull();
  });
});

describe('prefetchRoute (nav intent)', () => {
  test('loads each page chunk at most once per tab, however often the rail is hovered', () => {
    resetPrefetchedForTests({ enabled: true });
    const spy = vi.spyOn(lazyPages.OnCall, 'preload');
    prefetchRoute('/on-call');
    prefetchRoute('/on-call');
    prefetchRoute('/on-call');
    expect(spy).toHaveBeenCalledTimes(1);
  });

  test('stays off in unit tests unless switched on', () => {
    resetPrefetchedForTests({ enabled: false });
    const spy = vi.spyOn(lazyPages.Knowledge, 'preload');
    prefetchRoute('/knowledge');
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('isBareFallbackPath', () => {
  test('the agent pages without a rail get the bare fallback', () => {
    for (const p of ['/my-competencies', '/mail-alerts', '/profile', '/notifications']) expect(isBareFallbackPath(p)).toBe(true);
    for (const p of ['/tickets', '/profiles', '/dashboard', '/login']) expect(isBareFallbackPath(p)).toBe(false);
  });
});

describe('isPlainFallbackPath', () => {
  test('public, sign-in and picker addresses are plain; app pages are not', () => {
    for (const p of ['/login', '/workspace', '/auth/callback', '/ticket-status/x', '/approval/x', '/approval-reply/x', '/feedback/x', '/summit/vote/x']) {
      expect(isPlainFallbackPath(p)).toBe(true);
    }
    for (const p of ['/tickets', '/approvals', '/dashboard', '/workspaces', '/settings']) {
      expect(isPlainFallbackPath(p)).toBe(false);
    }
  });
});
