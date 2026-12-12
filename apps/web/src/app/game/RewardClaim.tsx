"use client";

import { useState, type FormEvent } from "react";
import { respondToWebMcpSubmit } from "@/lib/webmcp-form";
import s from "./game.module.css";

export function RewardClaim({ run }: { run: { elapsedMs: number; replay: string } }) {
  const [status, setStatus] = useState<"idle" | "sending" | "registered">("idle");
  const [error, setError] = useState("");

  async function register(email: FormDataEntryValue | null): Promise<{ registered: true } | { error: string }> {
    setStatus("sending");
    setError("");
    const retry = "We couldn’t register your email. Please try again.";
    try {
      const response = await fetch("/api/game/reward", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, ...run }),
      });
      const result = await response.json();
      if (!response.ok || result.registered !== true) {
        return { error: typeof result.error === "string" ? result.error : retry };
      }
      return { registered: true };
    } catch {
      return { error: retry };
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (status !== "idle") {
      respondToWebMcpSubmit(event.nativeEvent, Promise.resolve({ error: "Registration is already being processed." }));
      return;
    }
    const result = register(new FormData(event.currentTarget).get("email"));
    respondToWebMcpSubmit(event.nativeEvent, result);
    void result.then((result) => {
      if ("registered" in result) {
        setStatus("registered");
      } else {
        setStatus("idle");
        setError(result.error);
      }
    });
  }

  return <section className={s.reward} aria-labelledby="reward-heading">
    <h3 id="reward-heading">Claim $100 in OpenAI credits</h3>
    {status !== "registered" && <form onSubmit={submit}
      toolname="register_tower_shift_reward" tooldescription="Fill in the reward claim for an eligible Tower Shift run for the user to review and submit.">
      <label htmlFor="reward-email">Email address</label>
      <div className={s.rewardFields}>
        <input id="reward-email" name="email" type="email" autoComplete="email" required maxLength={254} readOnly={status === "sending"}
          toolparamdescription="Email address the Carbon team can contact about the reward." />
        <button type="submit" className={s.primary} disabled={status === "sending"}>
          {status === "sending" ? "Registering…" : "Register email"}
        </button>
      </div>
    </form>}
    <p role="status">{status === "registered" ? "Email registered. The Carbon team will contact you about your credits." : error}</p>
  </section>;
}
