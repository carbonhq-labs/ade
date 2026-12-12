import { LOCAL_MACHINE_LOWER } from "@/lib/platform";
import type { ServerInfo, Stage } from "@/types/events";

/// A machine's wake command: one line this Mac runs through the login shell
/// when a session starts there and the machine does not answer (#416).

/// Under every wake field, in Settings and in Add server.
export const WAKE_HINT =
  `Runs on ${LOCAL_MACHINE_LOWER} when the machine doesn't answer, using the provider CLI's own login. Never put a secret in it.`;

export const WAKE_PLACEHOLDER = "boat resume bx_4zkx5a6c";

/// Key-shaped values and secret-carrying flags. Written to over-match, since
/// the command is saved in plain text and a false alarm costs one edit.
const SECRET_SHAPES: RegExp[] = [
  /(?:token|password|passwd|secret|api[_-]?key|access[_-]?key|auth[_-]?token|private[_-]?key)\s*[=:]\s*\S/i,
  /--(?:token|password|passwd|secret|api-?key|access-?key|auth-?token|private-?key)(?:=|\s+)\S/i,
  /\bbearer\s+\S{8,}/i,
  /\b(?:sk|rk)[-_][A-Za-z0-9_-]{16,}/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_\w{20,}/,
  /\bxox[abprs]-[\w-]{10,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  // A URL's user:password@.
  /:\/\/[^\s/:@]+:[^\s/@]+@/,
];

/// Whether `command` looks like it carries a secret.
export function looksSecret(command: string): boolean {
  return SECRET_SHAPES.some((shape) => shape.test(command));
}

const ONE_LINE = "Use one command line. Join steps with &&.";

/// Why pasted text cannot go into a wake field, or `null`. A single-line input
/// drops a paste's line breaks, so two lines would be saved run together.
export function pasteProblem(pasted: string): string | null {
  return /[\r\n]/.test(pasted.trim()) ? ONE_LINE : null;
}

/// What a wake field's text saves as: a trimmed line, `null` to clear, or why
/// it cannot be saved.
export function wakeToSave(text: string): { wake: string | null } | { problem: string } {
  const wake = text.trim();
  if (!wake) return { wake: null };
  if (/[\r\n]/.test(wake)) return { problem: ONE_LINE };
  if (looksSecret(wake)) {
    return { problem: "This looks like it holds a secret. Log in with the provider's CLI instead and leave the secret out." };
  }
  return { wake };
}

export const STAGE_LABELS: Record<Stage, string> = {
  connecting: "Connecting…",
  finding: "Finding the server…",
  starting: "Starting the server…",
};

/// Whether an error is a wake that failed or timed out, in the sentences
/// `wake.rs` and `servers.rs` word one in.
export function isWakeFailure(message: string): boolean {
  return /wake command|woke, but Carbon could not connect/.test(message);
}

/// `server`'s failed or timed-out wake while it is still down, which the
/// server keeps in `error` until the next wake, a connect or a new command.
export function wakeFailureOf(server: ServerInfo | undefined): string | null {
  if (!server || server.status !== "disconnected" || !server.error) return null;
  return isWakeFailure(server.error) ? server.error : null;
}

/// `server`'s last connect where it answered and said no — a wrong token, or
/// an SSH login only the reader can fix, such as an unknown host key. Waking
/// cannot help, so a send there returns this rather than waking (#422).
export function refusalOf(server: ServerInfo | undefined): string | null {
  if (!server?.on || server.status !== "disconnected" || !server.error) return null;
  if (isWakeFailure(server.error)) return null;
  // A new tunnel address is the server moving, not saying no.
  const parked = !!server.fix && server.fix.kind !== "new_address";
  return parked || server.error.includes("the server refused: ") ? server.error : null;
}

/// Whether files pinned for `server` go over now. A machine that wakes on
/// start waits until it answers, so a sleeping one shows no upload error; the
/// send wakes it and uploads what is still waiting.
export function uploadsNow(server: ServerInfo | undefined): boolean {
  return !server?.wake || server.status === "connected";
}

/// What a server's Settings row says under its name: where a connect or a
/// wake is, why it failed, or simply how it is reached.
export function serverDetail(server: ServerInfo): string {
  const address = server.beta ? `${server.ssh ?? server.url} · Beta` : (server.ssh ?? server.url);
  if (!server.on) return `Off · ${address}`;
  // The command itself is on the row's own wake line, just below.
  if (server.status === "waking") return "Waking…";
  if (server.status === "connecting" && server.stage) return STAGE_LABELS[server.stage];
  if (server.status === "disconnected" && server.error) return server.error;
  return address;
}

/// Whether a new session can be started on `server` now: it answers, or a
/// send will wake it first — never one that refused us.
export function canStartOn(server: ServerInfo | undefined): boolean {
  if (!server?.on) return false;
  return server.status === "connected" || (!!server.wake && !refusalOf(server));
}

/// A remote project's server while it cannot answer: the short note drawn
/// beside its name, and why — a failed wake or a refusal — where it said.
export type Offline = { note: string; reason: string | null };

/// `server`'s offline mark, or `null` while it answers.
export function offlineOf(server: ServerInfo | undefined): Offline | null {
  const note = pickerNote(server);
  return note ? { note, reason: offlineReason(server) } : null;
}

/// Why `server` cannot be started on, worth more than its note: a failed wake
/// or a refusal, in the words the app was given.
export function offlineReason(server: ServerInfo | undefined): string | null {
  return wakeFailureOf(server) ?? refusalOf(server);
}

/// The note beside a machine's name in the project picker, or `null` for one
/// that answers.
export function pickerNote(server: ServerInfo | undefined): string | null {
  if (!server) return "disconnected";
  if (!server.on) return "off";
  if (server.status === "connected") return null;
  if (server.status === "waking") return "waking…";
  if (refusalOf(server)) return "refused";
  if (server.wake) return wakeFailureOf(server) ? "wake failed" : "wakes on start";
  return "disconnected";
}

export type OfflineNotice = {
  title: string;
  reason: string | null;
  /// A wake or reconnect underway, which nothing should interrupt.
  busy: boolean;
  /// The button's label, or `null` while busy.
  action: "Turn on" | "Try again" | "Reconnect" | null;
  /// A failed wake's message, drawn whole under the line.
  failure: string | null;
  /// How to really retry a failed wake: the button only reconnects.
  retry: string | null;
};

/// Where a Reconnect pressed after a failed wake has got. The server keeps
/// that failure on the row while it reconnects, so the row cannot say.
export type Check = "checking" | "checked" | null;

/// How long Reconnect is shown as checking before the row is believed again.
export const CHECK_MS = 15_000;

/// The line over the composer while the open session's server cannot answer.
export function offlineNotice(server: ServerInfo, check: Check = null): OfflineNotice {
  if (server.on && server.status === "waking") {
    return { title: `Waking ${server.name}…`, reason: server.wake, busy: true, action: null, failure: null, retry: null };
  }
  const failure = wakeFailureOf(server);
  if (server.on && failure && check === "checking") {
    return { title: `Checking ${server.name}…`, reason: null, busy: true, action: null, failure: null, retry: null };
  }
  if (server.on && failure) {
    return {
      title: `${server.name} is offline`,
      reason: check === "checked" ? "still not answering" : "wake failed",
      busy: false,
      action: "Reconnect",
      failure,
      retry: `Reconnect only checks whether ${server.name} answers. Start a new session on it to run its wake command again.`,
    };
  }
  const connecting = server.on && server.status === "connecting";
  const reason = !server.on ? "turned off" : connecting ? "Reconnecting…" : server.error;
  const action = connecting ? null : server.on ? "Try again" : "Turn on";
  return { title: `${server.name} is offline`, reason, busy: connecting, action, failure: null, retry: null };
}
