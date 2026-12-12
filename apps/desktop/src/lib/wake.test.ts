import { describe, expect, it } from "vitest";

import {
  canStartOn,
  isWakeFailure,
  looksSecret,
  offlineNotice,
  offlineOf,
  pasteProblem,
  pickerNote,
  refusalOf,
  serverDetail,
  uploadsNow,
  wakeFailureOf,
  wakeToSave,
} from "@/lib/wake";
import type { ServerInfo } from "@/types/events";

const boat = (over: Partial<ServerInfo> = {}): ServerInfo => ({
  id: "s1",
  name: "boat",
  named: true,
  url: "ws://127.0.0.1:7318",
  ssh: "ssh root@boat",
  on: true,
  status: "connected",
  stage: null,
  error: null,
  fix: null,
  release: null,
  beta: false,
  latest: null,
  restarting: false,
  wake: null,
  ...over,
});

describe("wakeToSave", () => {
  it("trims a command", () => {
    expect(wakeToSave("  boat resume bx_4zkx5a6c \n")).toEqual({ wake: "boat resume bx_4zkx5a6c" });
  });

  it("clears on empty or blank text", () => {
    expect(wakeToSave("")).toEqual({ wake: null });
    expect(wakeToSave("   ")).toEqual({ wake: null });
  });

  it("refuses more than one line", () => {
    expect(wakeToSave("boat resume a\nboat resume b")).toHaveProperty("problem");
  });

  it("refuses a command carrying a secret", () => {
    const answer = wakeToSave("BOAT_TOKEN=abc123 boat resume bx_1");
    expect(answer).toHaveProperty("problem");
    expect("problem" in answer && answer.problem).toMatch(/secret/);
  });
});

describe("looksSecret", () => {
  it.each([
    "BOAT_TOKEN=abc123 boat resume bx_1",
    "boat resume bx_1 --token abc123",
    "boat resume bx_1 --api-key=abc123",
    "curl -H 'Authorization: Bearer abcdefghijkl' https://x",
    "OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrst boat up",
    "gh api -H x ghp_abcdefghijklmnopqrstuvwxyz",
    "curl https://me:hunter2@example.com/wake",
    "AWS_ACCESS_KEY_ID=AKIAABCDEFGHIJKLMNOP aws ec2 start-instances",
  ])("flags %s", (command) => {
    expect(looksSecret(command)).toBe(true);
  });

  it.each([
    "boat resume bx_4zkx5a6c",
    "aws ec2 start-instances --instance-ids i-0abc123",
    "fly machine start 3d8d9 --app my-app",
    "gcloud compute instances start box --zone europe-west1-b",
    "ssh box 'sudo systemctl start carbon'",
  ])("passes %s", (command) => {
    expect(looksSecret(command)).toBe(false);
  });
});

describe("serverDetail", () => {
  it("says waking", () => {
    expect(serverDetail(boat({ status: "waking", wake: "boat resume bx_1" }))).toBe("Waking…");
  });

  it("shows a failed wake's message", () => {
    const error = "boat resume bx_1 exited 1: no such sandbox";
    expect(serverDetail(boat({ status: "disconnected", wake: "boat resume bx_1", error }))).toBe(error);
  });

  it("says off before anything else", () => {
    expect(serverDetail(boat({ on: false, status: "waking", wake: "x" }))).toBe("Off · ssh root@boat");
  });

  it("falls back to the address", () => {
    expect(serverDetail(boat())).toBe("ssh root@boat");
  });
});

describe("starting a session", () => {
  it("allows a connected machine", () => {
    expect(canStartOn(boat())).toBe(true);
    expect(pickerNote(boat())).toBeNull();
  });

  it("allows a sleeping machine with a wake command", () => {
    const asleep = boat({ status: "disconnected", wake: "boat resume bx_1" });
    expect(canStartOn(asleep)).toBe(true);
    expect(pickerNote(asleep)).toBe("wakes on start");
  });

  it("allows a waking machine, which shares the wake", () => {
    const waking = boat({ status: "waking", wake: "boat resume bx_1" });
    expect(canStartOn(waking)).toBe(true);
    expect(pickerNote(waking)).toBe("waking…");
  });

  it("refuses a disconnected machine with no wake command", () => {
    const down = boat({ status: "disconnected" });
    expect(canStartOn(down)).toBe(false);
    expect(pickerNote(down)).toBe("disconnected");
  });

  it("refuses a machine turned off, wake command or not", () => {
    const off = boat({ on: false, status: "disconnected", wake: "boat resume bx_1" });
    expect(canStartOn(off)).toBe(false);
    expect(pickerNote(off)).toBe("off");
  });

  it("refuses a machine it does not know", () => {
    expect(canStartOn(undefined)).toBe(false);
  });
});

describe("pasteProblem", () => {
  it("refuses a paste of several lines", () => {
    expect(pasteProblem("boat resume bx_1\nboat ssh bx_1")).toBe("Use one command line. Join steps with &&.");
    expect(pasteProblem("a\r\nb")).not.toBeNull();
  });

  it("takes one line, trailing newline and all", () => {
    expect(pasteProblem("boat resume bx_1")).toBeNull();
    expect(pasteProblem("boat resume bx_1\n")).toBeNull();
  });
});

describe("offlineNotice", () => {
  it("shows progress while waking", () => {
    expect(offlineNotice(boat({ status: "waking", wake: "boat resume bx_1" }))).toEqual({
      title: "Waking boat…",
      reason: "boat resume bx_1",
      busy: true,
      action: null,
      failure: null,
      retry: null,
    });
  });

  it("offers Try again for a connection error", () => {
    const error = "could not reach ws://127.0.0.1:7318: Connection refused";
    expect(offlineNotice(boat({ status: "disconnected", wake: "boat resume bx_1", error }))).toEqual({
      title: "boat is offline",
      reason: error,
      busy: false,
      action: "Try again",
      failure: null,
      retry: null,
    });
  });

  it("keeps reconnecting and off as they were", () => {
    expect(offlineNotice(boat({ status: "connecting" }))).toMatchObject({ reason: "Reconnecting…", busy: true, action: null });
    expect(offlineNotice(boat({ on: false, status: "disconnected" }))).toMatchObject({
      reason: "turned off",
      busy: false,
      action: "Turn on",
    });
  });
});

// The sentences wake.rs and servers.rs reject a new-session send with.
const EXITED = "The wake command for boat, `boat resume bx_1`, exited with code 2:\nerror: no sandbox bx_1";
const TIMED_OUT = "boat did not answer within 180 s of running its wake command `boat resume bx_1`.";
const STILL_RUNNING = "The wake command for boat, `boat resume bx_1`, was still running after 180 s.";
const NO_CONNECT = "boat woke, but Carbon could not connect to it: wrong token";

describe("wake failures", () => {
  it.each([EXITED, TIMED_OUT, STILL_RUNNING, NO_CONNECT])("recognises %s", (message) => {
    expect(isWakeFailure(message)).toBe(true);
  });

  it("leaves other errors alone", () => {
    expect(isWakeFailure("boat is not connected")).toBe(false);
    expect(isWakeFailure("could not reach ws://127.0.0.1:7418: Connection refused")).toBe(false);
    // A server that answers and refuses is not woken (#422), so this is a plain error.
    expect(isWakeFailure("boat: the server refused: wrong token")).toBe(false);
  });

  it("is read off the row while the machine is down", () => {
    const failed = boat({ status: "disconnected", wake: "boat resume bx_1", error: EXITED });
    expect(wakeFailureOf(failed)).toBe(EXITED);
    expect(serverDetail(failed)).toBe(EXITED);
    expect(pickerNote(failed)).toBe("wake failed");
    expect(canStartOn(failed)).toBe(true);
  });

  it("names Reconnect for what it does, and says how to wake again", () => {
    const failed = boat({ status: "disconnected", wake: "boat resume bx_1", error: TIMED_OUT });
    expect(offlineNotice(failed)).toEqual({
      title: "boat is offline",
      reason: "wake failed",
      busy: false,
      action: "Reconnect",
      failure: TIMED_OUT,
      retry: "Reconnect only checks whether boat answers. Start a new session on it to run its wake command again.",
    });
  });

  it("is not a failure for a connect error, a new wake or a connection", () => {
    const down = boat({ status: "disconnected", wake: "boat resume bx_1", error: "connection refused" });
    expect(wakeFailureOf(down)).toBeNull();
    expect(pickerNote(down)).toBe("wakes on start");
    expect(wakeFailureOf({ ...down, status: "waking", error: EXITED })).toBeNull();
    expect(wakeFailureOf({ ...down, status: "connected", error: EXITED })).toBeNull();
    expect(wakeFailureOf(undefined)).toBeNull();
  });

  it("carries its reason to the sidebar's mark", () => {
    const failed = boat({ status: "disconnected", wake: "boat resume bx_1", error: EXITED });
    expect(offlineOf(failed)).toEqual({ note: "wake failed", reason: EXITED });
    expect(offlineOf({ ...failed, error: "connection refused" })).toEqual({ note: "wakes on start", reason: null });
    expect(offlineOf({ ...failed, status: "waking" })).toEqual({ note: "waking…", reason: null });
    expect(offlineOf(boat())).toBeNull();
  });
});

describe("refusals", () => {
  const TOKEN = "boat: the server refused: wrong token";
  const refused = boat({ status: "disconnected", wake: "boat resume bx_1", error: TOKEN });
  const parked = boat({
    status: "disconnected",
    wake: "boat resume bx_1",
    error: "boat's host key is not known yet.",
    fix: { kind: "trust_host", host: "boat", keyType: "ssh-ed25519", fingerprint: "SHA256:abc" },
  });

  it("shows the connect error instead of waking on start", () => {
    for (const server of [refused, parked]) {
      expect(refusalOf(server)).toBe(server.error);
      expect(canStartOn(server)).toBe(false);
      expect(pickerNote(server)).toBe("refused");
      expect(offlineOf(server)).toEqual({ note: "refused", reason: server.error });
    }
  });

  it("leaves an asleep machine, a failed wake and a moved tunnel to wake", () => {
    const asleep = boat({ status: "disconnected", wake: "boat resume bx_1", error: "could not reach ws://127.0.0.1:7318" });
    const moved = { ...asleep, fix: { kind: "new_address" as const } };
    const failed = boat({ status: "disconnected", wake: "boat resume bx_1", error: EXITED });
    for (const server of [asleep, moved, failed]) {
      expect(refusalOf(server)).toBeNull();
      expect(canStartOn(server)).toBe(true);
    }
    expect(refusalOf({ ...refused, status: "connected" })).toBeNull();
  });
});

describe("uploadsNow", () => {
  it("waits while a machine that wakes on start is down", () => {
    expect(uploadsNow(boat({ status: "disconnected", wake: "boat resume bx_1" }))).toBe(false);
    expect(uploadsNow(boat({ status: "waking", wake: "boat resume bx_1" }))).toBe(false);
  });

  it("goes now once it answers, and always for a machine with no wake command", () => {
    expect(uploadsNow(boat({ status: "connected", wake: "boat resume bx_1" }))).toBe(true);
    expect(uploadsNow(boat({ status: "disconnected" }))).toBe(true);
  });
});

describe("Reconnect after a failed wake", () => {
  const failed = boat({ status: "disconnected", wake: "boat resume bx_1", error: EXITED });

  it("reads as checking while the attempt runs", () => {
    expect(offlineNotice(failed, "checking")).toEqual({
      title: "Checking boat…",
      reason: null,
      busy: true,
      action: null,
      failure: null,
      retry: null,
    });
  });

  it("says the machine still does not answer once it settles", () => {
    expect(offlineNotice(failed, "checked")).toMatchObject({ reason: "still not answering", action: "Reconnect", failure: EXITED });
  });
});
