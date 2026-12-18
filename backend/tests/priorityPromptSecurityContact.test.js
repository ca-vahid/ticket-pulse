import { jest } from '@jest/globals';

/**
 * QA 12-17 (TP-16874): "urgent need to talk to someone about virus / please
 * contact me immediately" was judged High. A security problem reported by a
 * PERSON who asks to be contacted right away is Urgent; urgency words alone,
 * and automated alerts, are judged by the usual tests. Review ruling: the
 * rule reaches IT's prompt only (SECURITY_CONTACT_RULE_WORKSPACES); every
 * other workspace's prompt is left untouched.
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
  SECURITY_CONTACT_RULE_WORKSPACES,
  SECURITY_CONTACT_UPGRADE_NOTE,
  needsPromptUpgrade,
  upgradeLegacyPrompt,
  patchPriorityRules,
  isCustomizedPrompt,
  defaultPromptFor,
} = await import('../src/services/promptRepository.js');

const IT = { workspaceId: 1 };
const OTHER = { workspaceId: 2 };
const sectionOf = (prompt) => prompt.slice(prompt.indexOf('## Priority Definitions (PRIORITY_OUTPUT_V1)'), prompt.indexOf('\n## Step 2:'));

describe('the rule text', () => {
  test('a security matter reported by a person who asks to be contacted right away is Urgent, with one example', () => {
    const rule = PRIORITY_SECURITY_CONTACT_RULE;
    expect(rule.startsWith('Rule (PRIORITY_SECURITY_CONTACT_V1): ')).toBe(true);
    for (const matter of ['virus or malware', 'a phishing link clicked', 'an account that may be compromised', 'a suspicious sign-in', 'ransomware', 'data leaking out']) {
      expect(rule).toContain(matter);
    }
    expect(rule).toContain('reported by a person who asks to be contacted right away');
    for (const ask of ['"call me"', '"contact me"', '"please reach out immediately"', '"need to talk to someone now"']) expect(rule).toContain(ask);
    // The bare word "urgent" is not a contact ask.
    expect(rule).not.toMatch(/\("urgent",/);
    expect(rule).toContain('is Urgent, even for one person');
    expect(rule.match(/Example:/g)).toHaveLength(1);
    expect(rule).toContain('"I think my laptop has a virus, please call me immediately" is Urgent');
  });

  test('automated alerts and a routine "urgent printer" request are not forced: the usual tests decide', () => {
    expect(PRIORITY_SECURITY_CONTACT_RULE).toContain('Automated alerts and notification mails (MFA prompts, Defender/Darktrace/Sentinel alerts, phishing-simulation mails) are judged by the usual tests, and so is the same ask about anything else (an "urgent" printer jam).');
    const section = sectionOf(defaultPromptFor(IT));
    expect(section).toContain('do not inflate priority just because the requester used vague urgency language ("ASAP", "urgent" with nothing behind it).');
    expect(section).toContain('- `Urgent`: active outage, broad business disruption, safety/security incident, executive-critical interruption, or immediate deadline where delay materially increases risk.');
    expect(section).toContain(PRIORITY_CANNOT_WORK_RULE);
  });
});

describe('scoped to IT', () => {
  test('IT is the only workspace listed; the stock default does not carry the rule, IT\'s default does (inside the priority section)', () => {
    expect(SECURITY_CONTACT_RULE_WORKSPACES).toEqual([1]);
    expect(DEFAULT_SYSTEM_PROMPT).not.toContain('PRIORITY_SECURITY_CONTACT_V1');
    expect(defaultPromptFor(OTHER)).toBe(DEFAULT_SYSTEM_PROMPT);
    const it = defaultPromptFor(IT);
    expect(sectionOf(it)).toContain(PRIORITY_SECURITY_CONTACT_RULE);
    expect(needsPromptUpgrade(it, IT)).toBe(false);
    expect(isCustomizedPrompt(it)).toBe(false);
  });

  test('other workspaces: no upgrade is needed and nothing changes', () => {
    expect(needsPromptUpgrade(DEFAULT_SYSTEM_PROMPT, OTHER)).toBe(false);
    expect(needsPromptUpgrade(DEFAULT_SYSTEM_PROMPT)).toBe(false);
    expect(upgradeLegacyPrompt(DEFAULT_SYSTEM_PROMPT, OTHER)).toBe(DEFAULT_SYSTEM_PROMPT);
  });

  test('IT\'s unedited prompt gains the rule once, after the cannot-work rule', () => {
    expect(needsPromptUpgrade(DEFAULT_SYSTEM_PROMPT, IT)).toBe(true);
    const upgraded = upgradeLegacyPrompt(DEFAULT_SYSTEM_PROMPT, IT);
    expect(upgraded).toBe(defaultPromptFor(IT));
    const section = sectionOf(upgraded);
    expect(section.indexOf(PRIORITY_CANNOT_WORK_RULE)).toBeLessThan(section.indexOf(PRIORITY_SECURITY_CONTACT_RULE));
    expect(patchPriorityRules(upgraded, IT)).toBe(upgraded);
  });

  test('a customised IT prompt keeps every admin line and gets the rule appended to its priority section', () => {
    const edited = DEFAULT_SYSTEM_PROMPT.replace('- `Urgent`: active outage', '- Tickets from the Kelowna site office are always at least High.\n- `Urgent`: active outage');
    const upgraded = upgradeLegacyPrompt(edited, IT);
    expect(upgraded).toContain('- Tickets from the Kelowna site office are always at least High.');
    expect(upgraded.split(PRIORITY_CANNOT_WORK_RULE)).toHaveLength(2);
    expect(upgraded.split(PRIORITY_SECURITY_CONTACT_RULE)).toHaveLength(2);
    expect(upgraded.indexOf(PRIORITY_SECURITY_CONTACT_RULE)).toBeLessThan(upgraded.indexOf('## Step 2:'));
    expect(needsPromptUpgrade(upgraded, IT)).toBe(false);
  });

  test('getPublished: IT gets a new version with a note; another workspace gets none', async () => {
    promptVersionMock.findFirst
      .mockResolvedValueOnce({ id: 40, workspaceId: 1, version: 20, status: 'published', systemPrompt: DEFAULT_SYSTEM_PROMPT, toolConfig: null })
      .mockResolvedValueOnce({ version: 20 });
    promptVersionMock.create.mockImplementation(({ data }) => Promise.resolve({ id: 41, workspaceId: 1, version: 21, ...data }));
    promptVersionMock.update.mockResolvedValue({});
    promptVersionMock.updateMany.mockResolvedValue({ count: 1 });
    promptVersionMock.findUnique.mockImplementation(() => Promise.resolve({ id: 41, workspaceId: 1, version: 21, status: 'published', systemPrompt: defaultPromptFor(IT) }));

    await promptRepository.getPublished(1);
    const { data } = promptVersionMock.create.mock.calls[0][0];
    expect(data.systemPrompt).toBe(defaultPromptFor(IT));
    expect(data.notes).toBe(`auto-upgrade: ${SECURITY_CONTACT_UPGRADE_NOTE} (from v20, system-applied, previous version preserved)`);

    promptVersionMock.create.mockClear();
    promptVersionMock.findFirst.mockResolvedValueOnce({ id: 50, workspaceId: 2, version: 7, status: 'published', systemPrompt: DEFAULT_SYSTEM_PROMPT, toolConfig: null });
    const other = await promptRepository.getPublished(2);
    expect(other.systemPrompt).toBe(DEFAULT_SYSTEM_PROMPT);
    expect(promptVersionMock.create).not.toHaveBeenCalled();
  });
});
