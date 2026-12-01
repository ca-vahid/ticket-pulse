import prisma from './prisma.js';
import azureAdService from './azureAdService.js';
import graphMailClient from '../integrations/graphMailClient.js';
import logger from '../utils/logger.js';
import { requesterTitle } from '../utils/requesterTitle.js';

const PROFILE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export const REQUESTER_PROFILE_SELECT = Object.freeze({
  id: true,
  name: true,
  email: true,
  phone: true,
  mobile: true,
  department: true,
  jobTitle: true,
  timeZone: true,
  language: true,
  entraOfficeLocation: true,
  entraCity: true,
  unattended: true,
  entraState: true,
  entraCountry: true,
  entraCountryCode: true,
  entraDepartment: true,
  entraJobTitle: true,
  entraPreferredLanguage: true,
  entraProfileSyncedAt: true,
});

const COUNTRY_CODE_BY_NAME = new Map([
  ['canada', 'CA'],
  ['united states', 'US'],
  ['united states of america', 'US'],
  ['chile', 'CL'],
  ['dominican republic', 'DO'],
  ['australia', 'AU'],
  ['united kingdom', 'GB'],
  ['uk', 'GB'],
]);

const REGION_LABELS = new Map([
  ['CA-BC', 'British Columbia'],
  ['CA-AB', 'Alberta'],
  ['CA-ON', 'Ontario'],
  ['CA-QC', 'Quebec'],
  ['CA-NB', 'New Brunswick'],
  ['CA-NS', 'Nova Scotia'],
  ['US-CO', 'Colorado'],
  ['US-TN', 'Tennessee'],
  ['MET', 'Santiago Metropolitan Region'],
  ['SDO', 'Santo Domingo'],
]);

const FRESHSERVICE_TIMEZONE_TO_IANA = new Map([
  ['Pacific Time (US & Canada)', 'America/Vancouver'],
  ['Mountain Time (US & Canada)', 'America/Edmonton'],
  ['Central Time (US & Canada)', 'America/Winnipeg'],
  ['Eastern Time (US & Canada)', 'America/Toronto'],
  ['Atlantic Time (Canada)', 'America/Halifax'],
  ['Santiago', 'America/Santiago'],
  ['Brisbane', 'Australia/Brisbane'],
  ['American Samoa', 'Pacific/Pago_Pago'],
]);

const REGION_TIMEZONE = new Map([
  ['CA-BC', 'America/Vancouver'],
  ['CA-AB', 'America/Edmonton'],
  ['CA-ON', 'America/Toronto'],
  ['CA-QC', 'America/Toronto'],
  ['CA-NB', 'America/Halifax'],
  ['CA-NS', 'America/Halifax'],
  ['US-CO', 'America/Denver'],
  ['US-TN', 'America/Chicago'],
  ['MET', 'America/Santiago'],
  ['SDO', 'America/Santo_Domingo'],
]);

const CITY_TIMEZONE = new Map([
  ['brisbane', 'Australia/Brisbane'],
  ['calgary', 'America/Edmonton'],
  ['colorado', 'America/Denver'],
  ['edmonton', 'America/Edmonton'],
  ['fredericton', 'America/Halifax'],
  ['halifax', 'America/Halifax'],
  ['kamloops', 'America/Vancouver'],
  ['kelowna', 'America/Vancouver'],
  ['kingston', 'America/Toronto'],
  ['london', 'Europe/London'],
  ['montreal', 'America/Toronto'],
  ['ottawa', 'America/Toronto'],
  ['quebec city', 'America/Toronto'],
  ['santiago', 'America/Santiago'],
  ['santo domingo', 'America/Santo_Domingo'],
  ['surrey', 'America/Vancouver'],
  ['tennessee', 'America/Chicago'],
  ['toronto', 'America/Toronto'],
  ['vancouver', 'America/Vancouver'],
  ['victoria', 'America/Vancouver'],
]);

function normalizeKeyPart(value) {
  const text = cleanString(value);
  if (!text) return null;
  const normalized = text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return normalized || null;
}

function cleanString(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text || null;
}

function upperString(value) {
  const text = cleanString(value);
  return text ? text.toUpperCase() : null;
}

function normalizeCountryCode(country, code) {
  const explicit = upperString(code);
  if (explicit) return explicit;
  const countryKey = cleanString(country)?.toLowerCase();
  return countryKey ? COUNTRY_CODE_BY_NAME.get(countryKey) || null : null;
}

function regionLabel(region) {
  const code = upperString(region);
  return code ? REGION_LABELS.get(code) || code : null;
}

function firstLocationToken(value) {
  const text = cleanString(value);
  if (!text) return null;
  return cleanString(text.split(',')[0]?.split('-')[0]);
}

function deriveCityFromFreshServiceDepartment(department) {
  const text = cleanString(department);
  if (!text) return null;
  if (/non-bgc/i.test(text)) return null;
  if (/bgc europe/i.test(text)) return null;
  if (/lab/i.test(text)) return null;
  return firstLocationToken(text);
}

function deriveTimeZoneIana({ city, state, country, countryCode, freshserviceTimeZone }) {
  const region = upperString(state);
  if (region && REGION_TIMEZONE.has(region)) return REGION_TIMEZONE.get(region);

  const cityKey = cleanString(city)?.toLowerCase();
  if (cityKey && CITY_TIMEZONE.has(cityKey)) return CITY_TIMEZONE.get(cityKey);

  const normalizedCountryCode = normalizeCountryCode(country, countryCode);
  if (normalizedCountryCode === 'CL') return 'America/Santiago';
  if (normalizedCountryCode === 'DO') return 'America/Santo_Domingo';
  if (normalizedCountryCode === 'AU' && cityKey === 'brisbane') return 'Australia/Brisbane';
  if (normalizedCountryCode === 'GB') return 'Europe/London';

  const fsTimeZone = cleanString(freshserviceTimeZone);
  return fsTimeZone ? FRESHSERVICE_TIMEZONE_TO_IANA.get(fsTimeZone) || fsTimeZone : null;
}

/**
 * The requester's time zone from their Entra location only (city / office /
 * state / country), or null. FreshService's own requester time zone is NOT
 * used here: almost every requester carries the tenant default ("Pacific Time
 * (US & Canada)" — QA 10-26 #2), so it says nothing about where they are.
 */
export function requesterEntraTimeZone(requester) {
  if (!requester) return null;
  const city = cleanString(requester.entraCity) || firstLocationToken(requester.entraOfficeLocation);
  const state = cleanString(requester.entraState);
  const country = cleanString(requester.entraCountry);
  const countryCode = cleanString(requester.entraCountryCode);
  if (!city && !state && !country && !countryCode) return null;
  return deriveTimeZoneIana({ city, state, country, countryCode, freshserviceTimeZone: null });
}

function deriveRouteKeys({ officeLocation, city, state, country, countryCode, freshserviceDepartment }) {
  const cityKey = normalizeKeyPart(city);
  const officeKey = normalizeKeyPart(officeLocation);
  const departmentKey = normalizeKeyPart(freshserviceDepartment);
  const stateKey = normalizeKeyPart(state);
  const normalizedCountryCode = normalizeCountryCode(country, countryCode);
  const countryKey = normalizeKeyPart(normalizedCountryCode || country);
  const locationCandidate = cityKey || officeKey || departmentKey;

  if (
    cityKey === 'BRISBANE'
    || officeKey === 'BRISBANE'
    || departmentKey === 'BRISBANE'
    || departmentKey?.includes('BRISBANE')
  ) {
    return {
      locationKey: 'AU-BRISBANE',
      regionKey: 'AU-BRISBANE',
    };
  }

  const locationKey = countryKey && locationCandidate
    ? `${countryKey}-${locationCandidate}`
    : locationCandidate;
  const regionKey = stateKey && countryKey
    ? `${countryKey}-${stateKey}`
    : locationKey;

  return {
    locationKey: locationKey || null,
    regionKey: regionKey || null,
  };
}

function locationSummary({ officeLocation, city, stateName, country }) {
  const parts = [];
  const office = cleanString(officeLocation);
  const cityValue = cleanString(city);
  const stateValue = cleanString(stateName);
  const countryValue = cleanString(country);

  if (office) parts.push(office);
  if (cityValue && cityValue.toLowerCase() !== office?.toLowerCase()) parts.push(cityValue);
  if (stateValue && !parts.some((part) => part.toLowerCase() === stateValue.toLowerCase())) parts.push(stateValue);
  if (countryValue && !parts.some((part) => part.toLowerCase() === countryValue.toLowerCase())) parts.push(countryValue);

  return parts.join(', ') || null;
}

function hasFreshEntraProfile(requester, now = Date.now()) {
  if (!requester?.entraProfileSyncedAt) return false;
  const syncedAt = new Date(requester.entraProfileSyncedAt).getTime();
  return Number.isFinite(syncedAt) && now - syncedAt < PROFILE_TTL_MS;
}

function normalizeGraphProfile(profile) {
  if (!profile) return null;
  if (profile.success === false || profile.error) return null;
  return {
    officeLocation: cleanString(profile.officeLocation),
    city: cleanString(profile.city),
    state: cleanString(profile.state),
    country: cleanString(profile.country),
    countryCode: upperString(profile.usageLocation || profile.countryCode),
    department: cleanString(profile.department),
    jobTitle: cleanString(profile.jobTitle),
    preferredLanguage: cleanString(profile.preferredLanguage),
  };
}

export async function fetchEntraProfile(email) {
  if (!email) return null;

  // Both clients read the same directory. When the primary is configured and
  // says "no such user", asking the mail client again cannot answer
  // differently — it only logged an error per vendor no-reply address
  // (no-reply@amazon.com ×30 in one hour, 14 Sep). Fall back ONLY when the
  // primary is not configured at all.
  if (azureAdService.isConfigured()) {
    const profile = await azureAdService.getUserProfile(email);
    return profile ? normalizeGraphProfile(profile) : null;
  }

  if (graphMailClient.isConfigured()) {
    const profile = await graphMailClient.getUserProfile(email);
    if (profile?.success) return normalizeGraphProfile(profile);
  }

  return null;
}

export async function refreshRequesterEntraProfile(requester) {
  if (!requester?.id || !requester?.email || hasFreshEntraProfile(requester)) {
    return requester;
  }
  // Unattended integration identities (continuit@, continuit+bri@, sentinel@…)
  // are not people: their office/city are set at provisioning, never by Entra.
  if (requester.unattended === true) return requester;

  try {
    const profile = await fetchEntraProfile(requester.email);
    const data = profile ? {
      entraOfficeLocation: profile.officeLocation,
      entraCity: profile.city,
      entraState: profile.state,
      entraCountry: profile.country,
      entraCountryCode: profile.countryCode,
      entraDepartment: profile.department,
      entraJobTitle: profile.jobTitle,
      entraPreferredLanguage: profile.preferredLanguage,
      entraProfileSyncedAt: new Date(),
      entraMissingAt: null,
    } : {
      // QA 09-09: a miss is recorded as a miss. Stamping entraProfileSyncedAt
      // here made an unresolvable address look freshly enriched — which is how
      // a phantom requester sat in the pickers for a month looking legitimate.
      entraMissingAt: new Date(),
    };

    return prisma.requester.update({
      where: { id: requester.id },
      data,
    });
  } catch (error) {
    logger.warn('Unable to refresh requester Entra profile', {
      requesterId: requester.id,
      email: requester.email,
      error: error.message,
    });
    return requester;
  }
}

/**
 * "Sam" from "Sam Khadem", "Khadem, Sam", "Sam Khadem (Contractor)" or
 * "sam.khadem@example.com" (QA 10-21 #4: a {{ requester.firstName }} variable).
 * Null when there is nothing name-like to use.
 */
export function requesterFirstName(requester) {
  const explicit = cleanString(requester?.firstName);
  if (explicit) return explicit;
  let name = String(requester?.name || '').replace(/\([^)]*\)/g, ' ').trim();
  if (!name && requester?.email) name = String(requester.email);
  if (!name) return null;
  if (name.includes('@')) {
    const local = name.split('@')[0].split(/[._-]+/).find((part) => /[a-z]/i.test(part));
    if (!local) return null;
    return local.charAt(0).toUpperCase() + local.slice(1).toLowerCase();
  }
  if (name.includes(',')) name = name.split(',').slice(1).join(' ').trim() || name.split(',')[0];
  const first = name.split(/\s+/).find(Boolean);
  return first || null;
}

/**
 * QA 11-30 #5b — {{ requester.greetingName }}: the requester's real first
 * name for "Hi …,", else "there". Unlike firstName it never guesses from an
 * address: the display name must be a real name — not empty, not an e-mail
 * address, not the e-mail's local part ("a.example" for a.example@…) — and
 * its first word must have a letter. "Example, Alex" reads as "Alex".
 */
// A mailbox or a team, not a person (review, 30 Nov): "IT Help Desk",
// "Example Support Team", "noreply".
const MAILBOX_NAME = /\b(?:help\s*desk|service\s*desk|team|support|no[\s-]?reply|do[\s-]?not[\s-]?reply|mailbox)\b/i;

export function requesterGreetingName(requester) {
  const raw = String(requester?.name || '').replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  if (!raw || raw.includes('@')) return 'there';
  const local = String(requester?.email || '').split('@')[0].trim().toLowerCase();
  if (local && raw.toLowerCase() === local) return 'there';
  if (MAILBOX_NAME.test(raw)) return 'there';
  let name = raw;
  if (name.includes(',')) name = name.split(',').slice(1).join(' ').trim() || name.split(',')[0].trim();
  // Words split on spaces and dots ("Alex.Example" → "Alex").
  const words = name.split(/[\s.]+/).filter(Boolean);
  if (words.length > 1 && /^it$/i.test(words[0])) return 'there'; // "IT Services", "IT Ops"
  const first = (words[0] || '').replace(/^[^\p{L}]+|[^\p{L}'’-]+$/gu, '');
  if ((first.match(/\p{L}/gu) || []).length < 2) return 'there';
  if (local && first.toLowerCase() === local) return 'there';
  return first;
}

export function requesterContextFromSource(requester, ticket = null) {
  if (!requester) return null;

  const freshserviceDepartment = cleanString(requester.department || ticket?.department);
  const officeLocation = cleanString(requester.entraOfficeLocation) || deriveCityFromFreshServiceDepartment(freshserviceDepartment);
  const city = cleanString(requester.entraCity) || deriveCityFromFreshServiceDepartment(freshserviceDepartment);
  const state = cleanString(requester.entraState);
  const stateName = regionLabel(state);
  const country = cleanString(requester.entraCountry);
  const countryCode = normalizeCountryCode(country, requester.entraCountryCode);
  const timeZone = cleanString(requester.timeZone);
  const timeZoneIana = deriveTimeZoneIana({
    city,
    state,
    country,
    countryCode,
    freshserviceTimeZone: timeZone,
  });
  const routeKeys = deriveRouteKeys({
    officeLocation,
    city,
    state,
    country,
    countryCode,
    freshserviceDepartment,
  });

  const hasEntraLocation = Boolean(
    requester.entraOfficeLocation
    || requester.entraCity
    || requester.entraState
    || requester.entraCountry
    || requester.entraCountryCode,
  );

  return {
    id: requester.id || null,
    name: requester.name || null,
    firstName: requesterFirstName(requester),
    greetingName: requesterGreetingName(requester),
    email: requester.email || null,
    // 11 Nov 2026: the flag has to survive this rebuild. The workflow engine re-reads the requester
    // here before it resolves recipients; without it the "never mail an unattended requester" guard
    // (recipientFromToken) never saw the flag and the acknowledgment was addressed to the mailbox.
    unattended: requester.unattended === true,
    phone: requester.phone || null,
    mobile: requester.mobile || null,
    department: freshserviceDepartment,
    freshserviceDepartment,
    jobTitle: requesterTitle(requester),
    freshserviceJobTitle: requester.jobTitle || null,
    entraDepartment: requester.entraDepartment || null,
    entraJobTitle: requester.entraJobTitle || null,
    officeLocation,
    city,
    state,
    provinceState: state,
    stateName,
    country,
    countryCode,
    locationKey: routeKeys.locationKey,
    regionKey: routeKeys.regionKey,
    locationSummary: locationSummary({ officeLocation, city, stateName, country }),
    locationSource: hasEntraLocation ? 'entra' : (officeLocation ? 'freshservice_department' : null),
    timeZone,
    timeZoneIana,
    language: requester.entraPreferredLanguage || requester.language || null,
    freshserviceLanguage: requester.language || null,
    profileSyncedAt: requester.entraProfileSyncedAt?.toISOString?.() || requester.entraProfileSyncedAt || null,
  };
}

export async function enrichEventContextWithRequesterProfile(eventContext) {
  const requester = eventContext?.requester;
  if (!requester) return eventContext;

  if (requester.locationKey || requester.regionKey || requester.locationSource || requester.freshserviceDepartment) {
    // Already enriched (maybe before firstName / greetingName existed): only
    // fill the names that are missing.
    const fill = {
      ...(!requester.firstName && requester.name ? { firstName: requesterFirstName(requester) } : {}),
      ...(!requester.greetingName ? { greetingName: requesterGreetingName(requester) } : {}),
    };
    return Object.keys(fill).length ? { ...eventContext, requester: { ...requester, ...fill } } : eventContext;
  }

  if (!requester.id || !prisma.requester?.findUnique) {
    return {
      ...eventContext,
      requester: requesterContextFromSource(requester),
    };
  }

  let source = requester;
  try {
    source = await prisma.requester.findUnique({
      where: { id: requester.id },
      select: REQUESTER_PROFILE_SELECT,
    }) || requester;
  } catch (error) {
    logger.debug('Unable to load requester profile cache', {
      requesterId: requester.id,
      error: error.message,
    });
  }

  const refreshed = await refreshRequesterEntraProfile(source);
  return {
    ...eventContext,
    requester: requesterContextFromSource(refreshed),
  };
}

export default {
  REQUESTER_PROFILE_SELECT,
  enrichEventContextWithRequesterProfile,
  requesterContextFromSource,
  requesterEntraTimeZone,
  requesterGreetingName,
};
