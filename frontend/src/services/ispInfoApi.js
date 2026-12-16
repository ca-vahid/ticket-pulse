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
  /** The export's text, read in the browser; dryRun true = preview only. */
  importText: (text, { dryRun = true } = {}) => api.post(`${BASE}/import`, { text, dryRun }),
  saveSection: (siteId, sectionId, section) => api.put(`${BASE}/sites/${siteId}/sections/${encodeURIComponent(sectionId)}`, { section }),
  saveDetails: (siteId, details) => api.put(`${BASE}/sites/${siteId}/details`, details),
  verify: (siteId) => api.post(`${BASE}/sites/${siteId}/verify`),
};

export default ispInfoAPI;
