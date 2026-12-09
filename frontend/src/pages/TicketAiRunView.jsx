import { useEffect, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { Activity, ArrowLeft, Eye } from 'lucide-react';
import AppHeader from '../components/AppHeader';
import PipelineRunDetail from '../components/assignment/PipelineRunDetail';
import { ticketsAPI } from '../services/api';
import { useWorkspace } from '../contexts/WorkspaceContext';

/**
 * Read-only view of one AI assignment run, opened from the ticket's AI runs
 * card ("Full run in Assignment Review") by anyone who is not a workspace
 * admin (QA 12-08 #5). Reviewers see the whole run; everyone else only when
 * the workspace allows it (level 3) — the server decides and scrubs, this
 * page renders what it gets. Nothing here changes anything.
 */
export default function TicketAiRunView() {
  const { id, runId } = useParams();
  const location = useLocation();
  const { currentWorkspace } = useWorkspace();
  const workspaceTimezone = currentWorkspace?.defaultTimezone || 'America/Vancouver';
  const [run, setRun] = useState(null);
  const [state, setState] = useState('loading'); // loading | ready | refused | error
  const [message, setMessage] = useState(null);
  const backTo = location.state?.returnTo || `/tickets/${id}?tab=ai`;

  useEffect(() => {
    let cancelled = false;
    setState('loading');
    ticketsAPI.getAiRun(id, runId)
      .then((res) => {
        if (cancelled) return;
        setRun(res?.data || null);
        setState(res?.data ? 'ready' : 'error');
      })
      .catch((err) => {
        if (cancelled) return;
        const status = err?.response?.status ?? err?.status;
        setMessage(err?.message || null);
        setState(status === 403 ? 'refused' : 'error');
      });
    return () => { cancelled = true; };
  }, [id, runId]);

  return (
    <div className="tp-tickets-backdrop min-h-screen md:pl-[var(--tp-rail-w,58px)]">
      <AppHeader activePage="tickets" />
      <main className="mx-auto max-w-6xl px-4 py-5 sm:px-6">
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <Link
            to={backTo}
            aria-label="Back to the ticket"
            className="tp-focus-ring rounded-lg border border-border bg-card p-2 text-muted-foreground shadow-subtle hover:bg-muted hover:text-foreground"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          </Link>
          <div className="min-w-0">
            <h1 className="text-base font-semibold text-foreground">AI run</h1>
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground" data-testid="ai-run-readonly-note">
              <Eye className="h-3.5 w-3.5" aria-hidden="true" /> Read-only. Decisions are made on the ticket.
            </p>
          </div>
        </div>

        {state === 'loading' && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Activity className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading the run…
          </p>
        )}
        {state === 'refused' && (
          <div className="tp-card rounded-xl p-5 text-sm text-muted-foreground" role="status" data-testid="ai-run-refused">
            Your workspace does not show full AI runs to your role. The ticket&rsquo;s AI &amp; Routing tab shows what is shared.
          </div>
        )}
        {state === 'error' && (
          <div className="tp-card rounded-xl p-5 text-sm text-destructive" role="alert">
            {message || 'Could not load this AI run.'}
          </div>
        )}
        {state === 'ready' && run && (
          <div className="tp-card rounded-xl p-4 sm:p-5">
            <PipelineRunDetail run={run} onDecide={null} deciding={false} isAdmin={false} readOnly workspaceTimezone={workspaceTimezone} />
          </div>
        )}
      </main>
    </div>
  );
}
