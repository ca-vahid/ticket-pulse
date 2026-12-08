import logger from '../utils/logger.js';
import { DatabaseError, NotFoundError } from '../utils/errors.js';
import prisma from './prisma.js';
import { isFreshServiceBound } from '../utils/workspaceFsBinding.js';

/** app_settings rows that are internal bookkeeping (claims), never settings. */
export const INTERNAL_KEY_PREFIXES = Object.freeze(['returned_from_team:']);

/**
 * Get FreshService config for a specific workspace by reading the Workspace row
 * and combining with global settings (domain + API key).
 */
async function getFreshServiceConfigForWorkspace(workspaceId, settingsRepo) {
  try {
    const [domain, apiKey] = await Promise.all([
      settingsRepo.get('freshservice_domain'),
      settingsRepo.get('freshservice_api_key'),
    ]);

    if (!domain || !apiKey) {
      throw new NotFoundError('FreshService domain/apiKey not configured globally');
    }

    const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId } });
    if (!workspace) {
      throw new NotFoundError(`Workspace ${workspaceId} not found`);
    }

    const linked = isFreshServiceBound(workspace);
    // FreshService exit A1 (25 Nov 2026): a linked workspace switched OFF reads
    // as not linked, so syncService._getWorkspaceConfig and the backfills refuse
    // it (409 freshservice_off). The mode read is cached and falls back to
    // 'connected' on any error; loaded lazily (fsModeService imports this file).
    let freshserviceOff = false;
    if (linked) {
      try {
        const { getModeRecord } = await import('./fsModeService.js');
        freshserviceOff = (await getModeRecord(workspace.id ?? workspaceId)).mode === 'off';
      } catch { /* connected */ }
    }

    return {
      domain,
      apiKey,
      workspaceId: workspace.freshserviceWorkspaceId ? String(workspace.freshserviceWorkspaceId) : null,
      // QA 11-24 #4 review: false for a workspace with no FreshService link
      // (id 0). Its workspaceId above is null, and a null filter means "every
      // FreshService workspace" — syncService refuses such a config.
      freshserviceLinked: linked && !freshserviceOff,
      // Why it is not linked: true = switched off (a different 409 code).
      freshserviceOff,
      defaultTimezone: workspace.defaultTimezone,
      syncIntervalMinutes: workspace.syncIntervalMinutes,
      categoryCustomField: workspace.categoryCustomField || 'security',
      tpSkillCustomField: workspace.tpSkillCustomField || 'lf_ticket_pulse_category',
      tpSubskillCustomField: workspace.tpSubskillCustomField || 'lf_ticket_pulse_subcategory',
    };
  } catch (error) {
    if (error instanceof NotFoundError) throw error;
    logger.error(`Error fetching FreshService config for workspace ${workspaceId}:`, error);
    throw new DatabaseError('Failed to fetch FreshService config for workspace', error);
  }
}

/**
 * Default settings values
 */
const DEFAULT_SETTINGS = {
  freshservice_domain: '',
  freshservice_api_key: '',
  sync_interval_minutes: 5,
  default_timezone: 'America/Vancouver',
  dashboard_refresh_seconds: 30,
  csat_sync_days: '90',
  avoidance_min_wait_minutes: '15',
  avoidance_min_sample_size: '5',
  avoidance_flag_threshold: '0.35',
  avoidance_watch_threshold: '0.15',
  avoidance_easy_categories: '[]',
  service_account_names: '',
  sendgrid_api_key: '',
  sendgrid_from_email: '',
  sendgrid_from_name: '',
  twilio_account_sid: '',
  twilio_auth_token: '',
  twilio_from_number: '',
  twilio_whatsapp_sender: '',
  twilio_whatsapp_messaging_service_sid: '',
  twilio_whatsapp_content_sid: '',
  twilio_whatsapp_content_variables: '{"1":"{{message}}"}',
};

/**
 * Repository for AppSettings operations
 */
class SettingsRepository {
  /**
   * Get a specific setting by key
   * @param {string} key - Setting key
   * @returns {Promise<string|number|null>} Setting value
   */
  async get(key) {
    try {
      const setting = await prisma.appSettings.findUnique({
        where: { key },
      });

      if (!setting) {
        // Return default value if available
        return DEFAULT_SETTINGS[key] !== undefined ? DEFAULT_SETTINGS[key] : null;
      }

      return setting.value;
    } catch (error) {
      logger.error(`Error fetching setting ${key}:`, error);
      throw new DatabaseError(`Failed to fetch setting ${key}`, error);
    }
  }

  /**
   * Set a specific setting
   * @param {string} key - Setting key
   * @param {string|number} value - Setting value
   * @returns {Promise<Object>} Updated or created setting
   */
  async set(key, value) {
    try {
      return await prisma.appSettings.upsert({
        where: { key },
        update: {
          value: String(value),
          updatedAt: new Date(),
        },
        create: {
          key,
          value: String(value),
        },
      });
    } catch (error) {
      logger.error(`Error setting ${key}:`, error);
      throw new DatabaseError(`Failed to set ${key}`, error);
    }
  }

  /**
   * Get all settings as a key-value object
   * @returns {Promise<Object>} All settings
   */
  async getAll() {
    try {
      const settings = await prisma.appSettings.findMany();

      // Start with defaults
      const result = { ...DEFAULT_SETTINGS };

      // Override with database values. Internal claim rows (one return per
      // hand-over, handBackService) are bookkeeping, not settings: never shown
      // by GET /api/settings, so a Settings save never writes them back.
      settings.forEach(setting => {
        if (INTERNAL_KEY_PREFIXES.some((prefix) => String(setting.key).startsWith(prefix))) return;
        result[setting.key] = setting.value;
      });

      return result;
    } catch (error) {
      logger.error('Error fetching all settings:', error);
      throw new DatabaseError('Failed to fetch all settings', error);
    }
  }

  /**
   * Update multiple settings at once
   * @param {Object} settings - Key-value pairs of settings to update
   * @returns {Promise<number>} Number of settings updated
   */
  async setMany(settings) {
    try {
      const operations = Object.entries(settings).map(([key, value]) =>
        prisma.appSettings.upsert({
          where: { key },
          update: {
            value: String(value),
            updatedAt: new Date(),
          },
          create: {
            key,
            value: String(value),
          },
        }),
      );

      await Promise.all(operations);
      logger.info(`Updated ${operations.length} settings`);
      return operations.length;
    } catch (error) {
      logger.error('Error updating multiple settings:', error);
      throw new DatabaseError('Failed to update multiple settings', error);
    }
  }

  /**
   * Delete a specific setting
   * @param {string} key - Setting key
   * @returns {Promise<boolean>} True if deleted, false if not found
   */
  async delete(key) {
    try {
      await prisma.appSettings.delete({
        where: { key },
      });
      logger.info(`Deleted setting: ${key}`);
      return true;
    } catch (error) {
      if (error.code === 'P2025') {
        return false; // Setting not found
      }
      logger.error(`Error deleting setting ${key}:`, error);
      throw new DatabaseError(`Failed to delete setting ${key}`, error);
    }
  }

  /**
   * Initialize default settings if they don't exist
   * @returns {Promise<number>} Number of settings initialized
   */
  async initializeDefaults() {
    try {
      const operations = Object.entries(DEFAULT_SETTINGS).map(([key, value]) =>
        prisma.appSettings.upsert({
          where: { key },
          update: {}, // Don't update if exists
          create: {
            key,
            value: String(value),
          },
        }),
      );

      await Promise.all(operations);
      logger.info('Default settings initialized');
      return operations.length;
    } catch (error) {
      logger.error('Error initializing default settings:', error);
      throw new DatabaseError('Failed to initialize default settings', error);
    }
  }

  /**
   * Check if FreshService is configured
   * @returns {Promise<boolean>} True if configured
   */
  async isFreshServiceConfigured() {
    try {
      const domain = await this.get('freshservice_domain');
      const apiKey = await this.get('freshservice_api_key');

      return Boolean(domain && apiKey);
    } catch (error) {
      logger.error('Error checking FreshService configuration:', error);
      return false;
    }
  }

  /**
   * Get FreshService configuration
   * @returns {Promise<Object>} FreshService config
   */
  async getFreshServiceConfig() {
    try {
      const [domain, apiKey, workspaceId] = await Promise.all([
        this.get('freshservice_domain'),
        this.get('freshservice_api_key'),
        this.get('freshservice_workspace_id'),
      ]);

      if (!domain || !apiKey) {
        throw new NotFoundError('FreshService configuration not found');
      }

      return {
        domain,
        apiKey,
        workspaceId: workspaceId || null,
      };
    } catch (error) {
      if (error instanceof NotFoundError) {
        throw error;
      }
      logger.error('Error fetching FreshService config:', error);
      throw new DatabaseError('Failed to fetch FreshService configuration', error);
    }
  }

  /**
   * Get FreshService config for a specific workspace.
   * Uses global domain/apiKey from app_settings + workspace-specific workspace ID.
   */
  async getFreshServiceConfigForWorkspace(workspaceId) {
    return getFreshServiceConfigForWorkspace(workspaceId, this);
  }

  /**
   * Get the list of service account names (used to identify app-made assignments)
   * @returns {Promise<string[]>} Array of service account names (lowercased for comparison)
   */
  async getServiceAccountNames() {
    try {
      const raw = await this.get('service_account_names');
      if (!raw || !raw.trim()) return [];
      return raw.split(',').map(n => n.trim()).filter(Boolean);
    } catch (error) {
      logger.error('Error fetching service account names:', error);
      return [];
    }
  }

  /**
   * Names for utils/assignerKind.js: the service accounts (the AI) plus every
   * integration in the workspace, by API key or OAuth client name (ContinuIT
   * is an OAuth client). Revoked ones included: their past assignments still
   * carry the name.
   */
  async getAssignerNames(workspaceId) {
    const namesOf = (read) => (workspaceId
      ? Promise.resolve().then(read).catch((error) => {
        logger.error('Error fetching integration names:', error);
        return [];
      })
      : Promise.resolve([]));
    const [serviceAccountNames, keys, clients] = await Promise.all([
      this.getServiceAccountNames(),
      namesOf(() => prisma.apiKey.findMany({ where: { workspaceId }, select: { name: true } })),
      namesOf(() => prisma.oAuthClient.findMany({ where: { workspaceId }, select: { name: true } })),
    ]);
    return { serviceAccountNames, automationNames: [...new Set([...keys, ...clients].map((k) => k.name).filter(Boolean))] };
  }

  /**
   * Get global Twilio notification provider configuration.
   * app_settings wins; environment variables are a deployment fallback.
   */
  async getTwilioConfig() {
    try {
      const [
        accountSid,
        authToken,
        fromNumber,
        whatsappSender,
        whatsappMessagingServiceSid,
        whatsappContentSid,
        whatsappContentVariables,
      ] = await Promise.all([
        this.get('twilio_account_sid'),
        this.get('twilio_auth_token'),
        this.get('twilio_from_number'),
        this.get('twilio_whatsapp_sender'),
        this.get('twilio_whatsapp_messaging_service_sid'),
        this.get('twilio_whatsapp_content_sid'),
        this.get('twilio_whatsapp_content_variables'),
      ]);

      const trimOrNull = (value) => {
        const trimmed = String(value || '').trim();
        return trimmed || null;
      };

      const effectiveFromNumber = trimOrNull(fromNumber) || trimOrNull(process.env.TWILIO_FROM_NUMBER);

      return {
        accountSid: trimOrNull(accountSid) || trimOrNull(process.env.TWILIO_ACCOUNT_SID),
        authToken: trimOrNull(authToken) || trimOrNull(process.env.TWILIO_AUTH_TOKEN),
        fromNumber: effectiveFromNumber,
        voiceFromNumber: effectiveFromNumber,
        whatsappSender: trimOrNull(whatsappSender) || trimOrNull(process.env.TWILIO_WHATSAPP_SENDER) || effectiveFromNumber,
        whatsappMessagingServiceSid: trimOrNull(whatsappMessagingServiceSid) || trimOrNull(process.env.TWILIO_WHATSAPP_MESSAGING_SERVICE_SID),
        whatsappContentSid: trimOrNull(whatsappContentSid) || trimOrNull(process.env.TWILIO_WHATSAPP_CONTENT_SID),
        whatsappContentVariables: trimOrNull(whatsappContentVariables) || trimOrNull(process.env.TWILIO_WHATSAPP_CONTENT_VARIABLES) || DEFAULT_SETTINGS.twilio_whatsapp_content_variables,
      };
    } catch (error) {
      logger.error('Error fetching Twilio config:', error);
      const fallbackFromNumber = process.env.TWILIO_FROM_NUMBER || null;
      return {
        accountSid: process.env.TWILIO_ACCOUNT_SID || null,
        authToken: process.env.TWILIO_AUTH_TOKEN || null,
        fromNumber: fallbackFromNumber,
        voiceFromNumber: fallbackFromNumber,
        whatsappSender: process.env.TWILIO_WHATSAPP_SENDER || fallbackFromNumber,
        whatsappMessagingServiceSid: process.env.TWILIO_WHATSAPP_MESSAGING_SERVICE_SID || null,
        whatsappContentSid: process.env.TWILIO_WHATSAPP_CONTENT_SID || null,
        whatsappContentVariables: process.env.TWILIO_WHATSAPP_CONTENT_VARIABLES || DEFAULT_SETTINGS.twilio_whatsapp_content_variables,
      };
    }
  }

  /**
   * Get global SendGrid notification provider configuration.
   * app_settings wins; environment variables are a deployment fallback.
   */
  async getSendGridConfig() {
    const trimOrNull = (value) => {
      const trimmed = String(value || '').trim();
      return trimmed || null;
    };
    const parsePort = (value) => {
      const port = Number.parseInt(value, 10);
      return Number.isFinite(port) && port > 0 ? port : 587;
    };
    const smtpConfig = {
      smtpHost: trimOrNull(process.env.SMTP_HOST),
      smtpPort: parsePort(process.env.SMTP_PORT),
      smtpUser: trimOrNull(process.env.SMTP_USER),
      smtpPassword: trimOrNull(process.env.SMTP_PASSWORD),
      smtpFromEmail: trimOrNull(process.env.SMTP_FROM_EMAIL),
    };
    const smtpConfigured = Boolean(
      smtpConfig.smtpHost
      && smtpConfig.smtpUser
      && smtpConfig.smtpPassword
      && smtpConfig.smtpFromEmail,
    );

    try {
      const [apiKey, fromEmail, fromName] = await Promise.all([
        this.get('sendgrid_api_key'),
        this.get('sendgrid_from_email'),
        this.get('sendgrid_from_name'),
      ]);

      const effectiveApiKey = trimOrNull(apiKey) || trimOrNull(process.env.SENDGRID_API_KEY);
      const effectiveFromEmail = trimOrNull(fromEmail) || trimOrNull(process.env.SENDGRID_FROM_EMAIL);
      const apiConfigured = Boolean(effectiveApiKey && effectiveFromEmail);

      return {
        apiKey: effectiveApiKey,
        fromEmail: effectiveFromEmail,
        // Global default sender display name (Phase EB); per-workspace
        // overrides layer on top via workspaceEmailIdentityService.
        fromName: trimOrNull(fromName) || trimOrNull(process.env.SENDGRID_FROM_NAME) || 'Ticket Pulse',
        ...smtpConfig,
        smtpConfigured,
        configured: apiConfigured || smtpConfigured,
        mode: apiConfigured ? 'api' : (smtpConfigured ? 'smtp' : 'missing'),
      };
    } catch (error) {
      logger.error('Error fetching SendGrid config:', error);
      const fallbackApiKey = trimOrNull(process.env.SENDGRID_API_KEY);
      const fallbackFromEmail = trimOrNull(process.env.SENDGRID_FROM_EMAIL);
      const apiConfigured = Boolean(fallbackApiKey && fallbackFromEmail);
      return {
        apiKey: fallbackApiKey,
        fromEmail: fallbackFromEmail,
        fromName: trimOrNull(process.env.SENDGRID_FROM_NAME) || 'Ticket Pulse',
        ...smtpConfig,
        smtpConfigured,
        configured: apiConfigured || smtpConfigured,
        mode: apiConfigured ? 'api' : (smtpConfigured ? 'smtp' : 'missing'),
      };
    }
  }

  async getSyncConfig() {
    try {
      const [intervalMinutes, defaultTimezone] = await Promise.all([
        this.get('sync_interval_minutes'),
        this.get('default_timezone'),
      ]);

      return {
        intervalMinutes: Number(intervalMinutes),
        defaultTimezone: String(defaultTimezone),
      };
    } catch (error) {
      logger.error('Error fetching sync config:', error);
      throw new DatabaseError('Failed to fetch sync configuration', error);
    }
  }
  /**
   * Get avoidance analysis configuration
   * @returns {Promise<Object>} Avoidance config with parsed numeric values
   */
  async getAvoidanceConfig() {
    try {
      const [minWait, minSample, flagThreshold, watchThreshold, easyCategories] = await Promise.all([
        this.get('avoidance_min_wait_minutes'),
        this.get('avoidance_min_sample_size'),
        this.get('avoidance_flag_threshold'),
        this.get('avoidance_watch_threshold'),
        this.get('avoidance_easy_categories'),
      ]);

      let parsedCategories = [];
      try { parsedCategories = JSON.parse(easyCategories || '[]'); } catch { /* keep empty */ }

      return {
        minWaitMinutes: Number(minWait) || 15,
        minSampleSize: Number(minSample) || 5,
        flagThreshold: Number(flagThreshold) || 0.35,
        watchThreshold: Number(watchThreshold) || 0.15,
        easyCategories: parsedCategories,
      };
    } catch (error) {
      logger.error('Error fetching avoidance config:', error);
      return {
        minWaitMinutes: 15,
        minSampleSize: 5,
        flagThreshold: 0.35,
        watchThreshold: 0.15,
        easyCategories: [],
      };
    }
  }
}

export default new SettingsRepository();
