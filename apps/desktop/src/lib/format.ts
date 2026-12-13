import { pathBasename } from "@/lib/paths";
/// Compact relative time for session rows — "now", "4m", "3h", "2d", then a date.
export function relativeTime(iso: string): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "";

  const secs = Math.round((Date.now() - then) / 1000);
  if (secs < 60) return "now";
  if (secs < 3600) return `${Math.floor(secs / 60)}m`;
  if (secs < 86400) return `${Math.floor(secs / 3600)}h`;
  if (secs < 604800) return `${Math.floor(secs / 86400)}d`;

  return new Date(then).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/// Whether a timestamp falls on the local calendar day. Calendar days, not a
/// 24-hour window: something touched at 11pm last night is yesterday's work by
/// 1am, which is the reading the sidebar wants.
export function isToday(iso: string): boolean {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return false;
  return daysApart(new Date(), new Date(at)) === 0;
}

/// A future clock time, qualified by day only when it needs to be.
///
/// A five-hour limit usually resets later today, where a bare time reads
/// fastest. But hit one late in the evening and it rolls over past midnight —
/// and "resets at 1:00" then means tomorrow, which is the one reading a bare
/// time gets wrong. Longer windows land days out and get a date outright.
export function resetTime(iso: string): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return "";

  const time = new Date(at).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });

  // Compared as calendar days rather than as a 24-hour distance: 11pm to 1am
  // is two hours away and still needs "tomorrow" on it.
  const days = daysApart(new Date(), new Date(at));
  if (days <= 0) return time;
  if (days === 1) return `${time} tomorrow`;

  const date = new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return `${time} on ${date}`;
}

/// When a message was sent: the clock time today, with the date in front on
/// any other day, since "7:51 PM" under last week's prompt reads as tonight.
export function messageTime(iso: string): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return "";

  const date = new Date(at);
  const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (daysApart(date, new Date()) === 0) return time;

  const sameYear = date.getFullYear() === new Date().getFullYear();
  const day = date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: sameYear ? undefined : "numeric",
  });
  return `${day}, ${time}`;
}

/// The time line an Atom chat draws between messages — "Today 12:51 PM",
/// "Yesterday 3:20 PM", "Tue, Nov 3 12:51 PM", with the year outside this one.
/// `now` decides Today and Yesterday, so a caller re-renders past midnight.
/// `locale` is the system's unless given; tests pin it.
export function stampTime(iso: string, now: Date = new Date(), locale?: string): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return "";

  const date = new Date(at);
  const time = date.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
  const days = daysApart(date, now);
  if (days === 0) return `Today ${time}`;
  if (days === 1) return `Yesterday ${time}`;

  const day = date.toLocaleDateString(locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: date.getFullYear() === now.getFullYear() ? undefined : "numeric",
  });
  return `${day} ${time}`;
}

/// Calendar days for a list you read down rather than watch — "Today",
/// "Yesterday", then "Aug 23".
///
/// Deliberately not [relativeTime]. That one counts elapsed time, which is the
/// right reading for a session that moved four minutes ago and the wrong one
/// for an issue: "20m" and "1d" invite arithmetic, and nobody looking at a
/// backlog wants to work out which afternoon "2d" was. A calendar day is the
/// unit the tracker itself uses and the unit the reader thinks in.
export function calendarDay(iso: string): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return "";

  const days = daysApart(new Date(at), new Date());
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";

  const date = new Date(at);
  // The year only once it stops being obvious. Within this year it is noise on
  // every row; across one it is the only thing that tells them apart.
  const sameYear = date.getFullYear() === new Date().getFullYear();

  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

function daysApart(from: Date, to: Date): number {
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return Math.round((midnight(to) - midnight(from)) / 86_400_000);
}

/// A token count at a glance — "847", "30.6k", "1.2M". The exact figure is
/// never the point here; the order of magnitude is.
export function compactTokens(n: number): string {
  if (n < 1_000) return `${n}`;
  if (n < 1_000_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

/// How long something has run, in words — "23s", "1m 23s", "1h 2m". Seconds drop
/// off past an hour, where they only make the row flicker.
export function elapsedWords(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h) return `${h}h ${m}m`;
  return m ? `${m}m ${s % 60}s` : `${s}s`;
}

/// A file size at a glance — "812 B", "1.4 KB", "2.3 MB". Decimal units, which
/// is what the OS file picker beside it reports.
export function formatBytes(n: number): string {
  if (n < 1_000) return `${n} B`;
  if (n < 1_000_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")} KB`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")} MB`;
}

/// Cuts `s` to `max` chars with an ellipsis, or returns it whole.
export function truncate(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/// Trailing path segment, for showing a project as its folder name.
export function basename(path: string): string {
  return pathBasename(path);
}
