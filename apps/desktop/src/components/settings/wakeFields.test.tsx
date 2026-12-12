import { LOCAL_MACHINE_LOWER } from "@/lib/platform";
// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";

import { SettingsHeaderSlot } from "./headerAction";
import ServersSettings from "./ServersSettings";

// Both wake fields, through the real Settings page: the row's editor and the
// one in Add server. Each refuses a paste of several lines, and each ties its
// hint or its error to the input and announces the error.
const { saved, calls, answers } = vi.hoisted(() => ({
  saved: [
    {
      id: "Alpha",
      name: "Alpha",
      named: true,
      url: "ws://localhost:9000",
      ssh: null,
      on: true,
      status: "disconnected",
      stage: null,
      error: null,
      fix: null,
      release: null,
      beta: false,
      latest: null,
      restarting: false,
      wake: "printf old",
    },
  ],
  calls: [] as { cmd: string; args: unknown }[],
  answers: new Map<string, () => Promise<unknown>>(),
}));
vi.mock("@/lib/servers", () => ({ useServers: () => saved, useLocalServer: () => null }));
vi.mock("@/lib/transport", async (original) => ({
  ...(await original<typeof import("@/lib/transport")>()),
  listen: async () => () => {},
  invoke: async (cmd: string, args: unknown) => {
    calls.push({ cmd, args });
    return answers.get(cmd)?.() ?? { on: false, address: null, error: null };
  },
}));

const TWO_LINES = "boat resume bx_1\nboat ssh bx_1";

const type = (input: HTMLInputElement, text: string) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

/// A paste as the browser fires it; answers whether the input may take the text.
const paste = (input: HTMLInputElement, text: string) => {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { getData: () => text } });
  return input.dispatchEvent(event);
};

/// The text an input's `aria-describedby` points at.
const description = (input: HTMLInputElement) =>
  input
    .getAttribute("aria-describedby")!
    .split(" ")
    .map((id) => document.getElementById(id)!.textContent)
    .join(" ");

const alerts = () => [...document.querySelectorAll('[role="alert"]')].map((el) => el.textContent).filter(Boolean);
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text)!;
const wakeInputs = () => [...document.querySelectorAll<HTMLInputElement>("input")].filter((i) => i.placeholder === "boat resume bx_4zkx5a6c");

let host: HTMLDivElement;
let heading: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  calls.length = 0;
  answers.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  // The page's heading row, where Add server is drawn.
  heading = document.createElement("div");
  document.body.append(heading);
  await act(async () =>
    root.render(
      <TooltipProvider>
        <SettingsHeaderSlot.Provider value={heading}>
          <ServersSettings />
        </SettingsHeaderSlot.Provider>
      </TooltipProvider>,
    ),
  );
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  heading.remove();
  vi.unstubAllGlobals();
});

describe("the row's wake editor", () => {
  const open = async () => {
    // Alpha is off-line with nothing to fix, so the page opens on This Mac.
    await act(async () => document.querySelector<HTMLButtonElement>('[data-pick="Alpha"]')!.click());
    await act(async () => button("Edit").click());
    return wakeInputs()[0];
  };

  it("describes itself with the hint", async () => {
    const field = await open();
    expect(field.getAttribute("aria-invalid")).toBe("false");
    expect(description(field)).toContain("provider CLI's own login");
  });

  it("refuses a paste of several lines and says why", async () => {
    const field = await open();
    let taken = true;
    await act(async () => void (taken = paste(field, TWO_LINES)));
    expect(taken).toBe(false);
    expect(field.value).toBe("printf old");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(description(field)).toBe("Use one command line. Join steps with &&.");
    expect(alerts()).toEqual(["Use one command line. Join steps with &&."]);
    expect(calls.some((c) => c.cmd === "set_server_wake")).toBe(false);
  });

  it("lets a one-line paste through", async () => {
    const field = await open();
    expect(paste(field, "boat resume bx_1")).toBe(true);
  });

  it("announces a save the server refused", async () => {
    answers.set("set_server_wake", () => Promise.reject("Alpha is not connected"));
    const field = await open();
    await act(async () => type(field, "printf new"));
    await act(async () => field.closest("form")!.requestSubmit());
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(description(field)).toBe("Alpha is not connected");
    expect(alerts()).toEqual(["Alpha is not connected"]);
  });
});

describe("Add server's wake field", () => {
  const open = async () => {
    await act(async () => button("Add server").click());
    const field = wakeInputs()[0];
    const ssh = document.querySelector<HTMLInputElement>('input[placeholder="ssh root@203.0.113.7"]')!;
    return { field, ssh };
  };

  it("is optional, and says so in its description", async () => {
    const { field } = await open();
    expect(description(field)).toContain(`Optional. Runs on ${LOCAL_MACHINE_LOWER}`);
  });

  it("refuses a paste of several lines and says why", async () => {
    const { field } = await open();
    let taken = true;
    await act(async () => void (taken = paste(field, TWO_LINES)));
    expect(taken).toBe(false);
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(description(field)).toBe("Use one command line. Join steps with &&.");
    expect(alerts()).toEqual(["Use one command line. Join steps with &&."]);
  });

  it("ties a refused command to the field and adds nothing", async () => {
    const { field, ssh } = await open();
    await act(async () => type(ssh, "ssh root@203.0.113.7"));
    await act(async () => type(field, "boat resume --token sk-ant-api03-abcdefghijklmnopqrstuvwxyz"));
    await act(async () => ssh.closest("form")!.requestSubmit());
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(description(field)).toMatch(/looks like it holds a secret/);
    expect(document.activeElement).toBe(field);
    expect(calls.some((c) => c.cmd === "add_ssh_server")).toBe(false);
  });

  it("announces a connect that failed", async () => {
    answers.set("add_ssh_server", () => Promise.reject({ message: "Permission denied (publickey).", fix: null }));
    const { field, ssh } = await open();
    await act(async () => type(ssh, "ssh root@203.0.113.7"));
    await act(async () => type(field, "boat resume bx_1"));
    await act(async () => ssh.closest("form")!.requestSubmit());
    expect(calls.find((c) => c.cmd === "add_ssh_server")!.args).toMatchObject({ wake: "boat resume bx_1" });
    expect(alerts()).toEqual(["Permission denied (publickey)."]);
  });
});
