import api from './api';

/**
 * Emergency ISP information (QA 12-15 item 3): /api/urgent-response/isp.
 * Read: the on-call rotation, whoever is on call now, admins. Write: admins.
 * Like the rest of the app, each call resolves to the response body
 * ({ success, data }).
 */
const BASE = '/urgent-response/isp';

export const ispInfoAPI = {
  access: () => api.get(`${BASE}/access`),
  sites: () => api.get(`${BASE}/sites`),
  history: (siteId) => api.get(`${BASE}/sites/${siteId}/history`),
  /**
   * The export's text, read in the browser; dryRun true = preview only.
   * extraSecrets: [{ siteSlug?, section?, field }] also treated as secret; forgetSecrets: remembered (scrubbed)
   * fields NOT to apply this time; overwriteEdited: replace sites edited here too.
   */
  importText: (text, { dryRun = true, extraSecrets = [], forgetSecrets = [], overwriteEdited = false } = {}) => api.post(`${BASE}/import`, {
    text, dryRun, extraSecrets, forgetSecrets, overwriteEdited,
  }),
  /** Remove a field's values from a site and from all of its history. */
  scrub: (siteId, { field, section = null }) => api.post(`${BASE}/sites/${siteId}/scrub`, { field, section }),
  saveSection: (siteId, sectionId, section) => api.put(`${BASE}/sites/${siteId}/sections/${encodeURIComponent(sectionId)}`, { section }),
  saveDetails: (siteId, details) => api.put(`${BASE}/sites/${siteId}/details`, details),
  verify: (siteId) => api.post(`${BASE}/sites/${siteId}/verify`),
};

export default ispInfoAPI;
