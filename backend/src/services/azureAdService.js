import axios from 'axios';
import logger from '../utils/logger.js';

/**
 * Azure AD (Entra ID) Service
 * Handles authentication and fetching user profile photos from Microsoft Graph API
 */
class AzureAdService {
  constructor() {
    this.clientId = process.env.AZURE_AD_CLIENT_ID;
    this.clientSecret = process.env.AZURE_AD_CLIENT_SECRET;
    this.tenantId = process.env.AZURE_AD_TENANT_ID;
    this.graphApiUrl = 'https://graph.microsoft.com/v1.0';
    this.accessToken = null;
    this.tokenExpiry = null;
  }

  /**
   * Get access token using client credentials flow
   * @returns {Promise<string>} Access token
   */
  async getAccessToken() {
    // Return cached token if still valid
    if (this.accessToken && this.tokenExpiry && Date.now() < this.tokenExpiry) {
      return this.accessToken;
    }

    try {
      const tokenUrl = `https://login.microsoftonline.com/${this.tenantId}/oauth2/v2.0/token`;

      const params = new URLSearchParams({
        client_id: this.clientId,
        client_secret: this.clientSecret,
        scope: 'https://graph.microsoft.com/.default',
        grant_type: 'client_credentials',
      });

      const response = await axios.post(tokenUrl, params, {
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
      });

      this.accessToken = response.data.access_token;
      // Set expiry to 5 minutes before actual expiry for safety
      this.tokenExpiry = Date.now() + ((response.data.expires_in - 300) * 1000);

      logger.info('Azure AD access token obtained successfully');
      return this.accessToken;
    } catch (error) {
      logger.error('Failed to get Azure AD access token', {
        error: error.message,
        response: error.response?.data,
      });
      throw new Error(`Azure AD authentication failed: ${error.message}`);
    }
  }

  /**
   * Get user photo from Azure AD by email
   * @param {string} email - User email address
   * @returns {Promise<string|null>} Base64 encoded photo or null if not found
   */
  async getUserPhoto(email, { size = null } = {}) {
    if (!email) {
      logger.warn('No email provided for photo fetch');
      return null;
    }

    // `size` ('96x96', …) asks Entra for a small copy: e-mail avatars do not need the full photo.
    const photoPath = size ? `photos/${size}/$value` : 'photo/$value';
    try {
      const token = await this.getAccessToken();

      // Get user photo
      const photoUrl = `${this.graphApiUrl}/users/${encodeURIComponent(email)}/${photoPath}`;

      const response = await axios.get(photoUrl, {
        headers: {
          'Authorization': `Bearer ${token}`,
        },
        responseType: 'arraybuffer',
      });

      // Convert to base64
      const base64 = Buffer.from(response.data, 'binary').toString('base64');
      const contentType = response.headers['content-type'] || 'image/jpeg';

      logger.info(`Photo fetched successfully for ${email}`);
      return `data:${contentType};base64,${base64}`;
    } catch (error) {
      if (error.response?.status === 404) {
        // Direct /users/{email} only resolves when the address IS the UPN.
        // Alias domains (bgcengineering.com / .com.ca) and external guests
        // (cambioearth.com) need a directory search first (QA 07-10).
        const viaSearch = await this._getPhotoByDirectorySearch(email, photoPath).catch(() => null);
        if (viaSearch) return viaSearch;
        logger.info(`No photo found for ${email}`);
        return null;
      }

      logger.error(`Failed to fetch photo for ${email}`, {
        error: error.message,
        status: error.response?.status,
      });
      return null;
    }
  }

  /**
   * Resolve a user whose email is not their UPN: match on `mail`, then on any
   * proxyAddress (covers alias domains), and fetch the photo by object id.
   */
  async _getPhotoByDirectorySearch(email, photoPath = 'photo/$value') {
    const token = await this.getAccessToken();
    const headers = { Authorization: `Bearer ${token}`, ConsistencyLevel: 'eventual' };
    const safe = email.replace(/'/g, "''");
    const filters = [
      `mail eq '${safe}'`,
      `proxyAddresses/any(p:p eq 'smtp:${safe}')`,
    ];
    for (const filter of filters) {
      try {
        const lookup = await axios.get(
          `${this.graphApiUrl}/users?$filter=${encodeURIComponent(filter)}&$select=id&$count=true&$top=1`,
          { headers },
        );
        const userId = lookup.data?.value?.[0]?.id;
        if (!userId) continue;
        const response = await axios.get(`${this.graphApiUrl}/users/${userId}/${photoPath}`, {
          headers: { Authorization: `Bearer ${token}` },
          responseType: 'arraybuffer',
        });
        const base64 = Buffer.from(response.data, 'binary').toString('base64');
        const contentType = response.headers['content-type'] || 'image/jpeg';
        logger.info(`Photo fetched via directory search for ${email}`);
        return `data:${contentType};base64,${base64}`;
      } catch (err) {
        if (err.response?.status !== 404) {
          logger.debug(`Directory-search photo lookup failed for ${email} (${filter}): ${err.message}`);
        }
      }
    }
    return null;
  }

  /**
   * Get photos for multiple users
   * @param {Array<{email: string, id: number}>} users - Array of user objects with email and id
   * @param {number} concurrency - Number of parallel requests (default: 3)
   * @returns {Promise<Array<{id: number, email: string, photoUrl: string|null}>>}
   */
  async getUserPhotos(users, concurrency = 3) {
    const results = [];

    for (let i = 0; i < users.length; i += concurrency) {
      const batch = users.slice(i, i + concurrency);

      const batchPromises = batch.map(async (user) => {
        try {
          const photoUrl = await this.getUserPhoto(user.email);
          return {
            id: user.id,
            email: user.email,
            photoUrl,
          };
        } catch (error) {
          logger.error(`Error fetching photo for user ${user.email}`, { error: error.message });
          return {
            id: user.id,
            email: user.email,
            photoUrl: null,
          };
        }
      });

      const batchResults = await Promise.all(batchPromises);
      results.push(...batchResults);

      // Small delay between batches to avoid rate limiting
      if (i + concurrency < users.length) {
        await new Promise(resolve => setTimeout(resolve, 500));
      }
    }

    return results;
  }

  /**
   * Get user profile from Azure AD (officeLocation, city, department, jobTitle, location fields).
   * @param {string} email - User email address
   * @returns {Promise<{officeLocation, city, department, jobTitle, state, country, usageLocation, preferredLanguage}|null>}
   */
  async getUserProfile(email) {
    if (!email) return null;

    try {
      const token = await this.getAccessToken();
      const response = await axios.get(
        `${this.graphApiUrl}/users/${encodeURIComponent(email)}`,
        {
          headers: { Authorization: `Bearer ${token}` },
          params: { $select: 'officeLocation,city,department,jobTitle,state,country,usageLocation,preferredLanguage,businessPhones,mobilePhone' },
        },
      );
      return {
        // Direct line + mobile (GAL) — the company e-mail signature's T: / M:.
        businessPhone: (Array.isArray(response.data.businessPhones) ? response.data.businessPhones.find(Boolean) : null) || null,
        mobilePhone: response.data.mobilePhone || null,
        officeLocation: response.data.officeLocation || null,
        city: response.data.city || null,
        department: response.data.department || null,
        jobTitle: response.data.jobTitle || null,
        state: response.data.state || null,
        country: response.data.country || null,
        usageLocation: response.data.usageLocation || null,
        preferredLanguage: response.data.preferredLanguage || null,
      };
    } catch (error) {
      if (error.response?.status === 404) {
        logger.info(`No AD profile found for ${email}`);
      } else {
        logger.warn(`Failed to fetch AD profile for ${email}`, { status: error.response?.status });
      }
      return null;
    }
  }

  /**
   * A person's directory card for the To/Cc names (QA 12-18 Q1): display
   * name, job title, department, office. Never phones. null when Entra is not
   * configured or the address has no account (404). Any other failure
   * (timeout, 429, 5xx) THROWS, so a caller can cache "not found" for long
   * and an outage only briefly.
   */
  async getDirectoryCard(email, { timeoutMs = 2500 } = {}) {
    const address = String(email || '').trim().toLowerCase();
    if (!address.includes('@') || !this.clientId || !this.tenantId) return null;
    try {
      const token = await this.getAccessToken();
      const response = await axios.get(`${this.graphApiUrl}/users/${encodeURIComponent(address)}`, {
        headers: { Authorization: `Bearer ${token}` },
        params: { $select: 'displayName,jobTitle,department,officeLocation' },
        timeout: Number(timeoutMs) > 0 ? Number(timeoutMs) : 2500,
      });
      const d = response.data || {};
      if (!d.displayName) return null;
      return { name: d.displayName, jobTitle: d.jobTitle || null, department: d.department || null, office: d.officeLocation || null };
    } catch (error) {
      if (error.response?.status === 404) return null;
      logger.warn('Directory card lookup failed', { status: error.response?.status || null });
      throw error;
    }
  }

  /**
   * Get profiles for multiple users (officeLocation, city, state/country, etc.)
   * @param {Array<{email: string, id: number}>} users
   * @param {number} concurrency
   * @returns {Promise<Array<{id, email, officeLocation, city}>>}
   */
  async getUserProfiles(users, concurrency = 3) {
    const results = [];

    for (let i = 0; i < users.length; i += concurrency) {
      const batch = users.slice(i, i + concurrency);
      const batchResults = await Promise.all(
        batch.map(async (user) => {
          const profile = await this.getUserProfile(user.email);
          return { id: user.id, email: user.email, ...profile };
        }),
      );
      results.push(...batchResults);

      if (i + concurrency < users.length) {
        await new Promise(resolve => setTimeout(resolve, 500));
      }
    }

    return results;
  }

  /**
   * Search users in Azure AD by display name or email prefix.
   * Uses Microsoft Graph /users endpoint with $filter.
   * @param {string} query - Search term (min 2 chars)
   * @param {number} top - Max results (default 10)
   * @returns {Promise<Array<{displayName, mail, userPrincipalName, jobTitle}>>}
   */
  /**
   * Does this address correspond to a real mailbox? (QA 09-09.)
   *
   * Returns a THREE-way answer, and the middle case is the whole point:
   *   { status: 'found',       owner }  the address is a user's UPN
   *   { status: 'alias',       owner }  404 on the UPN, but it IS a
   *                                    proxyAddress/otherMail on a live
   *                                    mailbox — mail sent there is delivered
   *   { status: 'absent'            }  no account, no alias: undeliverable
   *   { status: 'unavailable'       }  Graph could not answer
   *
   * `absent` and `unavailable` MUST stay distinct. Callers refuse on absent;
   * treating an outage as absent would block ticket creation whenever Graph
   * has a bad afternoon.
   *
   * The alias branch exists because /users/{email} only resolves when the
   * address IS the UPN. Two live BGC addresses (skumar@, aschevers@) are
   * aliases on other mailboxes, so a UPN-only check would have called them
   * phantoms and rejected two real employees' tickets.
   *
   * `timeoutMs` (24 Nov 2026, optional): a per-request limit on each Graph
   * call, for callers that must never stall (workflow recipients inside ticket
   * creation). A timeout is "unavailable". Default: no limit, as before.
   * Found and alias answers carry `accountEnabled` (null when Graph left it out).
   */
  async resolveAddress(email, { timeoutMs = null } = {}) {
    const address = String(email || '').trim().toLowerCase();
    if (!address || !address.includes('@')) return { status: 'absent' };
    const timeout = Number(timeoutMs) > 0 ? { timeout: Number(timeoutMs) } : {};
    // OData string literal: a quote is doubled (o'brien@ → o''brien@).
    const odataAddress = address.replace(/'/g, "''");

    let token;
    try {
      token = await this.getAccessToken();
    } catch (error) {
      logger.warn(`Entra address check unavailable (token): ${error.message}`);
      return { status: 'unavailable' };
    }

    try {
      const res = await axios.get(`${this.graphApiUrl}/users/${encodeURIComponent(address)}`, {
        headers: { Authorization: `Bearer ${token}` },
        params: { $select: 'displayName,userPrincipalName,mail,jobTitle,department,accountEnabled,businessPhones,mobilePhone,officeLocation' },
        ...timeout,
      });
      return {
        status: 'found',
        accountEnabled: typeof res.data.accountEnabled === 'boolean' ? res.data.accountEnabled : null,
        owner: res.data.userPrincipalName || res.data.mail || address,
        mail: res.data.mail || null,
        displayName: res.data.displayName || null,
        jobTitle: res.data.jobTitle || null,
        department: res.data.department || null,
        // Approvals v3: feed the generated e-mail signature.
        businessPhone: Array.isArray(res.data.businessPhones) ? (res.data.businessPhones[0] || null) : null,
        mobilePhone: res.data.mobilePhone || null,
        officeLocation: res.data.officeLocation || null,
      };
    } catch (error) {
      if (error.response?.status !== 404) {
        logger.warn(`Entra address check unavailable for ${address}: ${error.message}`);
        return { status: 'unavailable' };
      }
    }

    // 404 on the direct lookup. Try the alias surfaces before concluding the
    // address does not exist.
    for (const filter of [
      `proxyAddresses/any(x:x eq 'smtp:${odataAddress}')`,
      `otherMails/any(x:x eq '${odataAddress}')`,
    ]) {
      try {
        const res = await axios.get(`${this.graphApiUrl}/users`, {
          headers: { Authorization: `Bearer ${token}`, ConsistencyLevel: 'eventual' },
          params: { $filter: filter, $select: 'displayName,userPrincipalName,mail,jobTitle,department,accountEnabled', $count: true, $top: 1 },
          ...timeout,
        });
        const hit = res.data?.value?.[0];
        if (hit) {
          return {
            status: 'alias',
            accountEnabled: typeof hit.accountEnabled === 'boolean' ? hit.accountEnabled : null,
            owner: hit.userPrincipalName,
            mail: hit.mail || null,
            displayName: hit.displayName || null,
            jobTitle: hit.jobTitle || null,
            department: hit.department || null,
          };
        }
      } catch (error) {
        logger.debug(`Entra alias filter failed for ${address}: ${error.message}`);
      }
    }

    return { status: 'absent' };
  }

  /** `strict` (22 Dec 2026): throw when the directory did not answer, instead of an empty list. */
  async searchUsers(query, top = 10, { strict = false } = {}) {
    if (!query || query.length < 2) return [];

    try {
      const token = await this.getAccessToken();
      const sanitized = query.replace(/"/g, '\\"');

      // Use $search for typeahead — requires ConsistencyLevel: eventual and $count=true
      const response = await axios.get(`${this.graphApiUrl}/users`, {
        headers: {
          Authorization: `Bearer ${token}`,
          ConsistencyLevel: 'eventual',
        },
        params: {
          $search: `"displayName:${sanitized}" OR "mail:${sanitized}"`,
          $select: 'displayName,mail,userPrincipalName,jobTitle,department,accountEnabled,createdDateTime',
          $top: top,
          $count: true,
        },
      });

      return (response.data?.value || []).map(u => ({
        displayName: u.displayName,
        mail: (u.mail || u.userPrincipalName || '').toLowerCase(),
        jobTitle: u.jobTitle || null,
        department: u.department || null,
        accountEnabled: typeof u.accountEnabled === 'boolean' ? u.accountEnabled : null,
        createdAt: u.createdDateTime || null,
      }));
    } catch (error) {
      logger.error('Azure AD user search failed', {
        query,
        error: error.message,
        status: error.response?.status,
        detail: error.response?.data?.error?.message,
      });

      // Fallback: try simpler $filter if $search fails (some tenants lack search index)
      try {
        const token = await this.getAccessToken();
        const escaped = query.replace(/'/g, "''");

        const fallback = await axios.get(`${this.graphApiUrl}/users`, {
          headers: {
            Authorization: `Bearer ${token}`,
            ConsistencyLevel: 'eventual',
          },
          params: {
            $filter: `startsWith(displayName,'${escaped}')`,
            $select: 'displayName,mail,userPrincipalName,jobTitle,department,accountEnabled,createdDateTime',
            $top: top,
            $count: true,
          },
        });

        return (fallback.data?.value || []).map(u => ({
          displayName: u.displayName,
          mail: (u.mail || u.userPrincipalName || '').toLowerCase(),
          jobTitle: u.jobTitle || null,
          department: u.department || null,
          accountEnabled: typeof u.accountEnabled === 'boolean' ? u.accountEnabled : null,
          createdAt: u.createdDateTime || null,
        }));
      } catch (fallbackErr) {
        logger.error('Azure AD user search fallback also failed', {
          query,
          error: fallbackErr.message,
          detail: fallbackErr.response?.data?.error?.message,
        });
        if (strict) throw fallbackErr;
        return [];
      }
    }
  }

  /**
   * Check if Azure AD is configured
   * @returns {boolean}
   */
  isConfigured() {
    return !!(this.clientId && this.clientSecret && this.tenantId);
  }
}

export default new AzureAdService();
