import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Activity, CheckCircle2, Hand, ShieldAlert,
} from 'lucide-react';
import { publicUrgentAckAPI } from '../services/api';
import { rememberPostLoginPath } from '../utils/postLoginRedirect';

/**
 * QA 12-21: the "I'm on it" link of an urgent alert (e-mail, Teams card,
 * text). Opening the link only shows the ticket; the person presses the button
 * to mark it (mail scanners open links, so a GET never marks anything). The
 * signed token names the ticket and the person it was sent to: anyone else —
 * a forwarded link, a ticket that has moved on, a signed-in colleague — sees
 * "Only the person it's assigned to can mark this".
 *
 * Review round 1: an e-mail or Teams link asks the owner to sign in first (the
 * page comes back here after sign-in); a text link works signed out but expires
 * within the hour.
 *
 * A public page: always light (`.tp-light`), tokens only, works on a phone.
 */

const unwrap = (response) => response?.data ?? response ?? null;

function Shell({ children }) {
  return (
    <div className="tp-light min-h-screen bg-background px-4 py-10 text-foreground sm:py-16">
      <main className="mx-auto w-full max-w-md rounded-2xl border border-border bg-card p-6 shadow-soft sm:p-8">
        <p className="mb-5 text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">Ticket Pulse · Urgent ticket</p>
        {children}
      </main>
    </div>
  );
}

function TicketLine({ ticket }) {
  if (!ticket?.ref) return null;
  return (
    <p className="mb-3 text-sm text-muted-foreground">
      <span className="font-mono font-semibold text-foreground">{ticket.ref}</span>
      {ticket.subject ? <span> · {ticket.subject}</span> : null}
    </p>
  );
}

export default function PublicUrgentAck() {
  const { token } = useParams();
  const navigate = useNavigate();
  const [state, setState] = useState({ loading: true, data: null, error: null });
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);

  useEffect(() => {
    let alive = true;
    publicUrgentAckAPI.get(token)
      .then((res) => { if (alive) setState({ loading: false, data: unwrap(res), error: null }); })
      .catch((err) => { if (alive) setState({ loading: false, data: null, error: err?.message || 'This link could not be read.' }); });
    return () => { alive = false; };
  }, [token]);

  const press = async () => {
    if (busy) return;
    setBusy(true);
    try {
      setResult({ ok: true, ...unwrap(await publicUrgentAckAPI.submit(token)) });
    } catch (err) {
      if (err?.code === 'sign_in_required') setState((s) => ({ ...s, data: { ...(s.data || {}), state: 'sign_in', message: err.message } }));
      else setResult({ ok: false, message: err?.message || 'That did not work. Try again, or open the ticket in Ticket Pulse.' });
    } finally {
      setBusy(false);
    }
  };

  if (state.loading) {
    return (
      <Shell>
        <p className="flex items-center gap-2 text-muted-foreground" role="status">
          <Activity className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          Opening the link…
        </p>
      </Shell>
    );
  }

  const data = state.data;
  if (result?.ok && result.acknowledged) {
    return (
      <Shell>
        <TicketLine ticket={data?.ticket} />
        <div className="flex items-start gap-3" role="status" data-testid="urgent-ack-done">
          <CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0 text-emerald-600" aria-hidden="true" />
          <div>
            <h1 className="text-xl font-bold">{result.already ? 'Already marked' : "Thanks — you're on it"}</h1>
            <p className="mt-1 text-[15px] text-foreground/85">The clock has stopped. The ticket stays with you and nobody else was told.</p>
          </div>
        </div>
      </Shell>
    );
  }

  const refusal = !data ? state.error : (data.state === 'invalid' || data.state === 'not_owner' ? data.message : null);
  const afterPress = result && !(result.ok && result.acknowledged) ? (result.message || 'Nothing to stop just now.') : null;
  if (refusal) {
    return (
      <Shell>
        <TicketLine ticket={data?.ticket} />
        <div className="flex items-start gap-3" role="alert" data-testid="urgent-ack-refused">
          <ShieldAlert className="mt-0.5 h-6 w-6 shrink-0 text-amber-600" aria-hidden="true" />
          <div>
            <h1 className="text-xl font-bold">{data?.state === 'not_owner' ? 'Not yours to mark' : 'This link cannot be used'}</h1>
            <p className="mt-1 text-[15px] text-foreground/85">{refusal}</p>
          </div>
        </div>
      </Shell>
    );
  }

  if (data?.state === 'sign_in') {
    const signIn = () => { rememberPostLoginPath(`/ack/${token}`); navigate('/login'); };
    return (
      <Shell>
        <TicketLine ticket={data?.ticket} />
        <h1 className="text-xl font-bold">Sign in to mark it</h1>
        <p className="mt-1 text-[15px] text-foreground/85" data-testid="urgent-ack-sign-in">{data.message}</p>
        <button
          type="button"
          onClick={signIn}
          className="tp-focus-ring mt-6 inline-flex min-h-[48px] w-full items-center justify-center rounded-xl bg-primary px-5 text-base font-semibold text-primary-foreground hover:bg-primary/90"
        >
          Sign in
        </button>
      </Shell>
    );
  }

  const first = data?.ticket?.ownerFirstName;
  return (
    <Shell>
      <TicketLine ticket={data?.ticket} />
      <h1 className="text-2xl font-bold leading-tight">{first ? `${first}, are you on it?` : 'Are you on it?'}</h1>
      <p className="mt-2 text-[15px] text-foreground/85">
        Press the button to stop the urgent clock. The ticket stays with you and nobody else is told.
      </p>
      <button
        type="button"
        onClick={press}
        disabled={busy}
        data-testid="urgent-ack-press"
        className="tp-focus-ring mt-6 inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-emerald-700 px-5 text-base font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
      >
        <Hand className="h-5 w-5" aria-hidden="true" />
        {busy ? 'Marking…' : "I'm on it"}
      </button>
      {afterPress && <p role="alert" className="mt-3 text-sm text-destructive">{afterPress}</p>}
    </Shell>
  );
}
