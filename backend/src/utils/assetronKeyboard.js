/**
 * Keyboard language on an Assetron device (QA 15 Dec 2026).
 *
 * Assetron can filter by keyboard language, but the contract we hold names no
 * such field, so we accept the likely spellings and normalise the value to
 * "French" / "English" (anything else is kept as Assetron wrote it). The
 * original text stays in `keyboardRaw` so the row can show what Assetron said.
 */
export const KEYBOARD_KEYS = ['keyboardLanguage', 'keyboardLayout', 'keyboard'];

/**
 * The text of a keyboard value: a string, or the first string among an
 * object's name / label / language / value. Numbers, booleans, arrays and
 * anything else are ignored (null).
 */
function keyboardText(raw) {
  if (typeof raw === 'string') return raw.trim() || null;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const k of ['name', 'label', 'language', 'value']) {
      if (typeof raw[k] === 'string' && raw[k].trim()) return raw[k].trim();
    }
  }
  return null;
}

const FRENCH_RE = /french|fran[cç]|(^|[^a-z])fr([^a-z]|$)|azerty|canadian multilingual/;
const ENGLISH_RE = /english|anglais|(^|[^a-z])(en|us|uk|gb|eng)([^a-z]|$)|qwerty|international/;
const CSA_RE = /(^|[^a-z])csa([^a-z]|$)/;

/**
 * "French (Canada)", "FR-CA" → "French"; "English (US)", "US", "EN" → "English";
 * "CSA" / "Canadian (CSA)" → "French" only when no English word is there;
 * else the trimmed text. Non-string values → null.
 */
export function normalizeKeyboardLanguage(raw) {
  const s = keyboardText(raw);
  if (!s) return null;
  const l = s.toLowerCase();
  if (FRENCH_RE.test(l)) return 'French';
  if (ENGLISH_RE.test(l)) return 'English';
  if (CSA_RE.test(l)) return 'French';
  return s;
}

/** First keyboard value the device carries, under any of the likely key names (strings only). */
export function keyboardRawOf(asset) {
  if (!asset || typeof asset !== 'object') return null;
  for (const k of KEYBOARD_KEYS) {
    const t = keyboardText(asset[k]);
    if (t) return t;
  }
  return null;
}

/**
 * Same device, plus `keyboardLanguage` (normalised) and `keyboardRaw` (as sent)
 * when Assetron sent a keyboard value. Without one the object is returned
 * untouched, so nothing changes for an Assetron that does not send the field.
 */
export function withKeyboardLanguage(asset) {
  const raw = keyboardRawOf(asset);
  if (!raw) return asset;
  return { ...asset, keyboardLanguage: normalizeKeyboardLanguage(raw), keyboardRaw: raw };
}
