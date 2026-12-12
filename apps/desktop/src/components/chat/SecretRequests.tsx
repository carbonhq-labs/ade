import { useEffect, useReducer } from "react";
import SecretRequest, { type SecretRequestView } from "@/components/chat/SecretRequest";
import { denySecret, submitSecret, useSecretRequests, type SecretHandoff } from "@/lib/secrets";

/// A hand-off as the card draws it.
export function secretView(request: SecretHandoff): SecretRequestView {
  const { target } = request;
  return {
    id: request.id,
    agent: request.agent,
    purpose: request.purpose,
    fields: request.fields.map((field) => ({ id: field.name, label: field.label })),
    target: target.kind === "browser" ? {
      ...target,
      fields: target.fields.map((field) => ({ id: field.name, selector: field.selector })),
      submit: { selector: target.submit, label: request.submitLabel ?? undefined },
    } : target.kind === "figma_credential" ? target : { ...target, cwd: request.cwd },
    expiresAt: request.expiresAt,
    status: request.clientError && request.state === "pending" ? "unconfirmed" : request.state,
    message: request.clientError ?? request.message ?? undefined,
    keepFile: request.keepFile,
    keepBlocked: request.keepBlocked ?? undefined,
  };
}

const LINGER_MS = 15_000;
const firstSeenSettled = new Map<string, number>();

/// When a settled row goes away, or `undefined` while it still needs the reader.
/// First sight covers a server too old to send `settledAt`; the earlier of the
/// two keeps a request settled long ago from reappearing on a session reopen.
function hideAt(request: SecretHandoff) {
  if (request.state === "pending" || request.state === "running") return undefined;
  let seen = firstSeenSettled.get(request.id);
  if (seen === undefined) firstSeenSettled.set(request.id, (seen = Date.now()));
  return Math.min(seen, request.settledAt ?? seen) + LINGER_MS;
}

/// Settled outcomes show for 15s, then leave the chat.
function useLingering(requests: SecretHandoff[]) {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  const now = Date.now();
  const ends = requests.map(hideAt);
  const next = Math.min(...ends.filter((end): end is number => end !== undefined && end > now));
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const id = setTimeout(tick, next - Date.now());
    return () => clearTimeout(id);
  }, [next]);
  return requests.filter((_, i) => ends[i] === undefined || ends[i] > now);
}

/// Hidden panes unmount the forms so a half-entered secret cannot survive navigation.
export default function SecretRequests({ sessionId, active }: { sessionId?: string; active: boolean }) {
  const requests = useLingering(useSecretRequests(sessionId));
  if (!active) return null;
  return requests.map((request) => (
    <SecretRequest
      key={request.id}
      request={secretView(request)}
      autoFocus={active && request.id === requests.find((r) => r.state === "pending")?.id}
      onSubmit={(values, { keepFile }) => submitSecret(request, values, keepFile)}
      onDeny={() => { void denySecret(request); }}
    />
  ));
}
