"use client";

import { useEffect, useRef, useState } from "react";

const FIELD =
  "h-11 w-full rounded-[10px] border border-black/10 bg-white px-3 text-[15px] tracking-[-0.01em] text-[#0c0c0e] outline-none placeholder:text-[#a3a3a5] focus:border-black/40";
const LABEL = "mb-1.5 block text-[13px] leading-4 tracking-[-0.01em] text-[#5c5c5c]";
const BUTTON =
  "inline-flex h-11 cursor-pointer items-center justify-center rounded-full px-5 text-[15px] leading-none font-medium transition-transform active:scale-[0.96]";

/// The submission form. A project it files waits for approval, so success is
/// a sentence, not a new card.
export function AddProject({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState("");

  useEffect(() => {
    const el = dialog.current!;
    if (!el.open) el.showModal();
  }, []);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setState("sending");
    setError("");
    try {
      const response = await fetch("/api/showcase", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(Object.fromEntries(new FormData(event.currentTarget))),
      });
      if (response.ok) return setState("sent");
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      setError(body.error ?? "The project could not be submitted.");
    } catch {
      setError("The project could not be submitted. Check your connection.");
    }
    setState("idle");
  }

  return (
    <dialog
      ref={dialog}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) event.currentTarget.close();
      }}
      aria-labelledby="add-project-title"
      className="m-auto w-[min(420px,calc(100vw-32px))] rounded-[20px] bg-white p-0 text-[#0c0c0e] shadow-[0_24px_80px_rgb(0_0_0/22%),0_0_0_1px_rgb(0_0_0/6%)] backdrop:bg-black/25"
    >
      <div className="p-6">
        <h2 id="add-project-title" className="text-[20px] leading-7 font-medium tracking-[-0.02em]">
          {state === "sent" ? "Thanks, we got it" : "Add your project"}
        </h2>
        {state === "sent" ? (
          <>
            <p className="mt-2 text-[15px] leading-6 tracking-[-0.01em] text-pretty text-[#5c5c5c]">
              We review every project before it goes up. Yours will appear here once it is approved.
            </p>
            <div className="mt-6 flex justify-end">
              <button type="button" onClick={() => dialog.current?.close()} className={`${BUTTON} bg-[#0e0e0e] text-white shadow-[inset_0_-1px_0_rgb(0_0_0/24%),0_2px_4px_rgb(0_0_0/16%)]`}>
                Done
              </button>
            </div>
          </>
        ) : (
          <form onSubmit={submit} className="mt-1">
            <p className="text-[15px] leading-6 tracking-[-0.01em] text-pretty text-[#5c5c5c]">
              Built something with Carbon? Send its address and we will add a screenshot of it.
            </p>
            <label className="mt-5 block">
              <span className={LABEL}>Project URL</span>
              <input name="url" required inputMode="url" autoComplete="url" placeholder="https://yourproject.com" maxLength={200} className={FIELD} />
            </label>
            <label className="mt-4 block">
              <span className={LABEL}>Name</span>
              <input name="name" required maxLength={60} placeholder="Your project" className={FIELD} />
            </label>
            <label className="mt-4 block">
              <span className={LABEL}>Made by (optional)</span>
              <input name="credit" maxLength={40} placeholder="@you" className={FIELD} />
            </label>
            <p role="alert" className="mt-3 min-h-5 text-[13px] leading-5 tracking-[-0.01em] text-[#c4281c]">
              {error}
            </p>
            <div className="mt-3 flex justify-end gap-2">
              <button type="button" onClick={() => dialog.current?.close()} className={`${BUTTON} text-[#5c5c5c] hover:text-[#0c0c0e]`}>
                Cancel
              </button>
              <button
                type="submit"
                disabled={state === "sending"}
                className={`${BUTTON} bg-[#0e0e0e] text-white shadow-[inset_0_-1px_0_rgb(0_0_0/24%),0_2px_4px_rgb(0_0_0/16%)] disabled:opacity-60`}
              >
                {state === "sending" ? "Sending…" : "Submit"}
              </button>
            </div>
          </form>
        )}
      </div>
    </dialog>
  );
}
