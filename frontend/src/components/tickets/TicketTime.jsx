import { createContext, useContext, useMemo } from 'react';
import { PACIFIC, agoWords, isRecent, viewerTimeZone, zonedTime } from '../../utils/ticketDates';
import { resolveViewerZone } from '../../utils/viewerTimeZone';
import { formatDay, formatDayTime, timeAgo, timeAgoShort } from './ticketUi';

/**
 * One time-zone rule for the whole ticket page (QA 12-14 #2, review round 1:
 * "don't mix zones on one screen"). The ticket page — and the queue's peek
 * preview of a ticket — provide { viewerZone, workspaceZone }; every absolute
 * time inside reads through useTicketTime() or <TicketTime>, which apply
 * zonedTime: the viewer's zone, its short label only when it is not the
 * workspace's clock, the workspace's reading (with its city) in the tooltip.
 *
 * Outside a provider (the queue list, other pages) the same calls keep those
 * pages' current behaviour: the browser's zone, the full local time as tooltip.
 */
export const TicketTimeContext = createContext(null);

/**
 * { viewerZone, workspaceZone } for a ticket screen. `profileZone` = the
 * viewer's technician zone (may be null); `viewerTime` = the server's answer
 * (QA 12-17 #1: their own choice or a Vacation Pulse trip wins; else today's
 * profile/browser rule).
 */
export function ticketZones({ profileZone = null, viewerTime = null, workspaceZone = null, ready = true } = {}) {
  const work = workspaceZone || PACIFIC;
  if (!ready) return { viewerZone: work, workspaceZone: work };
  const viewerZone = viewerTime ? resolveViewerZone({ viewerTime, profileZone }).zone : viewerTimeZone(profileZone);
  return { viewerZone, workspaceZone: work };
}

export function TicketTimeProvider({ zones, children }) {
  const viewerZone = zones?.viewerZone || null;
  const workspaceZone = zones?.workspaceZone || null;
  const value = useMemo(() => (viewerZone || workspaceZone ? { viewerZone, workspaceZone } : null), [viewerZone, workspaceZone]);
  return <TicketTimeContext.Provider value={value}>{children}</TicketTimeContext.Provider>;
}

const localTitle = (value) => {
  if (!value) return '';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString();
};
const localTime = (value) => {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
};

/** The formatter for a set of zones (null = the browser-local behaviour pages had before). */
export function makeTicketTime(zones) {
  if (!zones) {
    const at = (value, style) => {
      const text = style === 'day' ? formatDay(value) : style === 'time' ? localTime(value) : formatDayTime(value);
      return { text, title: localTitle(value), differs: false };
    };
    return {
      zoned: false,
      at,
      ago: timeAgo,
      dayTime: (v) => at(v, 'dayTime').text,
      day: (v) => at(v, 'day').text,
      time: (v) => at(v, 'time').text,
      when: (v) => at(v, 'dayTime').text,
      title: localTitle,
      once: (v) => (isRecent(v) ? agoWords(v) : formatDayTime(v)),
    };
  }
  const at = (value, style = 'dayTime') => zonedTime(value, zones, style);
  return {
    zoned: true,
    zones,
    at,
    // timeAgo's shape; past a week its date reads in the same zone as the rest.
    ago: (v) => {
      const ms = v ? Date.now() - new Date(v).getTime() : NaN;
      if (Number.isNaN(ms)) return '—';
      return ms < 7 * 24 * 3600 * 1000 ? timeAgoShort(v) : at(v, 'day').text;
    },
    dayTime: (v) => at(v, 'dayTime').text,
    day: (v) => at(v, 'day').text,
    time: (v) => at(v, 'time').text,
    when: (v) => at(v, 'when').text,
    title: (v) => at(v, 'when').title,
    once: (v) => (isRecent(v) ? agoWords(v) : at(v, 'when').text),
  };
}

/** The ticket page's time formatter (see the header). */
export function useTicketTime() {
  const zones = useContext(TicketTimeContext);
  return useMemo(() => makeTicketTime(zones), [zones]);
}

/**
 * <time> for one moment on the ticket page: the text in the viewer's zone and
 * the workspace reading as its tooltip. `titlePrefix` / `titleSuffix` add words
 * around the tooltip ("Edited by …", " — FreshService owns this date").
 */
export function TicketTime({ at, style = 'dayTime', className, titlePrefix = '', titleSuffix = '', children, ...rest }) {
  const tt = useTicketTime();
  if (!at) return null;
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return null;
  const info = tt.at(at, style);
  return (
    <time dateTime={d.toISOString()} title={`${titlePrefix}${info.title}${titleSuffix}`} className={className} {...rest}>
      {children ? children(info.text) : info.text}
    </time>
  );
}
