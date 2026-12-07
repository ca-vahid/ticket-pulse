/* global __APP_VERSION__ */
/**
 * The running release, without the changelog (perf plan Phase 2C).
 *
 * `data/changelog.js` stays the single source of truth for the version, but it
 * is ~860 KB of release notes. vite.config.js reads its `APP_VERSION` line at
 * build (and test) time and defines `__APP_VERSION__`, so the header, the
 * phone tab bar, the command palette and usage tracking can show the version
 * without shipping the notes in the entry chunk. The notes themselves load
 * only when the "What's new" window opens (ChangelogModal).
 */
export const APP_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '0.0.0-dev';
