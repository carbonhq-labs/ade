// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AgentAccounts } from "@/types/events";
import { cloudProviders, providerIds, type CloudProvider } from "@/lib/cloudAccounts";
import CloudConnections from "./CloudConnections";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@/lib/transport", () => ({ invoke, LOCAL: "local" }));

vi.mock("@/lib/servers", () => ({
  serverName: (id: string) => id === "local" ? "This Mac" : "Cloud demo",
  useServers: () => [{ id: "demo", name: "Cloud demo", status: "connected", url: "cloud://demo" }],
}));
vi.mock("@/hooks/useSubscriptionUsage", () => ({
  useSubscriptionUsage: (server: string) => ({
    now: 0,
    rows: ["codex", "claude_code"].map((harness) => ({
      harness, plan: "Pro", checkedAt: new Date(0).toISOString(),
      windows: [{ label: "Weekly", remainingPercent: server === "local" ? 69 : 31, resetsAt: null }],
    })),
  }),
}));

const verified = vi.fn();
const agents: AgentAccounts[] = [{
  harness: "codex", label: "Codex", installed: true, error: null, loginHint: null, providers: [], providerFreeform: false,
  accounts: [{ provider: null, label: "OpenAI", detail: "demo@example.com", authType: "ChatGPT subscription",
    state: "logged_in", canSignOut: false, canChangeMethod: true }],
}];

let root: ReturnType<typeof createRoot>;
let container: HTMLDivElement;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  verified.mockClear();
  let saved: string | null = null;
  invoke.mockReset().mockImplementation(async (command: string, args) => {
    switch (command) {
      case "cloud_login_settings": return { disabled: [], codex: true, claude: false };
      case "cloud_claude_label": return saved;
      case "connect_cloud_claude": return saved = args.label || "Claude subscription";
      case "forget_cloud_claude": return saved = null;
      case "agent_accounts": return agents;
      case "recheck_gh": return true;
      case "get_integrations": return { github: { userId: "demo" } };
    }
  });
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  await render("local");
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function render(server: string) {
  await act(async () => root.render(<CloudConnections key={server} server={server} agents={agents}
    github={null} onVerified={verified} />));
}

async function pick(id: CloudProvider) {
  await click("Add a connection");
  const item = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
    .find(b => b.textContent.startsWith(cloudProviders[id].name))!;
  await act(async () => item.click());
}

function button(label: string) {
  const el = [...document.querySelectorAll("button")].find(b => b.textContent === label || b.getAttribute('aria-label') === label);
  expect(el, label).toBeDefined();
  return el!;
}

async function click(label: string) {
  await act(async () => button(label).click());
}

async function fill(token: string, label = "") {
  const input = document.querySelector<HTMLInputElement>("#claude-token")!;
  expect(input.type).toBe("password");
  await act(async () => {
    input.value = token;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    document.querySelector<HTMLInputElement>("#claude-label")!.value = label;
  });
  return input;
}

it("checks a pasted token on this Mac and displays only the saved label", async () => {
  await pick("claude_code");
  expect(document.body.textContent).toContain("Connect your Claude subscription");
  expect(document.body.textContent).toContain("claude setup-token");
  expect(button("Verify and connect").disabled).toBe(true);
  const input = await fill(" fixture-token ", " Work ");
  await click("Verify and connect");
  expect(invoke).toHaveBeenCalledWith("connect_cloud_claude", { token: "fixture-token", label: "Work" }, "local");
  expect(input.value).toBe("");
  expect(container.textContent).toContain("Work");
  await click("Manage Claude");
  expect(document.querySelector<HTMLInputElement>("#claude-token")!.value).toBe("");
  expect(document.querySelector<HTMLInputElement>("#claude-label")!.value).toBe("Work");
  await click("Forget on this Mac");
  expect(invoke).toHaveBeenCalledWith("forget_cloud_claude", {}, "local");
  expect(container.textContent).not.toContain("Work");
});

it("clears the failed token, keeps the label and permits a retry", async () => {
  await pick("claude_code");
  const input = await fill("fixture-invalid", "Work");
  invoke.mockRejectedValueOnce("Claude Code couldn’t verify this token.");
  await click("Verify and connect");
  expect(input.value).toBe("");
  expect(button("Verify and connect").disabled).toBe(true);
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("couldn’t verify");
  expect(document.querySelector<HTMLInputElement>("#claude-label")!.value).toBe("Work");
  await fill("fixture-new");
  await click("Verify and connect");
  expect(container.textContent).toContain("Claude subscription");
});

it("discards a cancelled draft without sending it", async () => {
  await pick("claude_code");
  await fill("fixture-token", "draft");
  await click("Cancel");
  expect(document.activeElement).toBe(button("Add a connection"));
  await pick("claude_code");
  expect(invoke.mock.calls.some(([cmd]) => cmd === "connect_cloud_claude")).toBe(false);
  expect(document.querySelector<HTMLInputElement>("#claude-token")!.value).toBe("");
  expect(document.querySelector<HTMLInputElement>("#claude-label")!.value).toBe("");
});

it.each(providerIds)("opens %s from the picker and returns to search", async (id) => {
  await pick(id);
  expect(document.body.textContent).toContain(cloudProviders[id].title);
  if (id !== "claude_code") {
    expect(document.querySelector('input[type="password"]')).toBeNull();
    expect(document.body.textContent).toContain(cloudProviders[id].command);
    await click("Run in Terminal");
    if (id === "github") expect(invoke).toHaveBeenCalledWith("run_gh_login", { server: null }, "local");
    else expect(invoke).toHaveBeenCalledWith("open_login_terminal", { harness: id, cwd: "" }, "local");
  }
  await click("Back to connections");
  expect(document.querySelector('[aria-label="Search providers"]')).toBeTruthy();
});

it("filters by provider domain and handles no matches", async () => {
  await click("Add a connection");
  const search = document.querySelector<HTMLInputElement>('input[type="search"]')!;
  async function type(value: string) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, value);
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  await type("MISTRAL.AI");
  const picker = document.querySelector('[role="dialog"]')!;
  expect(picker.textContent).toContain("Mistral Vibe");
  expect(picker.textContent).not.toContain("GitHub");
  await type("missing");
  expect(picker.textContent).toContain("No matching providers");
});

it("shows Mac usage and changes future sharing only after saving", async () => {
  expect(container.textContent).toContain("demo@example.com");
  expect(container.textContent).toContain("69%");
  const toggle = "Share Codex with Cloud";
  await click(toggle);
  expect(invoke).toHaveBeenCalledWith("set_cloud_login_enabled", { id: "codex", enabled: false }, "local");
  expect(button(toggle).getAttribute("aria-checked")).toBe("false");
  invoke.mockRejectedValueOnce("failed");
  await click(toggle);
  expect(button(toggle).getAttribute("aria-checked")).toBe("false");
  expect(container.textContent).toContain("Couldn’t change sharing");
  await render("demo");
  expect(container.textContent).not.toContain("69%");
  expect(container.textContent).toContain("31%");
  expect(container.querySelector('[role="switch"]')).toBeNull();
});

it("saves a label after a successful subscription check", async () => {
  await pick("codex");
  document.querySelector<HTMLInputElement>("#connection-label")!.value = " Work ";
  invoke.mockResolvedValueOnce([{ ...agents[0], accounts: [{ state: "logged_in", authType: "API key" }] }]);
  await click("Verify and connect");
  expect(document.body.textContent).toContain("An API key is active");
  expect(verified).not.toHaveBeenCalled();
  await click("Verify and connect");
  expect(verified).toHaveBeenCalledWith("local");
  expect(container.textContent).toContain("Work");
});

it("checks GitHub on the selected Cloud machine", async () => {
  await render("demo");
  await pick("github");
  await click("Run in Terminal");
  expect(invoke).toHaveBeenCalledWith("run_gh_login", { server: "demo" }, "local");
  await click("Verify and connect");
  expect(invoke).toHaveBeenCalledWith("recheck_gh", {}, "demo");
  expect(invoke).toHaveBeenCalledWith("get_integrations", {}, "demo");
  expect(verified).toHaveBeenCalledWith("demo");
});

it("keeps a Cloud pi login open until the remote CLI reports an account", async () => {
  await render("demo");
  await pick("pi");
  await click("Run in Terminal");
  expect(invoke).toHaveBeenCalledWith("run_server_login", { server: "demo", harness: "pi" }, "local");
  invoke.mockResolvedValueOnce([{ ...agents[0], harness: "pi", accounts: [] }]);
  await click("Verify and connect");
  expect(document.body.textContent).toContain("Finish signing in to pi on Cloud demo");
  expect(verified).not.toHaveBeenCalled();
  invoke.mockResolvedValueOnce([{ ...agents[0], harness: "pi" }]);
  await click("Verify and connect");
  expect(invoke).toHaveBeenCalledWith("agent_accounts", { cwd: "" }, "demo");
  expect(verified).toHaveBeenCalledWith("demo");
});
