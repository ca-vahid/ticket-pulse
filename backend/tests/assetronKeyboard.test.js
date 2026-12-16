import { jest } from '@jest/globals';

/** QA 15 Dec 2026: keyboard language on Assetron devices (invented data only). */
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
const { normalizeKeyboardLanguage, keyboardRawOf, withKeyboardLanguage } = await import('../src/utils/assetronKeyboard.js');
const { default: client } = await import('../src/integrations/assetronClient.js');

const respond = (status, body) => ({ ok: status < 400, status, json: async () => body });

describe('normalizeKeyboardLanguage', () => {
  test.each([
    ['French', 'French'], ['French (Canada)', 'French'], ['FR-CA', 'French'], ['fr', 'French'], ['Canadian French', 'French'],
    ['CSA', 'French'], ['Français', 'French'], ['AZERTY', 'French'],
    ['English (US)', 'English'], ['US', 'English'], ['EN', 'English'], ['en-US', 'English'], ['English', 'English'], ['UK', 'English'],
  ])('%s → %s', (raw, want) => {
    expect(normalizeKeyboardLanguage(raw)).toBe(want);
  });
  test('anything else is kept as written; empty is null', () => {
    expect(normalizeKeyboardLanguage('  German  ')).toBe('German');
    expect(normalizeKeyboardLanguage('')).toBeNull();
    expect(normalizeKeyboardLanguage(null)).toBeNull();
    expect(normalizeKeyboardLanguage({ name: 'French (Canada)' })).toBe('French');
  });
  test('CSA is French only when no English word is there', () => {
    expect(normalizeKeyboardLanguage('Canadian (CSA)')).toBe('French');
    expect(normalizeKeyboardLanguage('English (CSA)')).toBe('English');
    expect(normalizeKeyboardLanguage('CSA / US English')).toBe('English');
  });
  test('non-string values are ignored', () => {
    expect(normalizeKeyboardLanguage(1)).toBeNull();
    expect(normalizeKeyboardLanguage(true)).toBeNull();
    expect(normalizeKeyboardLanguage(['French'])).toBeNull();
    expect(normalizeKeyboardLanguage({ name: 7, label: 'English' })).toBe('English');
    expect(keyboardRawOf({ id: 'a', keyboard: 0, keyboardLayout: 'FR-CA' })).toBe('FR-CA');
    const d = { id: 'a', keyboard: false };
    expect(withKeyboardLanguage(d)).toBe(d);
  });
});

describe('withKeyboardLanguage', () => {
  test.each(['keyboardLanguage', 'keyboardLayout', 'keyboard'])('reads the %s key', (key) => {
    const d = withKeyboardLanguage({ id: 'a', [key]: 'French (Canada)' });
    expect(d).toMatchObject({ id: 'a', keyboardLanguage: 'French', keyboardRaw: 'French (Canada)' });
  });
  test('a device without the field comes back untouched', () => {
    const d = { id: 'a', model: 'Pro 14' };
    expect(withKeyboardLanguage(d)).toBe(d);
    expect(keyboardRawOf({ id: 'a', keyboard: '  ' })).toBeNull();
  });
});

describe('client pass-through', () => {
  beforeEach(() => {
    process.env.ASSETRON_API_BASE_URL = 'https://assetron.example/api/v1';
    process.env.ASSETRON_API_KEY = 'k-1';
  });
  afterAll(() => { client._reset(); delete process.env.ASSETRON_API_KEY; });

  test('listAllNew keeps every field and adds the normalised keyboard language', async () => {
    client._setFetch(async () => respond(200, {
      data: [
        { id: 'a', model: 'Pro 14', cpu: 'Core 7', keyboardLayout: 'FR-CA' },
        { id: 'b', model: 'Pro 16', keyboard: 'English (US)', extra: 1 },
        { id: 'c', model: 'Pro 16' },
      ],
      pagination: { totalItems: 3, totalPages: 1 },
    }));
    const { items } = await client.listAllNew();
    expect(items[0]).toMatchObject({ id: 'a', cpu: 'Core 7', keyboardLayout: 'FR-CA', keyboardLanguage: 'French', keyboardRaw: 'FR-CA' });
    expect(items[1]).toMatchObject({ extra: 1, keyboardLanguage: 'English' });
    expect(items[2]).toEqual({ id: 'c', model: 'Pro 16' });
  });

  test('getAsset normalises too', async () => {
    client._setFetch(async () => respond(200, { data: { id: 'a', keyboardLanguage: 'Canadian French' } }));
    expect(await client.getAsset('a')).toMatchObject({ keyboardLanguage: 'French', keyboardRaw: 'Canadian French' });
  });
});
