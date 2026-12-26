export const AI_PROVIDER_ANTHROPIC = 'anthropic';
export const AI_PROVIDER_OPENAI = 'openai';

export const AI_PROVIDERS = [AI_PROVIDER_ANTHROPIC, AI_PROVIDER_OPENAI];

export const AI_OPERATIONS = [
  'assignment_pipeline',
  'competency_analysis',
  'daily_review',
  'daily_review_consolidation',
  'ticket_reclassification',
  'calendar_leave',
  'autoresponse_classification',
  'autoresponse_generation',
  'notification_workflow_generation',
  // On-demand agent-facing thread summary (ticketSummaryService).
  'ticket_thread_summary',
  // Requester-sentiment classification (gap plan 2 P5.1) — cheap tier.
  'requester_sentiment',
  // Ticket grouping (11 Oct 2026): "does this sender repeat itself?" and "is this the same request?" - cheap tier.
  'ticket_grouping',
  // Analytics Reports narrative (feedback 07-14) — meeting-brief writing.
  'analytics_report',
  // Autofill intake extraction (Phase AF): multimodal — pasted text + screenshots
  // → proposed ticket fields. Requires a vision-capable model (see
  // supportsVision / modelSupportsVision); deliberately NOT on the Haiku tier.
  'ticket_intake_extract',
  // Auto-help (plans/AUTO_HELP_PLAN.md): playbook-grounded first answers,
  // tool loop over knowledge articles / resolved tickets. Shadow-only in P0.
  'auto_help',
  // "When a requester replies" (14 Oct 2026): does a reply to a closed ticket
  // only say thanks? One short classification per reply the keyword fast path
  // misses — cheap tier, its own monthly limit (requesterReplyReopenService).
  'requester_reply_check',
  // Requester follow-up judgement (10 Dec 2026): the harder reply and
  // follow-up questions that need context, not just the reply's words: "did
  // the requester confirm it's done?" (with what we last sent them and the
  // owner's notes since), "who owes the next step?" before a requester
  // reminder goes out, and "does this internal note say the work is done?".
  // Sonnet tier (a Haiku 5.5 reading reopened a ticket the requester had just
  // called closed). Shares the reply-reading monthly limit
  // (requesterReplyReopenService.budgetState counts both operations).
  'requester_reply_judgement',
  // Confluence -> Knowledge (QA 10-23 #4): the nightly sync files new pages
  // into the library and the hierarchy check labels page trees (Sonnet), the
  // one-time import runs at higher effort (Opus by default) because its
  // articles go straight into the library. Their own cost lines.
  'knowledge_confluence',
  'knowledge_confluence_import',
  // Teams assistant (plans/TEAMS_BOT_COMMANDS_PLAN.md, 5 Nov 2026): people ask
  // the bot in plain words; a cheap model picks one of six read-only tools and
  // the server builds the answer card. Haiku 5.5 with GPT-6 Luna as the
  // fallback (product decision, 5 Nov). Its own cost line and monthly cap per workspace.
  'teams_assistant',
  // Mail triage (plans/MAIL_TRIAGE_PLAN.md, 11 Nov 2026): one short judgement per
  // held e-mail (add to a ticket, new ticket, no ticket, unsure). Economy tier:
  // Haiku 5.5 with GPT-6 Luna as the fallback. Its own cost line and monthly cap per workspace.
  'mail_triage',
  // Composer writing help (12 Nov 2026): the agent's own draft text, one small
  // rewrite at a time (tidy, shorter, tone, translate, notes to reply). Economy
  // tier, its own cost line, per-person rate limit in composerAssistService.
  'composer_assist',
  // Cross-training (QA 12-15 #2): one short "what level does this request
  // need?" question when a ticket reached a covered category during its run.
  // Its own label so a failure never marks the assignment pipeline's provider
  // unhealthy; the model follows the assignment model when the row is created.
  'cross_training_level',
];

// Sonnet 5.6 (26 Dec 2026: same $2/$10 price as Sonnet 5.5) is the default.
// Sonnet 5.5, Sonnet 5 and Sonnet 4.6 stay selectable in the settings
// dropdown for opt-back.
export const DEFAULT_ANTHROPIC_MODEL = 'claude-sonnet-5-6';
export const SONNET_5_5_MODEL = 'claude-sonnet-5-5';
export const SONNET_5_MODEL = 'claude-sonnet-5';
export const SONNET_4_6_MODEL = 'claude-sonnet-4-6';
// Haiku 5.5 (7 Oct 2026): $0.10/M in, $0.50/M out up to 100K-token prompts
// ($0.50/$2.50 above), cache read $0.01, write $0.125. Tools, forced
// tool_choice, thinking 'disabled' and images verified live 16 Oct 2026; it
// rejects `temperature` (400 "deprecated for this model").
export const HAIKU_5_5_MODEL = 'claude-haiku-5-5';
// GPT-6.2 Sol is the OpenAI default since 26 Dec 2026: same $2/M in, $10/M
// out, $0.10 cached reads and request rules as GPT-6.1 Sol (checked live),
// which stays selectable. GPT-6 Sol is retired: saved settings that name it
// read as the default (alias below) and it is no longer offered.
export const DEFAULT_OPENAI_MODEL = 'gpt-6.2-sol';
export const GPT_6_1_SOL_MODEL = 'gpt-6.1-sol';
export const RETIRED_GPT_6_SOL_MODEL = 'gpt-6-sol';
export const OPENAI_ECONOMY_MODEL = 'gpt-6-luna';

/**
 * Per-model request rules for OpenAI (30 Sep 2026): GPT-6.1 and 6.2 reject
 * reasoning.effort 'none' (400 unsupported_value; supports low … max), which
 * our JSON calls ask for — it runs at 'low' instead. Other models unchanged.
 */
const OPENAI_MIN_REASONING = [['gpt-6.1', 'low'], ['gpt-6.2', 'low']];
/**
 * GPT-6.1 and 6.2 also reject `temperature` (400 "Unsupported parameter", seen in
 * the 30 Sep replay of IT's workflow e-mails) — it is left out for them.
 */
const OPENAI_NO_TEMPERATURE = ['gpt-6.1', 'gpt-6.2'];
export function openAiOmitsTemperature(model) {
  const m = String(model || '').toLowerCase();
  return OPENAI_NO_TEMPERATURE.some((prefix) => m.startsWith(prefix));
}

export function openAiReasoningFor(model, requested) {
  const effort = requested?.effort;
  const rule = OPENAI_MIN_REASONING.find(([prefix]) => String(model || '').toLowerCase().startsWith(prefix));
  if (!rule || (effort !== 'none' && effort !== 'minimal')) return requested;
  return { ...requested, effort: rule[1] };
}
// The small classifiers (sentiment, grouping, reply check, reclassification,
// leave) run on Haiku 5.5 since 16 Oct 2026 (Vahid): same answers as Haiku
// 4.5 in a live check at about a tenth of the price. Haiku 4.5 stays selectable.
export const HAIKU_4_5_MODEL = 'claude-haiku-4-5-20251001';
export const DEFAULT_RECLASSIFICATION_MODEL = HAIKU_5_5_MODEL;
// Opus 5.6 ($4/$20) since 26 Dec 2026; Opus 4.8 ($5/$25) stays selectable.
export const DEFAULT_OPUS_MODEL = 'claude-opus-5-6';
export const OPUS_4_8_MODEL = 'claude-opus-4-8';

const ALL_OPERATIONS = new Set(AI_OPERATIONS);

const LEGACY_MODEL_ALIASES = new Map([
  ['claude-sonnet-4-6-20260217', SONNET_4_6_MODEL],
  // Saved settings from before the Opus 4.8 launch follow the current Opus.
  ['claude-opus-4-7', DEFAULT_OPUS_MODEL],
  ['gpt-5.1', DEFAULT_OPENAI_MODEL],
  ['gpt-5', DEFAULT_OPENAI_MODEL],
  ['gpt-5-mini', DEFAULT_OPENAI_MODEL],
  ['gpt-5-nano', DEFAULT_OPENAI_MODEL],
  // Saved settings created while gpt-5.5 / gpt-5.6-sol were the default read
  // as GPT-6 Sol (23 Sep 2026). The settings rows themselves are rewritten by
  // scripts/migrate-openai-models-gpt6.mjs so Settings shows what runs.
  ['gpt-5.5', DEFAULT_OPENAI_MODEL],
  ['gpt-5.6-sol', DEFAULT_OPENAI_MODEL],
  // GPT-6 Sol retired 16 Oct 2026: saved settings read as the default
  // (scripts/migrate-openai-models-gpt61.mjs rewrites the rows themselves).
  [RETIRED_GPT_6_SOL_MODEL, DEFAULT_OPENAI_MODEL],
  // gpt-5.6-luna is NOT aliased: it runs as ws2's assignment fallback and Luna 6
  // has not been shadow-tested on assignment (plans/AI_MODEL_COST_PLAN.md §3).
]);

export const MODEL_METADATA = [
  {
    provider: AI_PROVIDER_ANTHROPIC,
    model: DEFAULT_ANTHROPIC_MODEL,
    label: 'Claude Sonnet 5.6',
    operations: AI_OPERATIONS,
    supportsStreaming: true,
    supportsTools: true,
    supportsJson: true,
    supportsThinking: false,
    supportsVision: true,
    costNotes: 'Default quality model for assignment automation. Same price as Sonnet 5.5.',
  },
  {
    provider: AI_PROVIDER_ANTHROPIC,
    model: SONNET_5_5_MODEL,
    label: 'Claude Sonnet 5.5',
    operations: AI_OPERATIONS,
    supportsStreaming: true,
    supportsTools: true,
    supportsJson: true,
    supportsThinking: false,
    supportsVision: true,
    costNotes: 'Previous Sonnet default; kept selectable for opt-back.',
  },
  {
    provider: AI_PROVIDER_ANTHROPIC,
    model: SONNET_5_MODEL,
    label: 'Claude Sonnet 5',
    operations: AI_OPERATIONS,
    supportsStreaming: true,
    supportsTools: true,
    supportsJson: true,
    supportsThinking: false,
    supportsVision: true,
    costNotes: 'Older Sonnet; kept selectable for opt-back.',
  },
  {
    provider: AI_PROVIDER_ANTHROPIC,
    model: SONNET_4_6_MODEL,
    label: 'Claude Sonnet 4.6',
    operations: AI_OPERATIONS,
    supportsStreaming: true,
    supportsTools: true,
    supportsJson: true,
    supportsThinking: false,
    supportsVision: true,
    costNotes: 'Previous-generation Sonnet; kept selectable for opt-back.',
  },
  {
    provider: AI_PROVIDER_ANTHROPIC,
    model: HAIKU_4_5_MODEL,
    label: 'Claude Haiku 4.5',
    // Explicit allow-list: the cheap tier never sees image-bearing ops
    // (ticket_intake_extract stays out on purpose).
    operations: ['ticket_reclassification', 'calendar_leave', 'requester_sentiment', 'ticket_grouping', 'requester_reply_check'],
    supportsStreaming: false,
    supportsTools: false,
    supportsJson: true,
    supportsThinking: false,
    supportsVision: false,
    costNotes: 'Lower-cost batch and classification model.',
  },
  {
    provider: AI_PROVIDER_ANTHROPIC,
    model: HAIKU_5_5_MODEL,
    label: 'Claude Haiku 5.5 (Economy)',
    operations: AI_OPERATIONS,
    supportsStreaming: true,
    supportsTools: true,
    supportsJson: true,
    supportsThinking: false,
    supportsVision: true,
    costNotes: 'Economy Claude ($0.10/M in, $0.50/M out up to 100K-token prompts; $0.50/$2.50 above). Tools and images. Shadow-test before using it for assignment.',
  },
  {
    provider: AI_PROVIDER_ANTHROPIC,
    model: DEFAULT_OPUS_MODEL,
    label: 'Claude Opus 5.6 (Expensive)',
    operations: AI_OPERATIONS,
    supportsStreaming: true,
    supportsTools: true,
    supportsJson: true,
    supportsThinking: true,
    supportsVision: true,
    costNotes: 'Strongest Claude here ($4/M in, $20/M out), twice the price of Sonnet; use selectively for workflows that justify the extra cost.',
  },
  {
    provider: AI_PROVIDER_ANTHROPIC,
    model: OPUS_4_8_MODEL,
    label: 'Claude Opus 4.8 (Expensive)',
    operations: AI_OPERATIONS,
    supportsStreaming: true,
    supportsTools: true,
    supportsJson: true,
    supportsThinking: true,
    supportsVision: true,
    costNotes: 'Previous Opus ($5/M in, $25/M out); kept selectable for opt-back.',
  },
  {
    provider: AI_PROVIDER_OPENAI,
    model: DEFAULT_OPENAI_MODEL,
    label: 'GPT-6.2 Sol',
    operations: AI_OPERATIONS,
    supportsStreaming: false,
    supportsTools: true,
    supportsJson: true,
    supportsThinking: true,
    supportsVision: true,
    costNotes: 'Default OpenAI model ($2/M in, $10/M out, cached reads $0.10): same price as GPT-6.1 Sol. Runs at reasoning low or higher, without temperature.',
  },
  {
    provider: AI_PROVIDER_OPENAI,
    model: GPT_6_1_SOL_MODEL,
    label: 'GPT-6.1 Sol',
    operations: AI_OPERATIONS,
    supportsStreaming: false,
    supportsTools: true,
    supportsJson: true,
    supportsThinking: true,
    supportsVision: true,
    costNotes: 'Previous OpenAI default (same price); kept selectable for opt-back.',
  },
  {
    provider: AI_PROVIDER_OPENAI,
    model: OPENAI_ECONOMY_MODEL,
    label: 'GPT-6 Luna (Economy)',
    operations: AI_OPERATIONS,
    supportsStreaming: false,
    supportsTools: true,
    supportsJson: true,
    supportsThinking: true,
    supportsVision: true,
    costNotes: 'Economy model ($0.10/M in, $0.50/M out): drafting and classification. Not for assignment until shadow-tested — GPT-5.6 Luna over-dismissed invoices as noise (Aug 2026).',
  },
  {
    provider: AI_PROVIDER_OPENAI,
    model: 'gpt-5.6-luna',
    label: 'GPT-5.6 Luna (legacy economy)',
    operations: AI_OPERATIONS,
    supportsStreaming: false,
    supportsTools: true,
    supportsJson: true,
    supportsThinking: true,
    // Luna accepts text + image input like Sol (same 5.6 family, per OpenAI's
    // model page) — the economy tier is a valid autofill fallback.
    supportsVision: true,
    // Priced Jul 30 2026 after OpenAI's 80% cut: $0.20/M input, $1.20/M output
    // (vs Sonnet 5 $3/$15) — ~90% cheaper on the Accounting workload profile.
    costNotes: 'Economy model for high-volume workspaces (e.g. invoice triage). ~10x cheaper than Sonnet-class; suited to classification and lightweight agentic runs, not the hardest reasoning.',
  },
];

export function normalizeProvider(provider, fallbackProvider = AI_PROVIDER_ANTHROPIC) {
  const value = String(provider || '').trim().toLowerCase();
  return AI_PROVIDERS.includes(value) ? value : fallbackProvider;
}

export function isAnthropicModel(model) {
  const value = String(model || '').trim().toLowerCase();
  return value.startsWith('claude-');
}

export function isOpenAiModel(model) {
  const value = String(model || '').trim().toLowerCase();
  return (
    value.startsWith('gpt-')
    || value.startsWith('o1')
    || value.startsWith('o3')
    || value.startsWith('o4-')
  );
}

export function providerForModel(model, fallbackProvider = null) {
  const normalized = normalizeModelAlias(model);
  if (isAnthropicModel(normalized)) return AI_PROVIDER_ANTHROPIC;
  if (isOpenAiModel(normalized)) return AI_PROVIDER_OPENAI;
  return fallbackProvider;
}

export function normalizeModelAlias(model) {
  const value = String(model || '').trim();
  if (!value) return value;
  return LEGACY_MODEL_ALIASES.get(value) || value;
}

export function shouldOmitAnthropicTemperature(model) {
  const normalized = normalizeModelAlias(model);
  const value = String(normalized || '').trim().toLowerCase();
  if (value === OPUS_4_8_MODEL || value.startsWith(`${OPUS_4_8_MODEL}-`)) return true;
  if (value === 'claude-opus-5' || value.startsWith('claude-opus-5-')) return true;
  // Sonnet 5, 5.5 and 5.6 (claude-sonnet-5-*) reject non-default sampling
  // params (400), unlike Sonnet 4.6.
  // Haiku 5.5 too (400 "temperature is deprecated for this model", 16 Oct 2026).
  return value === 'claude-sonnet-5' || value.startsWith('claude-sonnet-5-') || value === HAIKU_5_5_MODEL || value.startsWith(`${HAIKU_5_5_MODEL}-`);
}

/**
 * Request shape a Claude model accepts (Sonnet 5.5 migration, 28 Sep 2026).
 * Sonnet 5.5, Opus 5.5 and Fable 5.1 reject `thinking: {type: 'disabled'}`
 * (400; the lowest setting is `between_tools` on Sonnet 5.5, adaptive at low
 * effort on the others) and forced `tool_choice` ('any' / 'tool').
 * Sonnet 5.6 and Opus 5.6 (26 Dec 2026) also reject `between_tools`: thinking
 * is always on, and it counts toward max_tokens (see alwaysThinkingRequest).
 * @returns {{ thinkingOff: object|null, forcedToolChoice: boolean, alwaysThinks: boolean }}
 *   thinkingOff: what to send for "no up-front thinking" (null = omit the field)
 */
export function anthropicRequestRules(model) {
  const value = String(normalizeModelAlias(model) || '').trim().toLowerCase();
  const is = (id) => value === id || value.startsWith(`${id}-`);
  if (is('claude-sonnet-5-5')) return { thinkingOff: { type: 'between_tools' }, forcedToolChoice: false, alwaysThinks: false };
  if (ALWAYS_THINKING_MODELS.some(is)) return { thinkingOff: null, forcedToolChoice: false, alwaysThinks: true };
  return { thinkingOff: { type: 'disabled' }, forcedToolChoice: true, alwaysThinks: false };
}

const ALWAYS_THINKING_MODELS = [
  'claude-sonnet-5-6', 'claude-opus-5-6', 'claude-opus-5-5',
  'claude-fable-5-1', 'claude-fable-5-2', 'claude-mythos-5-1', 'claude-mythos-5-2',
];

/** Room for thinking on top of the caller's own reply limit, by effort. */
const THINKING_HEADROOM = { low: 4096, medium: 8192, high: 12000 };
/** The SDK refuses a non-streaming request that could run past 10 minutes (about 21,000 tokens). */
const MAX_UNSTREAMED_TOKENS = 20000;

/**
 * Effort and token limit for a model whose thinking can't be turned off.
 * Callers size maxTokens for the visible reply (as little as 150), so thinking
 * gets its own room on top; it is a ceiling, not a spend. Effort is low unless
 * the caller asks for more, because these routes ran without thinking before.
 * Returns null for models that can run without thinking.
 */
export function alwaysThinkingRequest(model, { maxTokens, effort = null, streamed = false } = {}) {
  if (!anthropicRequestRules(model).alwaysThinks) return null;
  const level = THINKING_HEADROOM[effort] ? effort : 'low';
  const total = maxTokens + THINKING_HEADROOM[level];
  return { effort: level, maxTokens: streamed ? total : Math.max(maxTokens, Math.min(total, MAX_UNSTREAMED_TOKENS)) };
}

/** Operations whose default is the economy pair: Haiku 5.5, with GPT-6 Luna behind it. */
const ECONOMY_OPERATIONS = ['teams_assistant', 'mail_triage', 'composer_assist'];

export function defaultModelForProvider(provider, operation = null) {
  const normalizedProvider = normalizeProvider(provider);
  if (normalizedProvider === AI_PROVIDER_OPENAI) return ECONOMY_OPERATIONS.includes(operation) ? OPENAI_ECONOMY_MODEL : DEFAULT_OPENAI_MODEL;
  if (ECONOMY_OPERATIONS.includes(operation)) return HAIKU_5_5_MODEL;
  if (operation === 'ticket_reclassification' || operation === 'calendar_leave' || operation === 'requester_sentiment' || operation === 'ticket_grouping' || operation === 'requester_reply_check') {
    return DEFAULT_RECLASSIFICATION_MODEL;
  }
  if (operation === 'daily_review_consolidation' || operation === 'knowledge_confluence_import') {
    return DEFAULT_OPUS_MODEL;
  }
  return DEFAULT_ANTHROPIC_MODEL;
}

export function normalizeAiModel(model, provider = null, fallbackModel = null, operation = null) {
  const inferredProvider = normalizeProvider(provider || providerForModel(model) || AI_PROVIDER_ANTHROPIC);
  const fallback = fallbackModel || defaultModelForProvider(inferredProvider, operation);
  const normalized = normalizeModelAlias(model);
  if (!normalized) return fallback;
  const modelProvider = providerForModel(normalized, inferredProvider);
  if (modelProvider !== inferredProvider) return fallback;
  return normalized;
}

export function supportsOperation(model, provider, operation) {
  if (!ALL_OPERATIONS.has(operation)) return false;
  const normalizedProvider = normalizeProvider(provider);
  const normalizedModel = normalizeAiModel(model, normalizedProvider, null, operation);
  const metadata = MODEL_METADATA.find((entry) => (
    entry.provider === normalizedProvider && entry.model === normalizedModel
  ));
  if (!metadata) {
    return normalizedProvider === providerForModel(normalizedModel, normalizedProvider);
  }
  return metadata.operations.includes(operation);
}

/**
 * Whether a model can accept image content blocks. Unknown (unregistered)
 * models are treated as NOT vision-capable: the resolver uses this to refuse
 * image-bearing calls up front instead of sending them into a provider 400.
 */
export function modelSupportsVision(model, provider = null) {
  const normalizedProvider = normalizeProvider(provider || providerForModel(model) || AI_PROVIDER_ANTHROPIC);
  const normalizedModel = normalizeAiModel(model, normalizedProvider);
  const metadata = MODEL_METADATA.find((entry) => (
    entry.provider === normalizedProvider && entry.model === normalizedModel
  ));
  return metadata ? metadata.supportsVision === true : false;
}

export function getModelMetadata({ provider = null, operation = null } = {}) {
  const normalizedProvider = provider ? normalizeProvider(provider) : null;
  return MODEL_METADATA
    .filter((entry) => !normalizedProvider || entry.provider === normalizedProvider)
    .filter((entry) => !operation || entry.operations.includes(operation));
}

export function getDefaultProviderSetting(operation = 'assignment_pipeline', legacyModel = null) {
  // Workflow e-mail drafting runs on Sonnet since 16 Oct 2026:
  // GPT-6.1 Sol timed out on half of IT's real drafts at the 45 s budget.
  const defaultPrimaryProvider = operation === 'autoresponse_classification'
    || operation === 'autoresponse_generation'
    ? AI_PROVIDER_OPENAI
    : AI_PROVIDER_ANTHROPIC;
  const primaryProvider = providerForModel(legacyModel, defaultPrimaryProvider);
  return {
    operation,
    primaryProvider,
    primaryModel: normalizeAiModel(legacyModel, primaryProvider, null, operation),
    fallbackProvider: primaryProvider === AI_PROVIDER_OPENAI ? AI_PROVIDER_ANTHROPIC : AI_PROVIDER_OPENAI,
    fallbackModel: primaryProvider === AI_PROVIDER_OPENAI
      ? defaultModelForProvider(AI_PROVIDER_ANTHROPIC, operation)
      : defaultModelForProvider(AI_PROVIDER_OPENAI, operation),
    autoFallbackEnabled: true,
    fallbackMode: 'retry_safe_checkpoint',
  };
}
