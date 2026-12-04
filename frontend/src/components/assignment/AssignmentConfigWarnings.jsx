import { Link } from 'react-router-dom';
import { AlertTriangle, Eye, Users } from 'lucide-react';

/**
 * QA 12-03 #2: why the AI "does nothing". Facilities had Auto-Assign and
 * Auto-Categorize on while the pipeline itself was off, Shadow on, and nobody
 * with a competency — three silent reasons, now said at the top of the panel.
 */

// Sub-switches that only act through pipeline runs.
const NEEDS_PIPELINE = [
  ['autoAssign', 'Auto-Assign'],
  ['autoCategorizeEnabled', 'Auto-Categorize'],
  ['autoCloseNoise', 'Auto-Close Noise'],
];

function joinNames(names) {
  if (names.length <= 1) return names[0] || '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * The warnings that apply, in order. Pure, so the conditions are testable.
 *   config    the panel's form state (unsaved edits included)
 *   coverage  { activeTechnicians, withCompetencies } from GET /assignment/config, or null
 *   saved     the config as last loaded or saved — what the server runs on.
 *             "The AI is off" reads this, so it stays true until a save;
 *             defaults to `config`.
 */
export function configWarnings(config, coverage, { saved = config } = {}) {
  if (!config) return [];
  const live = saved || config;
  const out = [];
  const onNames = NEEDS_PIPELINE.filter(([key]) => Boolean(live[key])).map(([, name]) => name);
  if (!live.isEnabled && onNames.length) {
    out.push({
      key: 'pipeline_off',
      tone: 'amber',
      text: `The AI is off for this workspace. ${joinNames(onNames)} ${onNames.length === 1 ? 'does' : 'do'} nothing until Enable Assignment Pipeline is on.`,
      // No button once the form already has it on: the next line says to save.
      action: config.isEnabled ? null : 'turn_on',
    });
  }
  if (config.isEnabled && !live.isEnabled) {
    out.push({ key: 'unsaved_enable', tone: 'amber', text: 'The pipeline is switched on but not saved. Use Save Configuration at the bottom to keep it.' });
  }
  if (config.dryRunMode) {
    const categories = config.autoCategorizeEnabled ? ', and fills in categories' : '';
    // While the pipeline is off nothing runs at all, so the Shadow line speaks of "once on".
    const lead = config.isEnabled ? 'Shadow: the AI suggests' : 'Shadow: once on, the AI suggests';
    out.push({ key: 'shadow', tone: 'muted', text: `${lead} but never assigns${categories}. Turn Shadow off to let it assign.` });
  }
  if (coverage && Number(coverage.activeTechnicians) > 0 && Number(coverage.withCompetencies) === 0) {
    out.push({
      key: 'no_competencies',
      tone: 'amber',
      text: 'No one in this workspace has competencies yet, so the AI can’t match tickets to people.',
      action: 'competencies',
    });
  }
  return out;
}

const ICONS = { pipeline_off: AlertTriangle, unsaved_enable: AlertTriangle, shadow: Eye, no_competencies: Users };

export default function AssignmentConfigWarnings({ config, coverage, saved = null, onTurnOn }) {
  const warnings = configWarnings(config, coverage, { saved: saved || config });
  if (!warnings.length) return null;
  return (
    <div className="space-y-1.5" role="status" aria-label="Why the AI may not act">
      {warnings.map((w) => {
        const Icon = ICONS[w.key] || AlertTriangle;
        const tone = w.tone === 'amber'
          ? 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-100'
          : 'border-border bg-muted/50 text-foreground/85';
        return (
          <div key={w.key} data-warning={w.key} className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-sm ${tone}`}>
            <Icon className="mt-0.5 h-4 w-4 flex-shrink-0" aria-hidden="true" />
            <p className="min-w-0 flex-1">
              {w.text}
              {w.action === 'competencies' && (
                <>
                  {' '}
                  <Link to="/assignments/competencies" className="tp-focus-ring rounded font-semibold underline underline-offset-2">
                    Add them in Competencies.
                  </Link>
                </>
              )}
            </p>
            {w.action === 'turn_on' && onTurnOn && (
              <button
                type="button"
                onClick={onTurnOn}
                className="tp-focus-ring flex-shrink-0 rounded-md px-2 py-0.5 text-sm font-semibold underline underline-offset-2 hover:no-underline"
              >
                Turn it on
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
