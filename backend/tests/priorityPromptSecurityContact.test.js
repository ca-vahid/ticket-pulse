import { jest } from '@jest/globals';

/**
 * QA 12-17 (TP-16874): "urgent need to talk to someone about virus / please
 * contact me immediately" was judged High. A security problem together with an
 * explicit ask for immediate contact is Urgent; the same words about anything
 * else are not. These tests pin the prompt text and the auto-upgrade that
 * carries it to every workspace prompt (as with the cannot-work rule).
 */

const promptVersionMock = {
  findFirst: jest.fn(),
  findUnique: jest.fn(),
  create: jest.fn(),
  update: jest.fn(),
  updateMany: jest.fn(),
};
jest.unstable_mockModule('../src/services/prisma.js', () => ({
  default: { assignmentPromptVersion: promptVersionMock, $transaction: jest.fn(async (ops) => Promise.all(ops)) },
}));
jest.unstable_mockModule('../src/utils/logger.js', () => ({
  default: { debug: jest.fn(), error: jest.fn(), info: jest.fn(), warn: jest.fn() },
}));

const {
  default: promptRepository,
  DEFAULT_SYSTEM_PROMPT,
  PRIORITY_CANNOT_WORK_RULE,
  PRIORITY_SECURITY_CONTACT_RULE,
  SECURITY_CONTACT_UPGRADE_NOTE,
  needsPromptUpgrade,
  needsPriorityRulesUpgrade,
  upgradeLegacyPrompt,
  patchPriorityRules,
  isCustomizedPrompt,
} = await import('../src/services/promptRepository.js');

const sectionOf = (prompt) => prompt.slice(prompt.indexOf('## Priority Definitions (PRIORITY_OUTPUT_V1)'), prompt.indexOf('\n## Step 2:'));
/** The default prompt as it shipped from QA 11-23 until today: no security-contact rule. */
const previousDefault = () => DEFAULT_SYSTEM_PROMPT.replace(`\n\n${PRIORITY_SECURITY_CONTACT_RULE}`, '');

describe('the priority guidance', () => {
  test('the default prompt carries the rule inside the priority section, after the cannot-work rule', () => {
    const section = sectionOf(DEFAULT_SYSTEM_PROMPT);
    expect(section).toContain(PRIORITY_SECURITY_CONTACT_RULE);
    expect(section.indexOf(PRIORITY_CANNOT_WORK_RULE)).toBeLessThan(section.indexOf(PRIORITY_SECURITY_CONTACT_RULE));
    expect(needsPromptUpgrade(DEFAULT_SYSTEM_PROMPT)).toBe(false);
    expect(isCustomizedPrompt(DEFAULT_SYSTEM_PROMPT)).toBe(false);
  });

  test('a security matter plus an explicit ask for immediate contact is Urgent, with one short example', () => {
    const rule = PRIORITY_SECURITY_CONTACT_RULE;
    expect(rule.startsWith('Rule (PRIORITY_SECURITY_CONTACT_V1): ')).toBe(true);
    for (const matter of ['virus or malware', 'a phishing link clicked', 'an account that may be compromised', 'a suspicious sign-in', 'ransomware', 'data leaking out']) {
      expect(rule).toContain(matter);
    }
    for (const words of ['"urgent"', '"immediately"', '"ASAP"', '"right now"', '"call me"']) expect(rule).toContain(words);
    expect(rule).toContain('is Urgent, even for one person');
    expect(rule.match(/Example:/g)).toHaveLength(1);
    expect(rule).toContain('"I think my laptop has a virus, please call me immediately" is Urgent');
  });

  test('a routine "urgent printer" request is not forced: urgency words alone keep the usual tests', () => {
    const section = sectionOf(DEFAULT_SYSTEM_PROMPT);
    expect(PRIORITY_SECURITY_CONTACT_RULE).toContain('The same words about anything else (an "urgent" printer jam) do not make it Urgent: judge those by the usual tests.');
    // The vague-urgency caution and every other priority rule are unchanged.
    expect(section).toContain('do not inflate priority just because the requester used vague urgency language ("ASAP", "urgent" with nothing behind it).');
    expect(section).toContain('- `Urgent`: active outage, broad business disruption, safety/security incident, executive-critical interruption, or immediate deadline where delay materially increases risk.');
    expect(section).toContain('- `High`: significant user/team impact, blocked work (including one person who cannot work at all),');
    expect(section).toContain(PRIORITY_CANNOT_WORK_RULE);
  });
});

describe('auto-upgrade brings the rule to existing prompts', () => {
  test('an unedited default from before today becomes the current default exactly', () => {
    const stale = previousDefault();
    expect(stale).not.toContain('PRIORITY_SECURITY_CONTACT_V1');
    expect(isCustomizedPrompt(stale)).toBe(false);
    expect(needsPriorityRulesUpgrade(stale)).toBe(true);
    expect(upgradeLegacyPrompt(stale)).toBe(DEFAULT_SYSTEM_PROMPT);
  });

  test('an edited priority section keeps every admin line and gains only the missing rule', () => {
    const edited = previousDefault().replace('- `Urgent`: active outage', '- Tickets from the Kelowna site office are always at least High.\n- `Urgent`: active outage');
    const upgraded = upgradeLegacyPrompt(edited);
    expect(upgraded).toContain('- Tickets from the Kelowna site office are always at least High.');
    expect(upgraded.split(PRIORITY_CANNOT_WORK_RULE)).toHaveLength(2); // still once
    expect(upgraded.split(PRIORITY_SECURITY_CONTACT_RULE)).toHaveLength(2);
    expect(upgraded.indexOf(PRIORITY_SECURITY_CONTACT_RULE)).toBeLessThan(upgraded.indexOf('## Step 2:'));
    expect(needsPromptUpgrade(upgraded)).toBe(false);
    expect(patchPriorityRules(upgraded)).toBe(upgraded);
  });

  test('the new version note says what changed', async () => {
    promptVersionMock.findFirst
      .mockResolvedValueOnce({ id: 40, workspaceId: 1, version: 20, status: 'published', systemPrompt: previousDefault(), toolConfig: null })
      .mockResolvedValueOnce({ version: 20 });
    promptVersionMock.create.mockImplementation(({ data }) => Promise.resolve({ id: 41, workspaceId: 1, version: 21, ...data }));
    promptVersionMock.update.mockResolvedValue({});
    promptVersionMock.updateMany.mockResolvedValue({ count: 1 });
    promptVersionMock.findUnique.mockImplementation(() => Promise.resolve({ id: 41, workspaceId: 1, version: 21, status: 'published', systemPrompt: DEFAULT_SYSTEM_PROMPT }));

    await promptRepository.getPublished(1);

    const { data } = promptVersionMock.create.mock.calls[0][0];
    expect(data.systemPrompt).toBe(DEFAULT_SYSTEM_PROMPT);
    expect(data.notes).toBe(`auto-upgrade: ${SECURITY_CONTACT_UPGRADE_NOTE} (from v20, system-applied, previous version preserved)`);
  });
});
