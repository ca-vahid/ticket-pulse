import { BrowserRouter, Routes, Route, Navigate, useNavigate, useParams } from 'react-router-dom';
import { Suspense, useEffect } from 'react';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { WorkspaceProvider, useWorkspace } from './contexts/WorkspaceContext';
import { DashboardProvider } from './contexts/DashboardContext';
import { SettingsProvider } from './contexts/SettingsContext';
import { ThemeProvider } from './contexts/ThemeContext';
import { LayoutProvider } from './contexts/LayoutContext';
import UsageTracker from './components/UsageTracker';
// Every page is its own chunk (perf plan Phase 2C): see routes/lazyPages.js.
import {
  Login, WorkspacePicker, Dashboard, TechnicianDetailNew, Settings, Visuals, TimelineExplorer,
  AssignmentReview, Analytics, WorkflowsPage, SummitTaxonomyWorkshop, SummitVote, SummitReport,
  PublicTicketStatus, PublicTicketEscalation, PublicTicketUrgency, PublicTicketFeedback, PublicUrgentAck,
  MyCompetencies, Notifications, ProfilePage, Tickets, TicketCreate, MailReview,
  TicketDetail, TicketAiRunView, TicketShortLink, ApprovalsInbox, Knowledge, Onboarding, Availability, OnCall,
  PublicApprovalDecision, PublicApprovalReply, RequesterDetail, SearchResults,
} from './routes/lazyPages';
import { looksLikeTicketRef, RESERVED_FIRST_SEGMENTS } from './utils/ticketShortLink';
import RouteFallback from './components/nav/RouteFallback';
import DemoModeBanner from './components/DemoModeBanner';
import HolidayMoment from './holiday/HolidayMoment';
import HolidaySanta from './holiday/HolidaySanta';
import CoverRequestBanner from './components/onCall/CoverRequestBanner';
import ViewAsBanner from './components/ViewAsControl';
import ErrorBoundary from './components/ErrorBoundary';
import EmailHealthBanner from './components/EmailHealthBanner';
import SyncHealthBanner from './components/SyncHealthBanner';
import UpdateAvailableBanner from './components/UpdateAvailableBanner';
import CommandPalette from './components/CommandPalette';
import AdminRoute, {
  BounceTo, DashboardRoute, LoadingScreen, ViewRoute,
} from './components/nav/AdminRoute';
import { consumePostLoginPath } from './utils/postLoginRedirect';
import AccessBounceToast from './components/nav/AccessBounceToast';
import V4Splash from './components/v4/V4Splash';
import { homePathFor, useWorkspaceRole } from './components/nav/navDestinations';

/*
 * Role model (v3.7.02, QA 08-24 #3): the former ProtectedRoute (any member)
 * is gone — every page beyond Tickets/Approvals is workspace-admin only and
 * sits behind AdminRoute (components/nav/AdminRoute.jsx). Viewers, reviewers
 * and agents share the ticket surface via TicketsRoute.
 */

/**
 * Tickets Route wrapper — like ProtectedRoute but agents are first-class:
 * they reach /tickets with a workspace resolved from their technician profile.
 */
function TicketsRoute({ children }) {
  const { isAuthenticated, isLoading } = useAuth();
  const { isWorkspaceSelected, availableWorkspaces, isHydrated } = useWorkspace();

  if (isLoading || !isHydrated) return <LoadingScreen />;

  if (!isAuthenticated) {
    return <BounceTo to="/login" />;
  }

  if (!isWorkspaceSelected && availableWorkspaces.length !== 1) {
    return <BounceTo to="/workspace" />;
  }

  return children;
}

/**
 * Public Route wrapper — sends an already signed-in user home. Home is role
 * aware (homePathFor): admins → /dashboard, everyone else → /tickets, and it
 * waits for workspace hydration so the role is known rather than guessed.
 */
function PublicRoute({ children }) {
  const { user, isAuthenticated, isLoading } = useAuth();
  const { isHydrated } = useWorkspace();
  const wsRole = useWorkspaceRole();

  if (isLoading || (isAuthenticated && !isHydrated)) return <LoadingScreen />;

  if (isAuthenticated) {
    return <Navigate to={consumePostLoginPath() || homePathFor(user, wsRole)} replace />;
  }

  return children;
}

function AgentRoute({ children }) {
  const { isAuthenticated, isLoading } = useAuth();

  if (isLoading) return <LoadingScreen />;

  if (!isAuthenticated) {
    return <BounceTo to="/login" />;
  }

  return children;
}

function HomeRedirect() {
  const { user, isAuthenticated, isLoading } = useAuth();
  const { isHydrated } = useWorkspace();
  const wsRole = useWorkspaceRole();

  if (isLoading || (isAuthenticated && !isHydrated)) return <LoadingScreen />;

  if (!isAuthenticated) return <Navigate to="/login" replace />;
  return <Navigate to={homePathFor(user, wsRole)} replace />;
}

/**
 * Short ticket links (14 Oct 2026): /TP-1876, /1876, /it/1876, /it/TP-1876. Every
 * page has a fixed first segment, and React Router ranks those above these
 * patterns, so no existing address changes. Anything that is not a ticket number
 * goes home, as the catch-all always did.
 */
function ShortLinkOrHome() {
  const { ref, wsSlug } = useParams();
  if (!looksLikeTicketRef(ref)) return <HomeRedirect />;
  if (wsSlug && RESERVED_FIRST_SEGMENTS.has(String(wsSlug).toLowerCase())) return <HomeRedirect />;
  return (
    <TicketsRoute>
      <TicketShortLink />
    </TicketsRoute>
  );
}

function AuthCallback() {
  const { user, isAuthenticated, isLoading } = useAuth();
  const { isHydrated } = useWorkspace();
  const wsRole = useWorkspaceRole();
  const navigate = useNavigate();

  useEffect(() => {
    if (!isLoading && isAuthenticated && isHydrated) {
      // Back to the page the visitor was sent to before SSO, if we know it.
      navigate(consumePostLoginPath() || homePathFor(user, wsRole), { replace: true });
    }
    if (!isLoading && !isAuthenticated) {
      const timer = setTimeout(() => {
        navigate('/login', { replace: true });
      }, 5000);
      return () => clearTimeout(timer);
    }
  }, [isAuthenticated, isLoading, isHydrated, navigate, user, wsRole]);

  return <LoadingScreen label="Completing sign-in..." />;
}

/**
 * The routed tree's crash guard plus ONE Suspense boundary for every lazy page
 * (perf plan Phase 2C). The fallback keeps the shell's footprint while a page
 * chunk loads; a chunk that fails to load lands in the ErrorBoundary after
 * lazyRoute's single guarded reload.
 */
function RouteBoundary({ children }) {
  return (
    <ErrorBoundary>
      <Suspense fallback={<RouteFallback />}>{children}</Suspense>
    </ErrorBoundary>
  );
}

function App() {
  return (
    <ThemeProvider>
      <LayoutProvider>
        <BrowserRouter>
          <AuthProvider>
            <WorkspaceProvider>
              <DashboardProvider>
                <SettingsProvider>
                  {/* Top-level crash guard (QA 08-07 #10): a render throw anywhere
                  in the routed tree shows a recoverable fallback card instead
                  of white-screening ("the page refreshed itself"). */}
                  <RouteBoundary>
                    <Routes>
                      {/* Public Routes */}
                      <Route
                        path="/login"
                        element={
                          <PublicRoute>
                            <Login />
                          </PublicRoute>
                        }
                      />

                      {/* Workspace Selection (authenticated but no workspace yet) */}
                      <Route
                        path="/workspace"
                        element={
                          <WorkspacePicker />
                        }
                      />

                      <Route
                        path="/summit/vote/:token"
                        element={<SummitVote />}
                      />

                      <Route
                        path="/summit/report/:token"
                        element={<SummitReport />}
                      />

                      <Route
                        path="/ticket-status/:token"
                        element={<PublicTicketStatus />}
                      />

                      <Route
                        path="/ticket-escalation/:token"
                        element={<PublicTicketEscalation />}
                      />

                      <Route
                        path="/ticket-urgency/:token"
                        element={<PublicTicketUrgency />}
                      />

                      <Route
                        path="/ack/:token"
                        element={<PublicUrgentAck />}
                      />

                      <Route
                        path="/feedback/:token"
                        element={<PublicTicketFeedback />}
                      />

                      <Route
                        path="/approval/:token"
                        element={<PublicApprovalDecision />}
                      />

                      <Route
                        path="/approval-reply/:token"
                        element={<PublicApprovalReply />}
                      />

                      <Route
                        path="/my-competencies"
                        element={
                          <AgentRoute>
                            <MyCompetencies />
                          </AgentRoute>
                        }
                      />

                      <Route
                        path="/mail-alerts"
                        element={
                          <AgentRoute>
                            <Notifications />
                          </AgentRoute>
                        }
                      />
                      {/* The page is "Mail & alerts"; the old address keeps working (23 Sep 2026). */}
                      <Route path="/notifications" element={<Navigate to="/mail-alerts" replace />} />

                      <Route
                        path="/profile"
                        element={
                          <AgentRoute>
                            <ProfilePage />
                          </AgentRoute>
                        }
                      />

                      {/* Native ticketing (agents are first-class here) */}
                      <Route
                        path="/tickets"
                        element={
                          <TicketsRoute>
                            <Tickets />
                          </TicketsRoute>
                        }
                      />
                      <Route
                        path="/tickets/new"
                        element={
                          <TicketsRoute>
                            <TicketCreate />
                          </TicketsRoute>
                        }
                      />
                      <Route
                        path="/approvals"
                        element={
                          <TicketsRoute>
                            <ApprovalsInbox />
                          </TicketsRoute>
                        }
                      />
                      {/* Each Approvals tab has its own URL (all | categories) so F5 stays put. */}
                      <Route
                        path="/approvals/:tab"
                        element={
                          <TicketsRoute>
                            <ApprovalsInbox />
                          </TicketsRoute>
                        }
                      />
                      {/* Held e-mail with the AI's suggestion (Tickets -> Mail review). */}
                      <Route
                        path="/tickets/mail-review"
                        element={
                          <TicketsRoute>
                            <MailReview />
                          </TicketsRoute>
                        }
                      />
                      <Route path="/tickets/grouped" element={<Navigate to="/tickets?view=grouped" replace />} />
                      <Route
                        path="/tickets/:id"
                        element={
                          <TicketsRoute>
                            <TicketDetail />
                          </TicketsRoute>
                        }
                      />
                      {/* QA 12-08 #5: read-only AI run (the server gates it by role and workspace level). */}
                      <Route
                        path="/tickets/:id/ai-run/:runId"
                        element={
                          <TicketsRoute>
                            <TicketAiRunView />
                          </TicketsRoute>
                        }
                      />

                      {/* Knowledge + Auto-help: each tab (and an open article/playbook/run) has its own URL. */}
                      <Route
                        path="/knowledge"
                        element={
                          <ViewRoute>
                            <Knowledge />
                          </ViewRoute>
                        }
                      />
                      <Route
                        path="/knowledge/:tab/:itemId?"
                        element={
                          <ViewRoute>
                            <Knowledge />
                          </ViewRoute>
                        }
                      />

                      {/* Onboarding / Offboarding (HR lifecycle): admin-only; the page itself
                          says so when the server has not enabled it for this workspace. */}
                      <Route
                        path="/onboarding/:tab?"
                        element={
                          <AdminRoute>
                            <Onboarding />
                          </AdminRoute>
                        }
                      />

                      {/* Vacation Pulse (was Availability; native Vacation Tracker replacement):
                          every signed-in person, agents included; the page gates Approvals /
                          Settings itself. /vacation-pulse is an alias of the same page (MEGA
                          11-14 Part J); links the app writes stay /availability/... */}
                      <Route
                        path="/availability/:tab?"
                        element={
                          <TicketsRoute>
                            <Availability />
                          </TicketsRoute>
                        }
                      />
                      <Route
                        path="/vacation-pulse/:tab?"
                        element={
                          <TicketsRoute>
                            <Availability />
                          </TicketsRoute>
                        }
                      />

                      {/* On-call (urgent response): the rotation and cover requests. Every
                          signed-in member of the workspace, agents included; read-only. */}
                      <Route
                        path="/on-call"
                        element={
                          <TicketsRoute>
                            <OnCall />
                          </TicketsRoute>
                        }
                      />

                      {/* Admin-only routes (v3.7.02 role lockdown). The Dashboard
                          and its technician pages also open, read only, for the
                          agents an admin listed (QA 11-19 item 2). */}
                      <Route
                        path="/dashboard"
                        element={
                          <DashboardRoute>
                            <Dashboard />
                          </DashboardRoute>
                        }
                      />

                      <Route
                        path="/technician/:id"
                        element={
                          <DashboardRoute>
                            <TechnicianDetailNew />
                          </DashboardRoute>
                        }
                      />

                      <Route
                        path="/requesters/:id"
                        element={
                          <TicketsRoute>
                            <RequesterDetail />
                          </TicketsRoute>
                        }
                      />

                      {/* Search results page (Dec 2026): every area search finds; same guard as Tickets. */}
                      <Route
                        path="/search"
                        element={
                          <TicketsRoute>
                            <SearchResults />
                          </TicketsRoute>
                        }
                      />

                      <Route
                        path="/settings"
                        element={
                          <AdminRoute>
                            <Settings />
                          </AdminRoute>
                        }
                      />

                      <Route
                        path="/visuals"
                        element={
                          <AdminRoute>
                            <Visuals />
                          </AdminRoute>
                        }
                      />

                      <Route
                        path="/timeline"
                        element={
                          <ViewRoute>
                            <TimelineExplorer />
                          </ViewRoute>
                        }
                      />

                      <Route
                        path="/analytics"
                        element={
                          <ViewRoute>
                            <Analytics />
                          </ViewRoute>
                        }
                      />

                      <Route
                        path="/analytics/category-map"
                        element={
                          <ViewRoute>
                            <Analytics view="category-map" />
                          </ViewRoute>
                        }
                      />

                      <Route
                        path="/workflows"
                        element={
                          <AdminRoute>
                            <WorkflowsPage />
                          </AdminRoute>
                        }
                      />
                      <Route
                        path="/workflows/:tab"
                        element={
                          <AdminRoute>
                            <WorkflowsPage />
                          </AdminRoute>
                        }
                      />

                      <Route
                        path="/summit-taxonomy"
                        element={
                          <AdminRoute>
                            <SummitTaxonomyWorkshop />
                          </AdminRoute>
                        }
                      />

                      <Route
                        path="/assignments"
                        element={
                          <AdminRoute>
                            <AssignmentReview />
                          </AdminRoute>
                        }
                      />
                      <Route
                        path="/assignments/:tab"
                        element={
                          <AdminRoute>
                            <AssignmentReview />
                          </AdminRoute>
                        }
                      />
                      <Route
                        path="/assignments/run/:runId"
                        element={
                          <AdminRoute>
                            <AssignmentReview />
                          </AdminRoute>
                        }
                      />
                      <Route
                        path="/assignments/history/:historyRunId"
                        element={
                          <AdminRoute>
                            <AssignmentReview />
                          </AdminRoute>
                        }
                      />
                      <Route
                        path="/assignments/live/:ticketId"
                        element={
                          <AdminRoute>
                            <AssignmentReview />
                          </AdminRoute>
                        }
                      />
                      <Route
                        path="/assignments/competency-run/:competencyRunId"
                        element={
                          <AdminRoute>
                            <AssignmentReview />
                          </AdminRoute>
                        }
                      />
                      <Route
                        path="/assignments/competency-live/:analyzeTechId"
                        element={
                          <AdminRoute>
                            <AssignmentReview />
                          </AdminRoute>
                        }
                      />

                      {/* Auth callback */}
                      <Route
                        path="/auth/callback"
                        element={<AuthCallback />}
                      />

                      {/* Default Route */}
                      <Route path="/" element={<HomeRedirect />} />

                      <Route path="/:ref" element={<ShortLinkOrHome />} />
                      <Route path="/:wsSlug/:ref" element={<ShortLinkOrHome />} />

                      {/* 404 Catch-all */}
                      <Route path="*" element={<HomeRedirect />} />
                    </Routes>
                  </RouteBoundary>
                  <DemoModeBanner />
                  <CoverRequestBanner />
                  <ViewAsBanner />
                  {/* Admin health banners share one bottom-left stack so email +
                  stale-sync warnings never overlap each other. */}
                  {/* Phones (12 Oct 2026): above the bottom tab bar, not on top of it. */}
                  <div className="fixed bottom-3 left-3 z-[9998] flex flex-col gap-2 max-md:bottom-[calc(4.75rem+env(safe-area-inset-bottom,0px))] max-md:right-3">
                    <SyncHealthBanner />
                    <EmailHealthBanner />
                    <UpdateAvailableBanner />
                  </div>
                  <AccessBounceToast />
                  <V4Splash />
                  <HolidayMoment />
                  <HolidaySanta />
                  <CommandPalette />
                  <UsageTracker />
                </SettingsProvider>
              </DashboardProvider>
            </WorkspaceProvider>
          </AuthProvider>
        </BrowserRouter>
      </LayoutProvider>
    </ThemeProvider>
  );
}

export default App;
