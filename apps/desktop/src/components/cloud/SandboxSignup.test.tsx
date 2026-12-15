// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import FirstLaunch from "@/components/onboarding/FirstLaunch";
import { AccountSettings } from "@/components/settings/CloudPreferences";
import { hasWorkspace, loadOverview, signedIn, signOut, useCloudAccount, useCloudPlan } from "@/lib/workspaceCloud";

vi.hoisted(() => vi.stubEnv("VITE_CARBON_CLOUD_URL", "http://127.0.0.1:4719"));
vi.mock("@/lib/servers", () => ({ useServers: () => [], serverName: () => "This computer" }));

function Desktop() {
  const { w, ready } = useCloudAccount();
  const paid = useCloudPlan();
  return <><p>{w || paid || ready ? "Cloud tools" : "Local desktop"}</p><AccountSettings /></>;
}

it("verifies the recipient and shows the sandbox allowance only after a signed plan, never as compute access", async ({ onTestFinished }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem("carbon.cloud-onboarding.complete", "2");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  onTestFinished(async () => {
    await act(() => root.unmount());
    host.remove();
    if (signedIn()) await signOut();
    localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  const calls: string[] = [];
  let created = false;
  let active = false;
  const catalog = { sandbox: { enrollment: true, checkout: true }, compute: false, local: true,
    plans: [{ id: "plus", name: "Carbon Plus", dollars: 20, minutes: 30000 }], sizes: [], agents: {}, providers: [] };
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  const url = "http://127.0.0.1:4720/handoff/" + "a".repeat(43);
  const code = "b".repeat(43);
  vi.stubGlobal("fetch", async (address: string, init: RequestInit) => {
    const path = new URL(address).pathname;
    calls.push(path);
    const data = init.body ? JSON.parse(String(init.body)) : {};
    switch (path) {
      case "/plans": return Response.json(catalog);
      case "/onboarding/start":
        expect(data).toEqual({ email: "sam@example.test" });
        return Response.json({});
      case "/onboarding/finish":
        if (data.code !== code) return Response.json({ message: "Invalid code" }, { status: 400 });
        return Response.json({});
      case "/api/auth/sign-in/email":
        return Response.json({}, { headers: { "set-auth-token": "fixture" } });
      case "/overview": return Response.json({ ...catalog, user: { id: "sam", name: "Sam" }, versions: {}, connections: [],
        workspaces: created ? [{ id: "team", name: "Studio", plan: active ? "plus" : null, owner: true, billing: active,
          expires: Math.floor(Date.now() / 1000) + 86400, reserved: 75, projects: [], machines: [] }] : [] });
      case "/onboarding/workspace":
        expect(data).toEqual({ name: "Studio" });
        created = true;
        return Response.json({ id: "team" });
      case "/checkout":
        expect(data).toEqual({ workspace: "team", plan: "plus" });
        return Response.json({ url });
      case "/portal": return Response.json({ url: "https://polar.sh/checkout/live" });
      case "/api/auth/sign-out": return Response.json({});
      default: throw new Error("Unexpected request: " + path);
    }
  });
  async function click(name: string) {
    const button = [...host.querySelectorAll("button")].find(b => b.textContent.trim() === name);
    expect(button, name).toBeDefined();
    await act(async () => button!.click());
  }
  async function fill(name: string, value: string) {
    const input = host.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  await act(async () => root.render(<FirstLaunch><Desktop /></FirstLaunch>));
  await click("Create an account");
  await fill("email", "sam@example.test");
  await click("Send verification code");
  expect(host.textContent).toContain("Verify your email");
  await fill("name", "Sam");
  await fill("password", "fixture-password");
  await fill("code", "wrong");
  await click("Verify and create account");
  expect(host.textContent).toContain("Invalid code");
  expect(signedIn()).toBe(false);
  await fill("code", code);
  await click("Verify and create account");
  expect(host.textContent).toContain("Name your workspace");
  await fill("value", "Studio");
  await click("Create workspace");
  expect(open).not.toHaveBeenCalled();
  await click("Get Carbon Plus");
  expect(open).toHaveBeenCalledWith(url, "_blank", "noopener,noreferrer");
  await click("Check payment");
  expect(host.textContent).toContain("Waiting for Polar");
  expect(host.textContent).not.toContain("minutes available");
  active = true;
  await click("Check payment");
  expect(host.textContent).toContain("29,998");
  expect(host.textContent).toContain("Carbon Plus verified");
  expect(hasWorkspace("sam", "team")).toBe(false);
  await click("Manage subscription");
  expect(open).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain("Couldn’t verify the sandbox billing link");
  await click("Continue");
  await click("Skip for now");
  await click("Skip tour");
  await click("Skip local setup");
  expect(host.textContent).toContain("Local desktop");
  expect(host.textContent).toContain("Carbon Plus verified");
  active = false;
  await act(async () => { await loadOverview(); });
  expect(host.textContent).toContain("Choose a plan");
  expect(host.textContent).not.toContain("minutes available");
  for (const path of ["/api/auth/sign-up/email", "/workspace", "/sync", "/accountDetails", "/create"]) expect(calls).not.toContain(path);
});
