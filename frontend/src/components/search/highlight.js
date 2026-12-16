import { createElement, Fragment } from 'react';
import { decodeEntities } from '../../utils/decodeEntities';

/**
 * Highlighting for the search results page. Everything here returns React
 * nodes built from plain text, so nothing from the server is ever parsed as
 * HTML: React escapes every text node it renders.
 */

const MARK = 'tp-search-mark';

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The words of a query worth marking (2+ characters), longest first. */
export function queryWords(q) {
  const words = String(q || '').trim().toLowerCase().split(/\s+/).filter((w) => w.length >= 2);
  return [...new Set(words)].sort((a, b) => b.length - a.length);
}

/**
 * `text` with every query word (any order, case-insensitive) wrapped in
 * <mark> where it STARTS a word: "not" marks "will not send", never the
 * "not" inside "Cannot". Unicode-aware: a word starts after anything that is
 * not a letter or digit in any script (or at the start of the text).
 */
export function highlightText(text, q) {
  const value = String(text ?? '');
  const words = queryWords(q);
  if (!value || !words.length) return value;
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(${words.map(escapeRegExp).join('|')})`, 'giu');
  const parts = value.split(re);
  if (parts.length === 1) return value;
  return parts.map((part, i) => (i % 2 === 1
    ? createElement('mark', { key: i, className: MARK }, part)
    : createElement(Fragment, { key: i }, part)));
}

/**
 * A conversation snippet (Postgres ts_headline with `[[` / `]]` around the
 * matches): the text between the markers becomes <mark>, the rest stays text.
 * Markup inside the snippet ("<img …>") is shown as characters, never run.
 */
export function snippetText(snippet) {
  // Older stored text can carry codes like "&quot;": decoded once (Dec 2026). The result
  // is still only ever rendered as text nodes.
  const value = decodeEntities(String(snippet ?? ''));
  const parts = value.split(/\[\[(.*?)\]\]/g);
  if (parts.length === 1) return value;
  return parts.map((part, i) => (i % 2 === 1
    ? createElement('mark', { key: i, className: MARK }, part)
    : createElement(Fragment, { key: i }, part)));
}
