import { useId } from 'react';

/**
 * "What non-admins see about AI assignment" (QA 12-08 #5). A short radio
 * list; each level includes the ones above it. Reviewers and admins always
 * see everything, so this only shapes Standard, Read-only and Basic access.
 * Built on the 4.4.43 switch: the server keeps ai_suggestions_for_basic in
 * step (Hidden = off, anything else = on).
 */
export const AI_VISIBILITY_OPTIONS = Object.freeze([
  {
    level: 0,
    label: 'Hidden',
    example: 'An unassigned ticket reads as plainly Unassigned. No suggestion, no AI runs.',
  },
  {
    level: 1,
    label: 'Top 3 suggestions',
    example: 'Names in rank order, without scores: 1 Rowan Example, 2 Sam Ortiz, 3 Lee Park.',
  },
  {
    level: 2,
    label: '+ the AI’s reasoning',
    example: '“Closed four VPN tickets this month and works from the Vancouver office.”',
  },
  {
    level: 3,
    label: '+ link to the full run',
    example: 'Pipeline stages and a read-only view of the whole run.',
  },
]);

export default function AiVisibilitySetting({ value, onChange, disabled = false }) {
  const name = useId();
  const headingId = `${name}-label`;
  const current = Number.isInteger(Number(value)) ? Number(value) : 1;
  // A div radiogroup, not a fieldset: the settings list draws a divider on
  // each row's top border, which a <legend> would notch.
  return (
    <div className="py-3" role="radiogroup" aria-labelledby={headingId} data-testid="ai-visibility-setting">
      <h4 id={headingId} className="text-sm font-medium text-foreground">What non-admins see about AI assignment</h4>
      <p className="mt-0.5 mb-2 text-xs text-muted-foreground">
        For Standard, Read-only and Basic access members. Reviewers and admins always see everything. Nobody below reviewer sees match scores.
      </p>
      <div className="space-y-1">
        {AI_VISIBILITY_OPTIONS.map((opt) => {
          const checked = current === opt.level;
          return (
            <label
              key={opt.level}
              className={`flex cursor-pointer items-start gap-2.5 rounded-lg px-2.5 py-2 transition-colors ${checked ? 'bg-primary/5 dark:bg-primary/10' : 'hover:bg-muted/60'}`}
            >
              <input
                type="radio"
                name={name}
                value={opt.level}
                checked={checked}
                disabled={disabled}
                onChange={() => onChange?.(opt.level)}
                className="tp-focus-ring mt-0.5 h-4 w-4 flex-none accent-[hsl(var(--primary))]"
                data-testid={`ai-visibility-${opt.level}`}
              />
              <span className="min-w-0">
                <span className={`block text-sm ${checked ? 'font-semibold text-foreground' : 'text-foreground/85'}`}>{opt.label}</span>
                <span className="block text-xs text-muted-foreground">{opt.example}</span>
              </span>
            </label>
          );
        })}
      </div>
    </div>
  );
}
