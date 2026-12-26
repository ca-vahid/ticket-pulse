import { jest, describe, expect, test, beforeEach } from '@jest/globals';

/**
 * Sonnet 5.6 (26 Dec 2026) is the default. Its thinking can't be turned off
 * and counts toward max_tokens. Sonnet 5.5 (28 Sep 2026) rejects thinking
 * {type:'disabled'} (use 'between_tools') and forced tool_choice; Sonnet 5
 * keeps the old shape.
 */
const create = jest.fn();
const stream = jest.fn();
jest.unstable_mockModule('@anthropic-ai/sdk', () => ({
  default: jest.fn().mockImplementation(() => ({ messages: { create, stream } })),
}));
jest.unstable_mockModule('../src/config/index.js', () => ({
  default: { anthropic: { apiKey: 'test-key', defaultModel: 'claude-sonnet-5-5' } },
}));

const { alwaysThinkingRequest, anthropicRequestRules, DEFAULT_ANTHROPIC_MODEL, DEFAULT_OPUS_MODEL, shouldOmitAnthropicTemperature, getModelMetadata } = await import('../src/utils/aiProviders.js');
const { AnthropicProvider } = await import('../src/services/aiProviders/anthropicProvider.js');
const { costUsdFor } = await import('../src/services/tokenUsageService.js');

const fakeStream = () => {
  const s = { on: jest.fn(() => s), finalMessage: jest.fn().mockResolvedValue({ content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, output_tokens: 1 } }) };
  return s;
};

beforeEach(() => {
  create.mockReset().mockResolvedValue({ content: [{ type: 'tool_use', name: 'emit_notification_json', input: { a: 1 } }], usage: { input_tokens: 1, output_tokens: 1 } });
  stream.mockReset().mockImplementation(() => fakeStream());
});

describe('the default and the registry', () => {
  test('Sonnet 5.6 and Opus 5.6 are the defaults; earlier ones stay selectable', () => {
    expect(DEFAULT_ANTHROPIC_MODEL).toBe('claude-sonnet-5-6');
    expect(DEFAULT_OPUS_MODEL).toBe('claude-opus-5-6');
    const models = getModelMetadata({ provider: 'anthropic' }).map((m) => m.model);
    expect(models).toEqual(expect.arrayContaining(['claude-sonnet-5-6', 'claude-sonnet-5-5', 'claude-sonnet-5', 'claude-opus-5-6', 'claude-opus-4-8']));
  });

  test('all reject custom sampling params', () => {
    for (const m of ['claude-sonnet-5-6', 'claude-opus-5-6', 'claude-opus-5-5', 'claude-opus-4-8']) expect(shouldOmitAnthropicTemperature(m)).toBe(true);
    expect(shouldOmitAnthropicTemperature('claude-sonnet-5-5')).toBe(true);
    expect(shouldOmitAnthropicTemperature('claude-sonnet-5')).toBe(true);
  });

  test('request rules per model', () => {
    expect(anthropicRequestRules('claude-sonnet-5-5')).toEqual({ thinkingOff: { type: 'between_tools' }, forcedToolChoice: false, alwaysThinks: false });
    for (const m of ['claude-sonnet-5-6', 'claude-opus-5-6', 'claude-opus-5-5']) expect(anthropicRequestRules(m)).toEqual({ thinkingOff: null, forcedToolChoice: false, alwaysThinks: true });
    expect(anthropicRequestRules('claude-sonnet-5')).toEqual({ thinkingOff: { type: 'disabled' }, forcedToolChoice: true, alwaysThinks: false });
    expect(anthropicRequestRules('claude-opus-5-5').forcedToolChoice).toBe(false);
    expect(anthropicRequestRules('claude-haiku-4-5-20251001').thinkingOff).toEqual({ type: 'disabled' });
  });

  test('always-thinking models get low effort and room for thinking; others get nothing', () => {
    expect(alwaysThinkingRequest('claude-sonnet-5-5', { maxTokens: 150 })).toBeNull();
    expect(alwaysThinkingRequest('claude-sonnet-5-6', { maxTokens: 150 })).toEqual({ effort: 'low', maxTokens: 4246 });
    expect(alwaysThinkingRequest('claude-sonnet-5-6', { maxTokens: 150, effort: 'none' }).effort).toBe('low');
    expect(alwaysThinkingRequest('claude-opus-5-6', { maxTokens: 3000, effort: 'high' })).toEqual({ effort: 'high', maxTokens: 15000 });
    // A request that isn't streamed stays under the SDK's ten-minute limit.
    expect(alwaysThinkingRequest('claude-sonnet-5-6', { maxTokens: 11024, effort: 'high' }).maxTokens).toBe(20000);
    expect(alwaysThinkingRequest('claude-sonnet-5-6', { maxTokens: 11024, effort: 'high', streamed: true }).maxTokens).toBe(23024);
  });

  test('Opus and Sonnet 5.6 list prices', () => {
    expect(costUsdFor({ provider: 'anthropic', model: 'claude-opus-5-6', inputTokens: 1e6, outputTokens: 1e6, cacheReadInputTokens: 1e6 })).toBeCloseTo(24.2, 6);
    expect(costUsdFor({ provider: 'anthropic', model: 'claude-opus-4-8', inputTokens: 1e6, outputTokens: 1e6 })).toBeCloseTo(30, 6);
    expect(costUsdFor({ provider: 'anthropic', model: 'claude-sonnet-5-6', inputTokens: 1e6, outputTokens: 1e6, cacheReadInputTokens: 1e6 })).toBeCloseTo(12.1, 6);
  });

  test('Sonnet 5 and 5.5 are priced at $2 / $10', () => {
    expect(costUsdFor({ provider: 'anthropic', model: 'claude-sonnet-5-5', inputTokens: 1e6, outputTokens: 1e6 })).toBeCloseTo(12, 6);
    expect(costUsdFor({ provider: 'anthropic', model: 'claude-sonnet-5', inputTokens: 1e6, outputTokens: 1e6 })).toBeCloseTo(12, 6);
  });
});

describe('AnthropicProvider request shapes', () => {
  test('sendJson on Sonnet 5.5: between_tools, no forced tool_choice, no temperature, tool asked for in the prompt', async () => {
    const provider = new AnthropicProvider();
    const out = await provider.sendJson({ systemPrompt: 'Write an email.', userMessage: 'x', model: 'claude-sonnet-5-5', extra: { jsonSchema: { type: 'object' } } });
    const req = create.mock.calls[0][0];
    expect(req.thinking).toEqual({ type: 'between_tools' });
    expect(req.tool_choice).toBeUndefined();
    expect(req.temperature).toBeUndefined();
    expect(JSON.stringify(req.system)).toMatch(/Call the emit_notification_json tool right away/);
    expect(out.parsed).toEqual({ a: 1 });
  });

  test('sendJson on Sonnet 5.6: no thinking field, low effort, room to think, no false token-limit report', async () => {
    const provider = new AnthropicProvider();
    create.mockResolvedValueOnce({ stop_reason: 'tool_use', content: [{ type: 'thinking', thinking: '', signature: 's' }, { type: 'tool_use', name: 'emit_notification_json', input: { a: 1 } }], usage: { input_tokens: 1, output_tokens: 900 } });
    const out = await provider.sendJson({ systemPrompt: 's', userMessage: 'x', model: 'claude-sonnet-5-6', maxTokens: 150, extra: { jsonSchema: { type: 'object' }, reasoning: { effort: 'high' } } });
    const req = create.mock.calls[0][0];
    expect(req.thinking).toBeUndefined();
    expect(req.tool_choice).toBeUndefined();
    expect(req.output_config).toEqual({ effort: 'low' });
    expect(req.max_tokens).toBe(150 + 1024 + 4096);
    expect(out.parsed).toEqual({ a: 1 });
    expect(out.metadata.tokenLimitHit).toBe(false);
  });

  test('toolResponse on Sonnet 5.6: low effort with room; the caller\'s own thinking and effort are sent as given', async () => {
    const provider = new AnthropicProvider();
    const base = { systemPrompt: 's', messages: [{ role: 'user', content: 'hi' }], tools: [], model: 'claude-sonnet-5-6', maxTokens: 300 };
    const out = await provider.toolResponse(base);
    expect(out.metadata).toMatchObject({ requestedMaxTokens: 4396, tokenLimitHit: false });
    expect(stream.mock.calls[0][0]).toMatchObject({ output_config: { effort: 'low' }, max_tokens: 4396 });
    expect(stream.mock.calls[0][0].thinking).toBeUndefined();
    await provider.toolResponse({ ...base, extra: { thinking: { type: 'adaptive' }, outputConfig: { effort: 'medium' } } });
    expect(stream.mock.calls[1][0]).toMatchObject({ thinking: { type: 'adaptive' }, output_config: { effort: 'medium' }, max_tokens: 300 });
  });

  test('sendJson on Sonnet 5 keeps the forced tool and thinking disabled', async () => {
    const provider = new AnthropicProvider();
    await provider.sendJson({ systemPrompt: 's', userMessage: 'x', model: 'claude-sonnet-5', extra: { jsonSchema: { type: 'object' } } });
    const req = create.mock.calls[0][0];
    expect(req.thinking).toEqual({ type: 'disabled' });
    expect(req.tool_choice).toEqual({ type: 'tool', name: 'emit_notification_json' });
  });

  test('toolResponse on Sonnet 5.5 sends between_tools; an explicit extra.thinking still wins', async () => {
    const provider = new AnthropicProvider();
    await provider.toolResponse({ systemPrompt: 's', messages: [{ role: 'user', content: 'hi' }], tools: [], model: 'claude-sonnet-5-5' });
    expect(stream.mock.calls[0][0].thinking).toEqual({ type: 'between_tools' });
    await provider.toolResponse({ systemPrompt: 's', messages: [{ role: 'user', content: 'hi' }], tools: [], model: 'claude-sonnet-5-5', extra: { thinking: { type: 'adaptive' } } });
    expect(stream.mock.calls[1][0].thinking).toEqual({ type: 'adaptive' });
  });
});
