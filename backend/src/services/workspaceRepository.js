import prisma from './prisma.js';
import logger from '../utils/logger.js';
import { DatabaseError, NotFoundError } from '../utils/errors.js';
import { roleOverrideForRequest } from './viewAsContext.js';
import { onTechnicianAccessChanged } from './accessCacheBus.js';

/**
 * Merge access-row workspaces with technician workspaces, deduped by id.
 * The ACCESS row wins the role label when both lists grant the same
 * workspace; technician-only rows keep their 'agent' label. Sorted by name
 * for a stable picker. Pure function — exported for the auth login/session
 * paths (Phase A1 picker merge) and unit tests.
 */
export function mergeWorkspaceLists(accessible = [], technician = []) {
  const byId = new Map();
  for (const ws of technician) byId.set(ws.id, ws);
  for (const ws of accessible) byId.set(ws.id, ws); // access-role wins
  return [...byId.values()].sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

// Workspace access role per (email, workspace), 30 s (perf Phase 1; see getAccessRole).
const ACCESS_ROLE_TTL_MS = 30_000;
const ACCESS_ROLE_MAX_ENTRIES = 5_000;
const accessRoleCache = new Map(); // `${email}|${workspaceId}` -> { role, at }
const accessRoleKey = (email, workspaceId) => `${String(email || '').toLowerCase()}|${Number(workspaceId)}`;

/**
 * Forget cached access roles: one (email, workspace), every workspace of one
 * email, or everything (no arguments). Called by every write path of
 * workspace_access rows.
 */
// Bumped by every invalidation: a read that started before one never writes
// its (possibly pre-change) answer back into the cache.
let accessRoleGeneration = 0;

/** Forget every cached technician check (a technician was switched off). */
export function invalidateTechnicianAccessCache() {
  accessRoleGeneration += 1;
  for (const k of [...accessRoleCache.keys()]) if (k.startsWith('tech|')) accessRoleCache.delete(k);
}
onTechnicianAccessChanged(invalidateTechnicianAccessCache);

export function invalidateAccessRoleCache(email = null, workspaceId = null) {
  accessRoleGeneration += 1;
  if (!email) { accessRoleCache.clear(); return; }
  if (workspaceId !== null && workspaceId !== undefined) {
    const key = accessRoleKey(email, workspaceId);
    accessRoleCache.delete(key);
    accessRoleCache.delete(`tech|${key}`);
    return;
  }
  const prefix = `${String(email).toLowerCase()}|`;
  for (const k of [...accessRoleCache.keys()]) if (k.startsWith(prefix) || k.startsWith(`tech|${prefix}`)) accessRoleCache.delete(k);
}

class WorkspaceRepository {
  async getAll() {
    try {
      return await prisma.workspace.findMany({
        where: { isActive: true },
        orderBy: { name: 'asc' },
      });
    } catch (error) {
      logger.error('Error fetching workspaces:', error);
      throw new DatabaseError('Failed to fetch workspaces', error);
    }
  }

  async getById(id) {
    try {
      const ws = await prisma.workspace.findUnique({ where: { id } });
      if (!ws) throw new NotFoundError(`Workspace ${id} not found`);
      return ws;
    } catch (error) {
      if (error instanceof NotFoundError) throw error;
      logger.error(`Error fetching workspace ${id}:`, error);
      throw new DatabaseError(`Failed to fetch workspace ${id}`, error);
    }
  }

  async getBySlug(slug) {
    try {
      return await prisma.workspace.findUnique({ where: { slug } });
    } catch (error) {
      logger.error(`Error fetching workspace by slug ${slug}:`, error);
      throw new DatabaseError(`Failed to fetch workspace ${slug}`, error);
    }
  }

  async create(data) {
    try {
      return await prisma.workspace.create({
        data: {
          name: data.name,
          slug: data.slug,
          freshserviceWorkspaceId: BigInt(data.freshserviceWorkspaceId),
          defaultTimezone: data.defaultTimezone || 'America/Vancouver',
          syncIntervalMinutes: data.syncIntervalMinutes || 5,
          isActive: data.isActive !== undefined ? data.isActive : true,
        },
      });
    } catch (error) {
      logger.error('Error creating workspace:', error);
      throw new DatabaseError('Failed to create workspace', error);
    }
  }

  async update(id, data) {
    try {
      const updateData = {};
      if (data.name !== undefined) updateData.name = data.name;
      if (data.slug !== undefined) updateData.slug = data.slug;
      if (data.freshserviceWorkspaceId !== undefined) {
        updateData.freshserviceWorkspaceId = BigInt(data.freshserviceWorkspaceId);
      }
      if (data.defaultTimezone !== undefined) updateData.defaultTimezone = data.defaultTimezone;
      if (data.syncIntervalMinutes !== undefined) {
        const n = Math.trunc(Number(data.syncIntervalMinutes));
        updateData.syncIntervalMinutes = Number.isFinite(n) && n >= 1 ? Math.min(1440, n) : 5;
      }
      if (data.fastSyncIntervalMinutes !== undefined) {
        // v3.8.91: assignment fast-sync cadence, 1..30 minutes.
        const n = Math.trunc(Number(data.fastSyncIntervalMinutes));
        updateData.fastSyncIntervalMinutes = Number.isFinite(n) && n >= 1 ? Math.min(30, n) : 1;
      }
      if (data.isActive !== undefined) updateData.isActive = data.isActive;
      if (data.nativeTicketingEnabled !== undefined) {
        updateData.nativeTicketingEnabled = data.nativeTicketingEnabled === true;
      }
      if (data.defaultInternalGroupId !== undefined) {
        // Default internal group for new tickets (QA 08-06 #1); null clears it.
        updateData.defaultInternalGroupId = data.defaultInternalGroupId === null
          ? null
          : Number(data.defaultInternalGroupId);
      }
      if (data.internalDomains !== undefined) {
        // Normalize: lowercase bare domains ("BGCengineering.ca", "@x.com",
        // "user@x.com" all → "x.com"), deduped, empty entries dropped.
        const cleaned = (Array.isArray(data.internalDomains) ? data.internalDomains : [])
          .map((d) => String(d || '').trim().toLowerCase().replace(/^.*@/, ''))
          .filter((d) => /^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/.test(d));
        updateData.internalDomains = [...new Set(cleaned)];
      }

      return await prisma.workspace.update({
        where: { id },
        data: updateData,
      });
    } catch (error) {
      if (error.code === 'P2025') throw new NotFoundError(`Workspace ${id} not found`);
      logger.error(`Error updating workspace ${id}:`, error);
      throw new DatabaseError(`Failed to update workspace ${id}`, error);
    }
  }

  /**
   * Get all workspaces a user has access to (by email).
   * Returns workspace data with the user's role in each.
   */
  async getAccessibleWorkspaces(email) {
    try {
      const accessRecords = await prisma.workspaceAccess.findMany({
        where: { email: email.toLowerCase() },
        include: { workspace: true },
      });

      return accessRecords
        .filter(a => a.workspace.isActive)
        .map(a => ({
          id: a.workspace.id,
          name: a.workspace.name,
          slug: a.workspace.slug,
          role: a.role,
          freshserviceWorkspaceId: a.workspace.freshserviceWorkspaceId,
          defaultTimezone: a.workspace.defaultTimezone,
          nativeTicketingEnabled: a.workspace.nativeTicketingEnabled === true,
        }));
    } catch (error) {
      logger.error(`Error fetching accessible workspaces for ${email}:`, error);
      throw new DatabaseError('Failed to fetch accessible workspaces', error);
    }
  }

  /**
   * Workspaces where the user is an active technician. This is how agent-role
   * users (no workspace_access rows) get a workspace for native ticketing.
   */
  async getTechnicianWorkspaces(email) {
    try {
      const techs = await prisma.technician.findMany({
        where: {
          email: { equals: String(email || '').toLowerCase(), mode: 'insensitive' },
          isActive: true,
          workspace: { isActive: true },
        },
        include: { workspace: true },
        orderBy: { workspaceId: 'asc' },
      });
      const seen = new Set();
      return techs
        .filter(t => !seen.has(t.workspaceId) && seen.add(t.workspaceId))
        .map(t => ({
          id: t.workspace.id,
          name: t.workspace.name,
          slug: t.workspace.slug,
          role: 'agent',
          freshserviceWorkspaceId: t.workspace.freshserviceWorkspaceId,
          defaultTimezone: t.workspace.defaultTimezone,
          nativeTicketingEnabled: t.workspace.nativeTicketingEnabled === true,
        }));
    } catch (error) {
      logger.error(`Error fetching technician workspaces for ${email}:`, error);
      throw new DatabaseError('Failed to fetch technician workspaces', error);
    }
  }

  /**
   * Union of the user's access-row workspaces and technician workspaces,
   * deduped by id — the ACCESS role wins the label when both grant the same
   * workspace (Phase A1 picker merge). A partial grant (one access row) must
   * never shrink the picker below what the user's technician profiles cover.
   */
  async getMergedWorkspaces(email) {
    const [accessible, technician] = await Promise.all([
      this.getAccessibleWorkspaces(email),
      this.getTechnicianWorkspaces(email),
    ]);
    return mergeWorkspaceLists(accessible, technician);
  }

  /**
   * True when the user is an active technician in the given workspace —
   * the membership check behind the agent-allowed read tier (Phase A1):
   * global-'agent' users have no workspace_access rows but their technician
   * profile grants the ticket queue's read set (/sse, ticket types).
   */
  async hasActiveTechnician(email, workspaceId) {
    // Perf Phase 1: same 30 s cache as getAccessRole (the agent tier asks on
    // every request). A technician switched off loses this path within 30 s.
    const ttl = this.accessRoleCacheTtlMs ?? (process.env.NODE_ENV === 'test' ? 0 : ACCESS_ROLE_TTL_MS);
    const key = `tech|${accessRoleKey(email, workspaceId)}`;
    if (ttl) {
      const hit = accessRoleCache.get(key);
      if (hit && Date.now() - hit.at < ttl) return hit.role;
    }
    const generation = accessRoleGeneration;
    try {
      const tech = await prisma.technician.findFirst({
        where: {
          workspaceId,
          isActive: true,
          email: { equals: String(email || '').toLowerCase(), mode: 'insensitive' },
        },
        select: { id: true },
      });
      const isTech = Boolean(tech);
      if (ttl && generation === accessRoleGeneration) {
        if (accessRoleCache.size >= ACCESS_ROLE_MAX_ENTRIES) accessRoleCache.delete(accessRoleCache.keys().next().value);
        accessRoleCache.set(key, { role: isTech, at: Date.now() });
      }
      return isTech;
    } catch (error) {
      // 16 Sep 2026: a swallowed DB error read as "not a member" and 12 users
      // saw "You do not have access" during a 17-minute database outage.
      // Throw instead — every caller's catch already treats a DB failure as
      // "not an access decision", and the error handler maps it to 503.
      logger.error(`Error checking technician membership for ${email}:`, error);
      throw new DatabaseError('Failed to check technician membership', error);
    }
  }

  /**
   * Check if a user has access to a specific workspace. Returns the role
   * ('viewer'|'admin') or null if no access.
   */
  async getAccessRole(email, workspaceId) {
    // "View as a role": the role being tried on, for the viewer in this request only.
    const tried = roleOverrideForRequest(email, workspaceId);
    if (tried !== undefined) return tried;
    // Perf Phase 1 (6 Dec 2026): every gated request asked the database for
    // this row (often twice). The answer is kept 30 s per (email, workspace);
    // grantAccess / revokeAccess clear it at once, so a change made in the
    // app applies on the next request. Errors are never cached.
    const ttl = this.accessRoleCacheTtlMs ?? (process.env.NODE_ENV === 'test' ? 0 : ACCESS_ROLE_TTL_MS);
    const key = accessRoleKey(email, workspaceId);
    if (ttl) {
      const hit = accessRoleCache.get(key);
      if (hit && Date.now() - hit.at < ttl) return hit.role;
    }
    const generation = accessRoleGeneration;
    try {
      const record = await prisma.workspaceAccess.findUnique({
        where: { email_workspaceId: { email: email.toLowerCase(), workspaceId } },
      });
      const role = record?.role || null;
      // A grant/revoke landed while this read was in flight: answer, don't cache.
      if (ttl && generation === accessRoleGeneration) {
        if (accessRoleCache.size >= ACCESS_ROLE_MAX_ENTRIES) accessRoleCache.delete(accessRoleCache.keys().next().value);
        accessRoleCache.set(key, { role, at: Date.now() });
      }
      return role;
    } catch (error) {
      // See hasActiveTechnician: a DB failure must never masquerade as "no access".
      logger.error(`Error checking workspace access for ${email}:`, error);
      throw new DatabaseError('Failed to check workspace access', error);
    }
  }

  async grantAccess(email, workspaceId, role = 'viewer') {
    try {
      return await prisma.workspaceAccess.upsert({
        where: {
          email_workspaceId: { email: email.toLowerCase(), workspaceId },
        },
        update: { role },
        create: { email: email.toLowerCase(), workspaceId, role },
      });
    } catch (error) {
      logger.error(`Error granting workspace access for ${email}:`, error);
      throw new DatabaseError('Failed to grant workspace access', error);
    } finally {
      invalidateAccessRoleCache(email, workspaceId);
    }
  }

  async revokeAccess(email, workspaceId) {
    try {
      await prisma.workspaceAccess.delete({
        where: {
          email_workspaceId: { email: email.toLowerCase(), workspaceId },
        },
      });
      return true;
    } catch (error) {
      if (error.code === 'P2025') return false;
      logger.error(`Error revoking workspace access for ${email}:`, error);
      throw new DatabaseError('Failed to revoke workspace access', error);
    } finally {
      invalidateAccessRoleCache(email, workspaceId);
    }
  }

  async getAccessList(workspaceId) {
    try {
      return await prisma.workspaceAccess.findMany({
        where: { workspaceId },
        orderBy: { email: 'asc' },
      });
    } catch (error) {
      logger.error(`Error fetching access list for workspace ${workspaceId}:`, error);
      throw new DatabaseError('Failed to fetch workspace access list', error);
    }
  }

  /**
   * App-access ∪ active-technician union for a workspace (Mega 08-23 AC3):
   * one row per person, keyed by email. Technicians carry name/photo and
   * technicianId; accessRole is the workspace_access role or null for
   * technician-only people (no app access — the Marcus case). Access-only
   * rows (non-technician users) come back with name/photoUrl null.
   */
  async getWorkspaceMembers(workspaceId) {
    try {
      const [accessRows, technicians] = await Promise.all([
        prisma.workspaceAccess.findMany({
          where: { workspaceId },
          orderBy: { email: 'asc' },
        }),
        prisma.technician.findMany({
          where: { workspaceId, isActive: true },
          select: { id: true, name: true, email: true, photoUrl: true },
          orderBy: { name: 'asc' },
        }),
      ]);

      const byEmail = new Map();
      for (const t of technicians) {
        const email = String(t.email || '').trim().toLowerCase();
        if (!email) continue; // access is keyed by email — nothing to join on
        byEmail.set(email, {
          email,
          name: t.name,
          photoUrl: t.photoUrl || null,
          technicianId: t.id,
          accessRole: null,
        });
      }
      for (const row of accessRows) {
        const email = String(row.email || '').trim().toLowerCase();
        if (!email) continue;
        const existing = byEmail.get(email);
        if (existing) {
          existing.accessRole = row.role;
        } else {
          byEmail.set(email, {
            email,
            name: null,
            photoUrl: null,
            technicianId: null,
            accessRole: row.role,
          });
        }
      }

      // v3.8.93: app-only grants (observers, admin accounts) get a display
      // name from the directory so they read as people everywhere — and so
      // the approval-manager picker can find "Neville", not just "nvyland".
      const rows = [...byEmail.values()];
      try {
        const { fillPersonNames } = await import('./personDirectoryService.js');
        await fillPersonNames(rows);
        // Unified roster (v3.8.94): app-only people carry an Entra photo like
        // everyone else. Few rows, 12h-cached data URIs — cheap.
        const { getCachedUserPhoto } = await import('./userPhotoService.js');
        for (const r of rows) {
          if (r.technicianId || r.photoUrl) continue;
          r.photoUrl = await getCachedUserPhoto(r.email).catch(() => null);
        }
      } catch (err) {
        logger.debug?.(`Member name fill skipped: ${err.message}`);
      }
      return rows.sort((a, b) =>
        String(a.name || a.email).localeCompare(String(b.name || b.email)));
    } catch (error) {
      logger.error(`Error fetching workspace members for workspace ${workspaceId}:`, error);
      throw new DatabaseError('Failed to fetch workspace members', error);
    }
  }

  async getAllActive() {
    try {
      return await prisma.workspace.findMany({
        where: { isActive: true },
        orderBy: { id: 'asc' },
      });
    } catch (error) {
      logger.error('Error fetching active workspaces:', error);
      throw new DatabaseError('Failed to fetch active workspaces', error);
    }
  }

  async getAllInactive() {
    try {
      return await prisma.workspace.findMany({
        where: { isActive: false },
        orderBy: { id: 'asc' },
      });
    } catch (error) {
      logger.error('Error fetching inactive workspaces:', error);
      throw new DatabaseError('Failed to fetch inactive workspaces', error);
    }
  }

  async getByFreshserviceId(freshserviceWorkspaceId) {
    try {
      return await prisma.workspace.findFirst({
        where: { freshserviceWorkspaceId: BigInt(freshserviceWorkspaceId) },
      });
    } catch (error) {
      logger.error(`Error fetching workspace by FS ID ${freshserviceWorkspaceId}:`, error);
      throw new DatabaseError('Failed to fetch workspace by FreshService ID', error);
    }
  }
}

export default new WorkspaceRepository();
