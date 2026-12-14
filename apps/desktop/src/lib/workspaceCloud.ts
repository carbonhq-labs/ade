import { openUrl } from "@tauri-apps/plugin-opener";
import { invoke, LOCAL } from "@/lib/transport";
import { IS_MAC } from "@/lib/platform";
import { channel } from "@/lib/channel";

export type Launch = { connections?: boolean; kind?: "task" | "atom"; name?: string; repo?: string };
export const cloudDialog = channel<Launch>();
const endpoint = import.meta.env.VITE_CARBON_CLOUD_URL?.replace(/\/$/, "");
export const managedCloud = !!endpoint;
export type Person = { id: string; name: string };
export type Resource = { id: string; creator: string; audience: "private" | "specific" | "workspace"; users: string[] };
export type Project = Resource & { repo: string };
export type Machine = Resource & {
  harness: string; modelProvider: Provider; needsKey: boolean; name: string; kind: "task" | "atom"; state: string; size: string; deadline: number | null; project: string | null;
};
export type Provider = "anthropic" | "openai" | "xai" | "mistral" | "vercel" | "github";
export type Catalog = {
  agents: Record<string, Provider[]>;
  plans: { id: string; name: string; minutes: number; dollars: number }[];
  sizes: { id: string; ram: number; cpu: number; weight: number }[];
  providers: string[]; local: boolean; demo: boolean;
};
export type Workspace = {
  id: string; name: string; owner: boolean; plan: string | null; billing: boolean;
  expires: number | null; used: number; reserved: number; members: (Person & { email: string })[]; projects: Project[]; machines: Machine[];
};
export type Overview = Catalog & { versions: Partial<Record<Provider, string>>; mac?: Provider[]; connections: Provider[]; user: Person; workspaces: Workspace[] };
export type Chat = { working: boolean; messages: { role: string; text: string }[]; tasks: { id: string; title: string }[] };
let token = "";
export const signedIn = () => !!token;

export async function request<T>(path: string, data?: object, bearer = token): Promise<T> {
  if (!endpoint || !/^(https:\/\/[^/]+|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/.test(endpoint)) {
    throw new Error("Use an HTTPS or local Carbon Cloud address.");
  }
  const response = await fetch(endpoint + "/" + path, {
    method: data ? "POST" : "GET",
    credentials: "omit", redirect: "error",
    headers: { ...(data && { "Content-Type": "application/json" }), ...(bearer && { Authorization: "Bearer " + bearer }) },
    body: data ? JSON.stringify(data) : undefined,
  });
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 401 && bearer && bearer === token) { token = ""; await macConnection(null); }
    throw new Error(result.message || "Couldn’t reach Carbon Cloud.");
  }
  if (path === "api/auth/sign-up/email" || path === "api/auth/sign-in/email") {
    token = response.headers.get("set-auth-token") ?? "";
    if (!token) throw new Error("No sign-in token returned.");
  }
  return result;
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
  try { await request("api/auth/sign-out", {}); }
  finally { token = ""; await macConnection(null); }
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
    const result = await request<{ token: string }>("login/exchange/" + encodeURIComponent(code.trim()), {}, verifier);
    token = result.token;
  };
}
