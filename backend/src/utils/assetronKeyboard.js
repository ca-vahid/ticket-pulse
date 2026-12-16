/**
 * Keyboard language on an Assetron device (QA 15 Dec 2026).
 *
 * Assetron can filter by keyboard language, but the contract we hold names no
 * such field, so we accept the likely spellings and normalise the value to
 * "French" / "English" (anything else is kept as Assetron wrote it). The
 * original text stays in `keyboardRaw` so the row can show what Assetron said.
 */
export const KEYBOARD_KEYS = ['keyboardLanguage', 'keyboardLayout', 'keyboard'];

/** "French (Canada)", "FR-CA", "CSA" → "French"; "English (US)", "US", "EN" → "English"; else the trimmed text. */
export function normalizeKeyboardLanguage(raw) {
  if (raw === null || raw === undefined) return null;
  const text = (typeof raw === 'object' ? (raw.name ?? raw.label ?? raw.language ?? raw.value ?? '') : raw);
  const s = String(text).trim();
  if (!s) return null;
  const l = s.toLowerCase();
  if (/french|fran[cç]|(^|[^a-z])fr([^a-z]|$)|(^|[^a-z])csa([^a-z]|$)|azerty|canadian multilingual/.test(l)) return 'French';
  if (/english|anglais|(^|[^a-z])(en|us|uk|gb|eng)([^a-z]|$)|qwerty|international/.test(l)) return 'English';
  return s;
}

/** First keyboard value the device carries, under any of the likely key names. */
export function keyboardRawOf(asset) {
  if (!asset || typeof asset !== 'object') return null;
  for (const k of KEYBOARD_KEYS) {
    const v = asset[k];
    if (v === null || v === undefined || v === '') continue;
    const t = typeof v === 'object' ? (v.name ?? v.label ?? v.language ?? v.value ?? '') : v;
    if (String(t).trim()) return String(t).trim();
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
