// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { loadOverview, request, signOut, signedIn, useCloudPlan } from "@/lib/workspaceCloud";
import SettingsNavigation from "@/components/settings/SettingsNavigation";
import { AccountSettings } from "@/components/settings/CloudPreferences";
import WorkspaceSettings from "@/components/settings/WorkspaceSettings";
import ProfileMenu from "@/components/profile/ProfileMenu";
import * as transport from "@/lib/transport";
import FirstLaunch from "./FirstLaunch";

vi.hoisted(() => vi.stubEnv("VITE_CARBON_CLOUD_URL", "http://127.0.0.1:4719"));
vi.mock("@/lib/servers", () => ({ useServers: () => [], serverName: () => "This computer" }));

let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;
let userId: string;
let membership: "owner" | "member" | undefined;
const calls: string[] = [];
const catalog = {
  providers: ["google", "github"], agents: {}, local: true, sizes: [],
  plans: [{ id: "plus", name: "Carbon Plus", dollars: 20, minutes: 30000 }],
};
function Desktop() {
  const paid = useCloudPlan();
  return <TooltipProvider>
    <p>Desktop</p>
    <ProfileMenu profile={{ name: "Sam", avatar: null }} onProfile={vi.fn()} onSettings={vi.fn()} />
    <SettingsNavigation tab="appearance" onTabChange={vi.fn()} onResult={vi.fn()} panelId="test" focusOnMount={false} hasTracker={false} />
    {paid ? <WorkspaceSettings section="General" /> : <AccountSettings />}
  </TooltipProvider>;
}
const render = (key = 1) => act(async () => root.render(<FirstLaunch key={key}><Desktop /></FirstLaunch>));
const input = (name: string) => host.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
async function click(label: string) {
  const button = [...host.querySelectorAll("button")].find(b => b.textContent.trim() === label);
  expect(button, label).toBeDefined();
  await act(async () => button!.click());
}
async function signIn() {
  input("email").value = "dev@example.test";
  input("password").value = "test-only";
  await click("Sign in");
}
async function signUp() {
  await click("Create an account");
  input("name").value = "Sam";
  input("email").value = "new@example.test";
  input("password").value = "test-only";
  await click("Create account");
  expect(host.textContent).toContain("Choose a plan");
  expect(host.textContent).toContain("Get Carbon Plus");
  expect(host.textContent).not.toContain("Join a workspace");
}
async function login() {
  await click("Get started");
  await signIn();
  expect(host.textContent).toContain("Set up your profile");
  expect(host.querySelector<HTMLInputElement>('input[autocomplete=name]')?.value).toBe("Sam");
  expect(host.textContent).not.toContain("Your connections");
  await click("Continue");
  expect(JSON.parse(localStorage.getItem("carbon.user-profile")!).name).toBe("Sam");
  await click("Skip tour");
}
async function localSetup() {
  expect(host.textContent).toContain("Set up your agents");
  await click("Continue");
  expect(host.textContent).toContain("Choose an agent");
  await click("Continue");
  expect(host.textContent).toContain("Attach a project");
  await click("Skip for now");
  expect(host.textContent).toContain("Set up a server");
  await click("Finish setup");
}
beforeEach(async () => {
  userId = "me";
  membership = undefined;
  calls.length = 0;
  localStorage.clear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", async (url: string) => {
    const path = new URL(url).pathname;
    calls.push(path);
    if (path === "/api/auth/sign-in/email" || path === "/api/auth/sign-up/email") return Response.json({}, { headers: { "set-auth-token": "fixture" } });
    if (path === "/accountDetails") return Response.json({ providers: [], sessions: [] });
    if (path === "/join") { membership = "member"; return Response.json({ id: "one" }); }
    if (path === "/overview") return Response.json({
      ...catalog, user: { id: userId, name: "Sam" }, versions: {}, connections: [],
      workspaces: membership ? [{ id: "one", name: "Studio", owner: membership === "owner", plan: "plus",
        expires: Math.floor(Date.now() / 1000) + 3600, members: [], projects: [], machines: [], invites: [],
        defaultSharing: "private", mySharing: "inherit", reserved: 0 }] : [],
    });
    return Response.json(catalog);
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await render();
  if (host.textContent.includes("Skip intro")) await click("Skip intro");
});
afterEach(async () => {
  await act(() => root.unmount());
  if (signedIn()) await signOut();
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("remembers local Free access until sign-in from My account", async () => {
  await click("Get started");
  await click("Continue with Free");
  expect(host.textContent).toContain("Set up your profile");
  await click("Back");
  expect(input("email")).toBeTruthy();
  await click("Continue with Free");
  await click("Skip for now");
  await click("Skip tour");
  expect(host.textContent).toContain("Set up your agents");
  expect(host.textContent).not.toMatch(/Cloud|Choose a plan|Join a workspace/);
  await click("Skip local setup");
  expect(host.textContent).toContain("Desktop");
  await render(2);
  expect(host.textContent).toContain("Desktop");
  expect(host.textContent).toContain("My account");
  expect(host.textContent).not.toMatch(/Cloud|Plans and workspaces|Continue with Free/);
  expect(signedIn()).toBe(false);
  expect(calls).not.toContain("/overview");
  membership = "owner";
  await signIn();
  expect(host.textContent).toContain("Cloud machines");
  await act(async () => { await signOut(); });
  expect(host.textContent).not.toContain("Desktop");
  await render(3);
  expect(host.textContent).not.toContain("Desktop");
  expect(host.textContent).toContain("Continue with Free");
});

it("lets returning users work locally when sign-in is offline", async () => {
  localStorage.setItem("carbon.cloud-onboarding.complete", "2");
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
  await render(2);
  expect(host.textContent).toContain("Try again");
  await click("Continue with Free");
  expect(host.textContent).toContain("Desktop");
  expect(signedIn()).toBe(false);
});

it("offers plans after signup and keeps Free signed in without checkout", async () => {
  await click("Get started");
  await signUp();
  await click("Get Carbon Plus");
  expect(input("value")).toBeTruthy();
  await click("Back");
  await click("Continue with Free");
  expect(signedIn()).toBe(true);
  expect(host.textContent).toContain("Set up your profile");
  await click("Skip for now");
  await click("Skip tour");
  await click("Skip local setup");
  expect(host.textContent).toContain("Plans and workspaces");
  expect(host.textContent).not.toMatch(/Choose a plan|Cloud machines/);
  expect(calls).not.toContain("/workspace");
  expect(calls).not.toContain("/checkout");
  await click("Log out");
  await signIn();
  expect(host.textContent).toContain("Desktop");
  expect(host.textContent).not.toContain("Choose a plan");
});

it("offers Free when creating an account from Settings after local setup", async () => {
  localStorage.setItem("carbon.cloud-onboarding.complete", "2");
  await render(2);
  await click("Continue with Free");
  await signUp();
  await click("Continue with Free");
  expect(signedIn()).toBe(true);
  expect(host.textContent).toContain("Set up your profile");
  await click("Skip for now");
  await click("Skip tour");
  expect(host.textContent).toContain("Set up your agents");
  await click("Skip local setup");
  expect(host.textContent).toContain("Plans and workspaces");
  expect(host.textContent).not.toContain("Choose a plan");
  expect(calls).not.toContain("/checkout");
});

it("resumes unfinished setup only for the new account and clears it on completion", async () => {
  localStorage.setItem("carbon.cloud-onboarding.complete", "2");
  await render(2);
  await signUp();
  await click("Continue with Free");
  await click("Back");
  await click("Log out");
  userId = "returning";
  await signIn();
  expect(host.textContent).toContain("Desktop");
  await click("Log out");
  userId = "me";
  await signIn();
  expect(host.textContent).toContain("Set up your profile");
  await click("Skip for now");
  await click("Skip tour");
  await click("Skip local setup");
  await click("Log out");
  await signIn();
  expect(host.textContent).toContain("Desktop");
});

it.each([0, 1, 2])("continues paid signup after checkout with prior onboarding version %i", async version => {
  const fetch = globalThis.fetch;
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    if (path === "/workspace") return Response.json({ id: "one" });
    if (path === "/checkout") {
      expect(JSON.parse(String(init.body))).toEqual({ workspace: "one", plan: "plus" });
      return Response.json({ url: "https://example.test/checkout" });
    }
    return fetch(url, init);
  });
  if (version) {
    localStorage.setItem("carbon.cloud-onboarding.complete", String(version));
    await render(2);
  } else await click("Get started");
  await signUp();
  await click("Get Carbon Plus");
  input("value").value = "Studio";
  await click("Continue to checkout");
  expect(open).toHaveBeenCalledWith("https://example.test/checkout", "_blank", "noopener,noreferrer");
  expect(host.textContent).toContain("Finish checkout");
  membership = "owner";
  await click("Check payment");
  expect(host.textContent).toContain("Set up your profile");
  await click("Skip for now");
  expect(host.textContent).toContain("Tasks · 1 of 6");
  await click("Skip tour");
  expect(host.textContent).toContain("Your connections");
  await click("Continue");
  expect(host.textContent).toContain("Invite your team");
  await click("Continue");
  expect(host.textContent).toContain("Add a project");
  await click("Set up this computer");
  await localSetup();
  await render(3);
  expect(host.textContent).toContain("Desktop");
  expect(host.textContent).not.toContain("Set up your profile");
});

it("takes signed-in Free users directly to local setup", async () => {
  expect(host.textContent).toContain("Welcome to Carbon");
  expect(input("email")).toBeNull();
  expect(calls).toEqual([]);
  await click("Get started");
  expect(host.textContent).toContain("Continue with Google");
  await click("Create an account");
  expect(input("name")).toBeTruthy();
  expect(host.textContent).toContain("Continue with Free");
  await click("Use an existing account");
  await signIn();
  expect(host.textContent).toContain("Set up your profile");
  await click("Skip for now");
  expect(host.textContent).toContain("Tasks · 1 of 6");
  await click("Next");
  await click("Back");
  const sculpture = host.querySelector("canvas");
  expect(sculpture).toBeTruthy();
  for (const stop of ["Tasks", "Spaces", "Design", "Issues", "Automations"]) {
    expect(host.textContent).toContain(stop + " · ");
    await click("Next");
    expect(host.querySelector("canvas")).toBe(sculpture);
  }
  expect(host.textContent).toContain("Atoms · 6 of 6");
  await click("Back");
  expect(host.textContent).toContain("Automations · 5 of 6");
  expect(host.querySelector("canvas")).toBe(sculpture);
  await click("Next");
  expect(host.textContent).not.toContain("Cloud");
  await click("Set up agents");
  await localSetup();
  expect(localStorage.getItem("carbon.user-profile")).toBeNull();
  expect(localStorage.getItem("ade.composerPrefs")).toBeNull();
  await render(2);
  expect(host.textContent).toContain("Desktop");
  expect(host.textContent).not.toContain("Your connections");
  expect(host.textContent).not.toContain("Cloud machines");
  expect(calls).toContain("/overview");
});

it("only offers Free users upgrades and invitations in account settings", async () => {
  await login();
  expect(host.textContent).toContain("Set up your agents");
  expect(host.textContent).not.toMatch(/Cloud|Choose a plan|Join a workspace/);
  await click("Skip local setup");
  expect(host.textContent).not.toMatch(/Cloud|Choose a plan|Join a workspace/);
  await click("Plans and workspaces");
  expect(host.textContent).toContain("Get Carbon Plus");
  await click("Join a workspace");
  input("value").value = "demo-code";
  await click("Join workspace");
  expect(host.textContent).toContain("Leave workspace");
  expect(calls).not.toContain("/checkout");
});

it("skips invitations for paid members and drops access on removal", async () => {
  membership = "member";
  await login();
  expect(host.textContent).toContain("Your connections");
  await click("Continue");
  expect(host.textContent).toContain("Add a project");
  const project = input("repo");
  const submit = project.form!.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const edit = (value: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(project, value);
    project.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(submit.disabled).toBe(true);
  await edit("studio/");
  expect(submit.disabled).toBe(true);
  await edit("studio/example");
  expect(submit.disabled).toBe(false);
  await click("Add project");
  expect(calls).toContain("/project");
  expect(project.value).toBe("");
  expect(submit.disabled).toBe(true);
  await click("Set up this computer");
  await localSetup();
  expect(host.textContent).toContain("Leave workspace");
  expect(host.textContent).toContain("Cloud machines");
  membership = undefined;
  await act(async () => { await loadOverview(); });
  expect(host.textContent).not.toContain("Leave workspace");
  expect(host.textContent).not.toContain("Cloud machines");
  expect(calls).not.toContain("/create");
  expect(calls).not.toContain("/checkout");
});

it("shows owner invitations and project setup without creating a task or Atom", async () => {
  membership = "owner";
  await login();
  await click("Continue");
  expect(host.textContent).toContain("Invite your team");
  await click("Continue");
  expect(host.textContent).toContain("Add a project");
  await click("Set up this computer");
  await localSetup();
  expect(host.textContent).toContain("Delete workspace");
  expect(calls).not.toContain("/create");
  await click("Delete workspace");
  expect(host.querySelector<HTMLButtonElement>('button[type="submit"],button[disabled]')?.disabled).toBe(true);
});

it("offers only the missing steps once and preserves existing settings on skip", async () => {
  localStorage.setItem("carbon.cloud-onboarding.complete", "true");
  localStorage.setItem("carbon.user-profile", JSON.stringify({ name: "Jo", avatar: null }));
  await render(2);
  expect(host.textContent).not.toContain("Skip onboarding");
  await signIn();
  expect(host.querySelector<HTMLInputElement>('input[autocomplete=name]')?.value).toBe("Jo");
  expect(input("email")).toBeNull();
  await click("Skip onboarding");
  await render(3);
  expect(host.textContent).toContain("Desktop");
  expect(calls).not.toContain("/checkout");
  expect(JSON.parse(localStorage.getItem("carbon.user-profile")!).name).toBe("Jo");
});

it("takes returning users from the tour to local setup without a second checkout", async () => {
  localStorage.setItem("carbon.cloud-onboarding.complete", "true");
  await render(2);
  await signIn();
  await click("Skip for now");
  await click("Skip tour");
  await localSetup();
  expect(calls).not.toContain("/checkout");
});

it("logs out from the profile menu and immediately drops workspace access", async () => {
  membership = "owner";
  await login();
  await click("Skip Cloud setup");
  await localSetup();
  const menu = host.querySelector<HTMLButtonElement>('button[aria-label="Profile menu"]')!;
  await act(async () => { menu.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })); });
  expect(document.body.textContent).toContain("Carbon Cloud");
  const logout = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent.trim() === "Log out");
  expect(logout).toBeDefined();
  await act(async () => logout!.click());
  expect(calls).toContain("/api/auth/sign-out");
  expect(signedIn()).toBe(false);
  expect(host.textContent).not.toContain("Cloud machines");
  expect(host.textContent).not.toContain("Desktop");
  expect(input("email")).toBeTruthy();
  await signIn();
  expect(host.textContent).toContain("Desktop");
});

it("saves the local profile, agent and project and adds SSH only on submit", async () => {
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  vi.spyOn(transport, "listen").mockResolvedValue(() => {});
  vi.spyOn(window, "matchMedia").mockImplementation(() => ({ matches: true, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList);
  let version = 1;
  const invoke = vi.spyOn(transport, "invoke").mockImplementation(async (command, args) => {
    switch (command) {
      case "cloud_onboarding_complete":
        if (args?.finish) version = 2;
        return version;
      case "board_owner_profile": return { name: "Alex", avatar: null };
      case "board_owner_profile_set": return args;
      case "agent_availability": return [{ harness: "codex", available: true }];
      case "agent_accounts": return [{ harness: "codex", label: "Codex", installed: true, accounts: [] }];
      case "add_project": return [{ name: "Atlas", path: args?.path, lastSelected: "1" }];
      case "add_ssh_server": return { id: "server" };
      default: return [];
    }
  });
  const edit = (selector: string, value: string) => act(() => {
    const field = document.querySelector(selector);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field!.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const openDialog = async (label: string) => {
    await act(async () => {
      const button = [...host.querySelectorAll("button")].find(b => (b.getAttribute("aria-label") ?? b.textContent.trim()) === label)!;
      button.click();
    });
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    return document.querySelector<HTMLElement>('[role="dialog"]')!;
  };
  await render(2);
  await signIn();
  await edit("input[autocomplete=name]", "Alex Lee");
  await click("Continue");
  expect(invoke).toHaveBeenCalledWith("board_owner_profile_set", { name: "Alex Lee", avatar: null }, "local");
  await click("Skip tour");
  const account = await openDialog("Set up Codex");
  expect(account.textContent).toContain("Set up Codex");
  await act(async () => [...account.querySelectorAll("button")].find(b => b.textContent === "Close")!.click());
  await click("Continue");
  await click("Codex");
  await click("Continue");
  expect(JSON.parse(localStorage.getItem("ade.composerPrefs")!).harness).toBe("codex");
  const project = await openDialog("Choose project");
  await act(async () => [...project.querySelectorAll("button")].find(b => b.textContent === "Enter path")!.click());
  await edit('[aria-label^="Folder on"]', "/tmp/atlas");
  await act(async () => project.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
  expect(invoke).toHaveBeenCalledWith("add_project", { path: "/tmp/atlas" }, "local");
  expect(host.textContent).toContain("Atlas attached");
  await click("Continue");
  const server = await openDialog("Add server");
  await edit('[placeholder^="ssh "]', "dev@studio.test");
  expect(invoke.mock.calls.some(([cmd]) => cmd === "add_ssh_server")).toBe(false);
  await act(async () => server.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
  expect(invoke).toHaveBeenCalledWith("add_ssh_server", { line: "dev@studio.test", name: null, wake: null }, "local");
  await click("Finish setup");
  expect(version).toBe(2);
  localStorage.clear();
  await render(3);
  expect(host.textContent).toContain("Desktop");
  expect(calls).not.toContain("/checkout");
});

it("can return to a signed-in account, log out and finish on Free", async () => {
  membership = "owner";
  await click("Get started");
  input("email").value = "dev@example.test";
  input("password").value = "test-only";
  await click("Sign in");
  await click("Back");
  expect(host.textContent).toContain("Continue as Sam");
  await click("Log out");
  expect(input("email")).toBeTruthy();
  expect(host.textContent).toContain("Continue with Free");
  membership = undefined;
  await signIn();
  await click("Skip for now");
  await click("Skip tour");
  await click("Skip local setup");
  expect(host.textContent).toContain("Desktop");
  expect(host.textContent).not.toContain("Cloud machines");
  expect(signedIn()).toBe(true);
});

it("checks a restored token before mounting the desktop and locks again on 401", async () => {
  localStorage.setItem("carbon.cloud-onboarding.complete", "2");
  await request("api/auth/sign-in/email", {});
  const fetch = globalThis.fetch;
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
  await render(2);
  expect(host.textContent).toContain("Try again");
  expect(host.textContent).not.toContain("Desktop");
  vi.stubGlobal("fetch", fetch);
  await click("Try again");
  expect(host.textContent).toContain("Desktop");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response(null, { status: 401 })).mockImplementation(fetch));
  await act(async () => { await expect(loadOverview()).rejects.toThrow(); });
  expect(signedIn()).toBe(false);
  expect(host.textContent).not.toContain("Desktop");
  expect(input("email")).toBeTruthy();
});

it("still asks returning users to sign in or explicitly choose Free", async () => {
  localStorage.setItem("carbon.cloud-onboarding.complete", "2");
  await render(2);
  expect(host.textContent).not.toContain("Desktop");
  expect(host.textContent).toContain("Continue with Free");
  await signIn();
  expect(host.textContent).toContain("Desktop");
});

it("clears local access even when the sign-out request cannot reach Cloud", async () => {
  membership = "owner";
  await login();
  await click("Skip Cloud setup");
  await click("Skip local setup");
  const offline = vi.fn().mockRejectedValue(new Error("offline"));
  vi.stubGlobal("fetch", offline);
  await act(async () => {
    const pending = signOut();
    expect(signedIn()).toBe(false);
    await expect(pending).rejects.toThrow("logged out on this device");
  });
  expect(host.textContent).not.toContain("Desktop");
  expect(offline).toHaveBeenCalledWith(expect.stringMatching(/sign-out$/), expect.objectContaining({
    headers: expect.objectContaining({ Authorization: "Bearer fixture" }),
  }));
  expect(host.textContent).not.toContain("Cloud machines");
});
