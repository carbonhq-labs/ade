import { useEffect, useSyncExternalStore } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { invoke, LOCAL } from "@/lib/transport";
import { IS_MAC } from "@/lib/platform";
import { readLocalStorage, writeLocalStorage } from "@/hooks/useLocalStorage";
import { channel } from "@/lib/channel";
import type { PendingAsk } from "@/lib/transcript";

export type ProjectSetup = { projects: true; localPath: string; name?: string; repo?: string };
export const openCloudSettings = channel<"accounts" | "workspaceReviews" | "workspaceProjects" | "cloudAccount" | ProjectSetup>();
export const openCloudTask = channel<string>();
export type Launch = { onboarding?: boolean; projects?: boolean; localPath?: string; machine?: string; kind?: "task" | "atom"; name?: string; repo?: string };
export const cloudDialog = channel<Launch>();
const endpoint = import.meta.env.VITE_CARBON_CLOUD_URL?.replace(/\/$/, "");
export const managedCloud = !!endpoint;
export type Person = { email?: string; id: string; name: string };
export type TaskLabels = { folders: string[]; tags: string[] };
export type Transcript = Resource & { name: string; updated: number };
export type CloudUpdate = {
  id: number; machine: string; kind: string; label: string; created: number; actor: string | null;
  alert: "completed" | "asking" | "failed" | null; unread: boolean;
};
export type CloudFeed = { unread: number; latest: CloudUpdate[]; cursor: number };
export type Resource = { labels?: TaskLabels; id: string; creator: string; audience: "private" | "specific" | "workspace"; users: string[] };
export type Project = Resource & { repo: string; name?: string; branch?: string; size?: string; instructions?: string; archived?: number; updated?: number; fileCount?: number; copyVersion?: string | null; setupVersion?: number | null };
export type Machine = Resource & {
  unread?: number;
  publishable?: boolean;
  accessRevision?: number;
  handoff?: { grant: string; email?: string };
  pull?: { number: number; status: string };
  lease?: {
    heartbeat: number; activity: number; awakeUntil: number | null; reason: string | null;
    working: boolean; waiting: boolean; job: boolean; deadline: number | null;
  };
  harness: string; modelProvider: Provider; needsKey: boolean; name: string; kind: "task" | "atom"; state: string; size: string; deadline: number | null; project: string | null;
};
export type Job = {
  id: string; command: string; started: number; deadline: number;
  state: "starting" | "running" | "cancelled" | "failed" | "succeeded" | "interrupted" | "timed_out";
  finished?: number | null; exitCode?: number | null; output?: string;
};
export type PendingPrompt = { id: string; text: string; state: "queued" | "uncertain" | "interrupted" };
export type Provider = "anthropic" | "openai" | "xai" | "mistral" | "vercel" | "github";
export type Catalog = {
  sandbox?: { enrollment: boolean; checkout: boolean };
  hosted?: { enrollment: boolean; checkout: boolean; setup: boolean };
  privateTasks?: boolean;
  workflows?: boolean;
  delivery?: boolean;
  apiAccess?: boolean;
  taskActivity?: boolean;
  artifacts?: boolean; artifactCapture?: boolean;
  inspection?: boolean; portPreviews?: boolean; handoff?: boolean; delegation?: boolean;
  preview?: boolean; compute?: boolean; publishing?: boolean; lifecycle?: boolean; jobs?: boolean;
  projectSetup?: boolean; setupBuilds?: boolean; checkoutReviews?: boolean; automationEvents?: boolean;
  agents: Record<string, Provider[]>;
  plans: { id: string; name: string; minutes: number; dollars: number }[];
  sizes: { id: string; ram: number; cpu: number; weight: number; plan?: string; available?: boolean }[];
  providers: string[]; local: boolean; demo: boolean;
};
export type Workspace = {
  feed?: CloudFeed;
  admin?: boolean; workflow?: { prefix: string; states: string[]; labels: string[] };
  id: string; name: string; owner: boolean; plan: string | null; billing: boolean; portalAvailable?: boolean;
  verifiedUntil?: number;
  handoffs?: { id: string; grant: string; email: string }[];
  transcripts?: Transcript[];
  sources: { id: string; name: string; tracker: "linear" | "github" }[];
  defaultSharing: "private" | "workspace"; mySharing: "private" | "workspace" | "inherit";
  invites: { email?: string; id: string; expires: number }[];
  expires: number | null; used: number; reserved: number; members: (Person & { role?: string; joined?: number; email: string; owner: boolean })[]; projects: Project[]; machines: Machine[];
};
export type Overview = Catalog & { versions: Partial<Record<Provider, string>>; mac?: Provider[]; connections: Provider[]; user: Person; workspaces: Workspace[] };
export function hasPrivateWorkflows(overview?: Overview) {
  return !!overview?.hosted && overview.privateTasks === true && overview.workflows === true;
}
export function hasHostedDelivery(overview?: Overview) {
  return overview?.delivery === true && hasPrivateWorkflows(overview);
}
export function isCloudConversation(m: Machine, overview?: Overview, workspace?: Workspace) {
  if (!overview?.privateTasks) return m.kind === "task";
  if (m.audience !== "private" || !m.project) return false;
  const own = m.creator === overview.user.id;
  const eligible = m.kind === "task" || (hasPrivateWorkflows(overview) && m.kind === "atom");
  if (!hasHostedDelivery(overview)) return own && eligible;
  const w = workspace ?? overview.workspaces.find(w => w.machines.some(item => item.id === m.id));
  if (own) return w?.owner === true && eligible;
  return w?.owner === false && (w.verifiedUntil ?? 0) * 1000 > Date.now() && m.kind === "task" && !!m.handoff?.grant &&
    w.projects.some(p => p.id === m.project && p.audience === "private");
}
export function hasTaskAccess(w: Workspace, overview?: Overview) {
  return !!w.plan || (hasHostedDelivery(overview) && !w.owner && w.machines.some(m => isCloudConversation(m, overview, w)));
}
export function canPublish(catalog: Catalog) {
  return catalog.publishing === true && !catalog.preview && !catalog.local && !catalog.demo && catalog.compute !== false;
}
export type Chat = {
  pending?: boolean; stale?: boolean;
  working: boolean; messages: { role: string; text: string }[]; tasks: { id: string; title: string }[];
  queued?: { id: string; text: string }[]; asks?: PendingAsk[];
};
let token = "";
export const signedIn = () => !!token;

const changed = channel<void>();
type SignupStep = "plans" | "setup" | null;
let account: { overview?: Overview; selected: string; hasSession: boolean; signup: SignupStep } = {
  selected: "", hasSession: false, signup: null,
};
let revision = 0;
let active = "";
let expiry: ReturnType<typeof setTimeout> | undefined;
const preference = (user: string) => "carbon.workspace." + endpoint + "." + user;
const signupKey = (user: string) => "carbon.signup." + endpoint + "." + user;

function publish(overview?: Overview, selected = "", signup = account.signup) {
  if (overview) {
    const key = signupKey(overview.user.id);
    if (!account.overview && !signup) signup = readLocalStorage<SignupStep>(key, null);
    if (!overview.sandbox && !overview.hosted && signup === "plans" && overview.workspaces.some(w => w.plan)) signup = "setup";
    if (signup && (!account.overview || signup !== account.signup)) writeLocalStorage(key, signup);
  }
  account = { overview, selected, hasSession: signedIn(), signup };
  changed.emit();
  clearTimeout(expiry);
  if (!overview) return;
  const deadline = (w: Workspace) => (w.verifiedUntil ?? w.expires ?? 0) * 1000;
  const virtual = (w: Workspace) => hasHostedDelivery(overview) && w.owner === false;
  const deadlines = overview.workspaces.flatMap(w => (w.plan || virtual(w)) && deadline(w) ? [deadline(w)] : []);
  if (!deadlines.length) return;
  const delay = Math.min(...deadlines) - Date.now();
  expiry = setTimeout(() => {
    const current = account.overview;
    if (!current) return;
    const workspaces = current.workspaces.filter(w => !virtual(w) || deadline(w) > Date.now())
      .map(w => w.plan && deadline(w) && deadline(w) <= Date.now()
        ? { ...w, plan: null, feed: undefined, members: [], projects: [], machines: [], transcripts: [], invites: [], sources: [] } : w);
    publish({ ...current, workspaces }, account.selected);
    if (!workspaces.some(w => w.plan) && !current.local) {
      active = "";
      void macConnection(null).catch(() => {});
    }
  }, Math.max(0, Math.min(delay, 2147483647)));
}

export function advanceSignup(step: "setup" | null) {
  if (!account.overview || !account.signup) return;
  writeLocalStorage(signupKey(account.overview.user.id), step);
  account = { ...account, signup: step };
  changed.emit();
}

export function selectWorkspace(id: string) {
  const overview = account.overview;
  if (overview && id) writeLocalStorage(preference(overview.user.id), id);
  account = { ...account, selected: id };
  changed.emit();
}

function currentWorkspace({ overview, selected }: typeof account, billing = false) {
  if ((overview?.sandbox || overview?.hosted) && !billing) return;
  return overview?.workspaces.find(item => item.id === selected)
    ?? overview?.workspaces.find(item => item.plan) ?? overview?.workspaces[0];
}

export function hasWorkspace(user: string, workspace: string) {
  const { overview } = account;
  return !overview?.sandbox && !overview?.hosted && overview?.user.id === user && overview.workspaces.some(w => w.id === workspace && !!w.plan);
}

export function activeCloudWorkspace(user: string) {
  return account.overview?.user.id === user ? currentWorkspace(account) : undefined;
}

export function requireCanvasAccess(user: string, workspace: string) {
  const active = currentWorkspace(account);
  if (account.overview?.user.id !== user || active?.id !== workspace || !active.plan) {
    throw new Error("Return to the original workspace to sync this canvas.");
  }
}

export function hasModelConnection(overview: Overview) {
  return Object.values(overview.agents).some(ids => ids.some(id => overview.connections.includes(id)));
}

export function useCloudAccount(scope: boolean | "tasks" = false) {
  const snapshot = useSyncExternalStore(changed.subscribe, () => account);
  const { overview } = snapshot;
  let w = currentWorkspace(snapshot, scope === true || (scope === "tasks" && !!overview?.privateTasks));
  if (scope === "tasks" && hasHostedDelivery(overview) && w && !hasTaskAccess(w, overview)) {
    w = overview?.workspaces.find(item => hasTaskAccess(item, overview)) ?? w;
  }
  const plan = overview?.plans.find(item => item.id === w?.plan);
  const ready = !!plan && !!overview && overview.compute !== false && hasModelConnection(overview);
  return { overview, w, hasSession: snapshot.hasSession, signup: overview ? snapshot.signup : null, plan, ready };
}

export function useCloudPlan() {
  const { overview } = useCloudAccount();
  return !overview?.sandbox && !overview?.hosted && !!overview?.workspaces.some(w => w.plan);
}

export function useCloudSync() {
  useEffect(() => {
    if (!managedCloud) return;
    function refresh() {
      if (signedIn()) void loadOverview().catch(() => {});
    }
    refresh();
    const timer = setInterval(refresh, 30000);
    window.addEventListener("focus", refresh);
    return () => { clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, []);
}

async function setSession(value: string, source: "login" | "restore" | "signup" = "login") {
  token = value;
  revision++;
  active = "";
  publish(undefined, "", value && source === "signup" ? "plans" : null);
  if (source !== "restore" && nativeMac && endpoint) {
    await invoke("mac_cloud_session", { endpoint, write: true, token: value || null }, LOCAL).catch(() => {
      if (!value) throw new Error("Couldn’t remove the saved login from Keychain.");
    });
  }
}

export async function restoreCloudSession() {
  if (!nativeMac || !endpoint || token) return;
  const previous = revision;
  const saved = await invoke<string | null>("mac_cloud_session", { endpoint, write: false, token: null }, LOCAL).catch(() => null);
  if (saved && previous === revision) await setSession(saved, "restore");
}

export async function loadOverview() {
  const session = token;
  const n = ++revision;
  const overview = await request<Overview>("overview", {});
  if (!session || session !== token) throw new Error("Sign in again.");
  if (!overview.user?.id) throw new Error("Couldn’t verify your account.");
  if (n !== revision) return overview;
  if (!overview.local && overview.compute !== false && nativeMac) {
    const owner = overview.workspaces.some(w => w.plan) ? overview.user.id : null;
    const version = JSON.stringify([owner, overview.versions]);
    overview.mac = active === version ? account.overview?.mac : await macConnection(owner, overview.versions);
    if (n !== revision) return overview;
    active = version;
  }
  const id = account.selected || readLocalStorage(preference(overview.user.id), "");
  publish(overview, overview.workspaces.some(w => w.id === id) ? id : "");
  return overview;
}

function hostedOrigin() {
  if (!endpoint || new URL(endpoint).origin !== endpoint) return false;
  return endpoint.startsWith("https://") || (import.meta.env.DEV && !("__TAURI_INTERNALS__" in window) &&
    /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(endpoint));
}

export function hostedHandoff(url: string) {
  return !!endpoint && hostedOrigin() && typeof url === "string" && url.startsWith(endpoint) &&
    /^\/handoff\/[\w-]{43}$/.test(url.slice(endpoint.length));
}

export function canProvision(overview: Overview, workspace: string) {
  const latest = account.overview;
  const w = currentWorkspace(account, true);
  return latest?.hosted?.setup && latest.user.id === overview.user.id && w?.id === workspace && w.owner && !!w.plan &&
    latest.versions.anthropic === overview.versions.anthropic && latest.versions.github === overview.versions.github &&
    !w.projects.some(p => !p.archived);
}

export async function request<T>(path: string, data?: object, bearer = token, previewCode?: string): Promise<T> {
  if (!endpoint || !/^(https:\/\/[^/]+|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/.test(endpoint)) {
    throw new Error("Use an HTTPS or local Carbon Cloud address.");
  }
  const response = await fetch(endpoint + "/" + path, {
    method: data ? "POST" : "GET",
    credentials: "omit", redirect: "error",
    headers: { ...(previewCode && { "X-Carbon-Preview": previewCode }), ...(data && { "Content-Type": "application/json" }), ...(bearer && { Authorization: "Bearer " + bearer }) },
    body: data ? JSON.stringify(data) : undefined,
  });
  if (response.status === 401 && bearer && bearer === token) {
    await Promise.all([setSession(""), macConnection(null)]);
  }
  const result = await response.json();
  if (!response.ok) {
    throw Object.assign(new Error(result.message || "Couldn’t reach Carbon Cloud."), { status: response.status });
  }
  if ((path === "plans" || path === "overview") && result.hosted && !hostedOrigin()) {
    throw new Error("Use an HTTPS address for hosted Carbon Cloud.");
  }
  if (path === "api/auth/sign-up/email" || path === "api/auth/sign-in/email") {
    await setSession(response.headers.get("set-auth-token") ?? "", path === "api/auth/sign-up/email" ? "signup" : "login");
    if (!token) throw new Error("No sign-in token returned.");
  }
  return result;
}

export async function signInAfterVerification(email: string, password: string) {
  await request("api/auth/sign-in/email", { email, password });
  publish(undefined, "", "plans");
}

export const nativeMac = IS_MAC && typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
export async function macConnection(owner: string | null, versions: Overview["versions"] = {}, provider?: Provider, key?: string) {
  if (nativeMac) return invoke<Provider[]>("mac_provider_connection", { owner, versions, provider: provider ?? null, key: key ?? null }, LOCAL);
}

export const githubApp = nativeMac && import.meta.env.VITE_CARBON_GITHUB_APP_CLIENT_ID;
export type DeviceLogin = { device_code: string; user_code: string; interval: number; expires_in: number };

export async function githubDevice() {
  const grant = await invoke<DeviceLogin>("github_device_login", { clientId: githubApp, device: null }, LOCAL);
  if (!grant.device_code || !grant.user_code) throw new Error("Enable device sign-in for the Carbon GitHub App.");
  return grant;
}

export function checkDevice(device: string) {
  return invoke<{ access_token?: string; error?: string }>("github_device_login", { clientId: githubApp, device }, LOCAL);
}

export async function signOut() {
  const previous = token;
  if (!previous) return;
  await Promise.all([
    setSession(""),
    macConnection(null),
    request("api/auth/sign-out", {}, previous).catch(() => {
      throw new Error("You’re logged out on this device. Carbon couldn’t confirm that the Cloud session ended.");
    }),
  ]);
}

export function external(url: string) {
  if ("__TAURI_INTERNALS__" in window) return openUrl(url);
  window.open(url, "_blank", "noopener,noreferrer");
}

export async function socialLogin(provider: string) {
  const verifier = crypto.randomUUID() + crypto.randomUUID();
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, "0")).join("");
  await external(endpoint + "/login/" + provider + "/" + challenge);
  return async (code: string) => {
    const result = await request<{ token: string; newAccount?: boolean }>("login/exchange/" + encodeURIComponent(code.trim()), {}, verifier);
    await setSession(result.token, result.newAccount ? "signup" : "login");
  };
}
