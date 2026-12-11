/**
 * "Who owes the next step?" — the requester reminder's guard (10 Dec 2026).
 * Pure: no imports, no I/O (the workflow engine and the definition validator
 * import it).
 *
 * A switch on the trigger node of a "Requester silent for N hours" workflow
 * (`nextStepCheck`: 'off' | 'shadow' | 'live'; missing = 'off', so every
 * workflow saved before it existed behaves as it did). It lives on the
 * trigger because the reminder template has no condition step, and the
 * trigger is where this workflow's own settings (hours, statuses, clock) are.
 *
 * Before such a workflow fires for a ticket, the time-trigger worker asks the
 * model ONE question (followUpNudgeService.whoOwesNextStep) and puts the
 * answer on the event as event.extra.nextStep = { owes, workDone,
 * confidence }. At the trigger step:
 *   live    owes 'team' at high confidence → the run stops right there (no
 *           reminder, nothing else) and the worker writes the nudge: one
 *           private note, an alert to the assignee, a drafted reply when the
 *           work is done.
 *   shadow  the run goes on and the reminder is sent as before; the ticket
 *           history records what Live would have done.
 * Anything else (owes 'requester' / 'unclear', medium or low confidence, an
 * error, a timeout, the spend limit, no answer at all) → the run goes on
 * exactly as before.
 */
export const NEXT_STEP_CHECK_MODES = Object.freeze(['off', 'shadow', 'live']);
export const NEXT_STEP_TRIGGER = 'ticket.requester_silent_for';
export const NEXT_STEP_OWES = Object.freeze(['requester', 'team', 'unclear']);

/** The switch as set on a trigger node; anything unknown is 'off'. */
export function nextStepCheckMode(triggerData) {
  const mode = triggerData?.nextStepCheck;
  return mode === 'shadow' || mode === 'live' ? mode : 'off';
}

/** Does the model's answer say the team owes the next step, without doubt? */
export function teamOwesForSure(judgement) {
  return Boolean(judgement) && judgement.owes === 'team' && judgement.confidence === 'high';
}

/**
 * What the trigger step does with the answer on the event: null (nothing,
 * the run goes on as before) or { mode, stop, workDone, configured, dryRun? }.
 * A preview / mock run never stops (it reports Shadow).
 */
export function nextStepGuardEffect(triggerData, event, { dryRun = false } = {}) {
  const configured = nextStepCheckMode(triggerData);
  if (configured === 'off') return null;
  if (event?.type && event.type !== NEXT_STEP_TRIGGER) return null;
  const judgement = event?.extra?.nextStep;
  if (!teamOwesForSure(judgement)) return null;
  const mode = configured === 'live' && !dryRun ? 'live' : 'shadow';
  return {
    mode,
    configured,
    stop: mode === 'live',
    workDone: judgement.workDone === true,
    ...(dryRun ? { dryRun: true } : {}),
  };
}

/** The run's step note when the guard stops a reminder. */
export function nextStepStopSummary(effect) {
  return effect?.workDone
    ? 'the team owes the next step: our last message promised an update and an internal note says the work is done, so the requester is not reminded; the run stops here and the owner gets a nudge instead'
    : 'the team owes the next step (our last message promised an update or the work is still with us), so the requester is not reminded; the run stops here and the owner gets a nudge instead';
}

export default {
  NEXT_STEP_CHECK_MODES, NEXT_STEP_TRIGGER, NEXT_STEP_OWES, nextStepCheckMode, teamOwesForSure, nextStepGuardEffect, nextStepStopSummary,
};
