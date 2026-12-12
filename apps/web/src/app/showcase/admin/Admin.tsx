"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Project } from "@/lib/showcase";

const TOKEN_KEY = "showcase-admin-token";
const BUTTON =
  "inline-flex h-9 cursor-pointer items-center rounded-[8px] px-3 text-[14px] font-medium transition-transform active:scale-[0.96] disabled:cursor-default disabled:opacity-50";
const FILLED = `${BUTTON} bg-[#0e0e0e] text-white shadow-[inset_0_-1px_0_rgb(0_0_0/24%),0_2px_4px_rgb(0_0_0/16%)]`;
const QUIET = `${BUTTON} border border-black/10 text-[#0c0c0e] hover:border-black/25`;
const FIELD = "h-9 min-w-0 rounded-[8px] border border-black/10 bg-white px-2.5 text-[14px] outline-none focus:border-black/40";

type Listing = { projects: Project[]; missing: string[] };

function Row({ project, busy, act }: { project: Project; busy: boolean; act: (change: object) => void }) {
  const [name, setName] = useState(project.name);
  const [credit, setCredit] = useState(project.credit ?? "");
  const edited = name !== project.name || credit !== (project.credit ?? "");
  const pending = project.status === "pending";

  return (
    <li className="flex gap-4 rounded-xl border border-black/10 bg-white p-4 max-sm:flex-col">
      <div className="aspect-[1440/900] w-48 shrink-0 overflow-hidden rounded-[8px] bg-[#ececee] max-sm:w-full">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {project.image && <img src={project.image} alt="" className="size-full object-cover object-top" />}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <a href={project.url} target="_blank" rel="noopener noreferrer" className="truncate text-[14px] text-[#5c5c5c] underline underline-offset-2">
          {project.url}
        </a>
        <div className="flex flex-wrap gap-2">
          <input aria-label="Name" value={name} maxLength={60} onChange={(event) => setName(event.target.value)} className={`${FIELD} flex-1`} />
          <input aria-label="Made by" value={credit} maxLength={40} placeholder="Made by" onChange={(event) => setCredit(event.target.value)} className={`${FIELD} w-40`} />
          {edited && (
            <button type="button" disabled={busy} onClick={() => act({ action: "edit", name, credit })} className={QUIET}>
              Save
            </button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {pending ? (
            <button type="button" disabled={busy} onClick={() => act({ action: "approve" })} className={FILLED}>
              {busy ? "Capturing…" : "Approve"}
            </button>
          ) : (
            <>
              <button type="button" disabled={busy} onClick={() => act({ action: "recapture" })} className={QUIET}>
                {busy ? "Capturing…" : "Recapture"}
              </button>
              <label className="flex h-9 cursor-pointer items-center gap-2 px-1 text-[14px] text-[#5c5c5c]">
                <input type="checkbox" checked={project.frame === true} disabled={busy} onChange={(event) => act({ action: "edit", frame: event.target.checked })} />
                Live site in the opened view
              </label>
            </>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (pending || confirm(`Remove ${project.name} from the showcase?`)) act({ action: "remove" });
            }}
            className={`${QUIET} ml-auto`}
          >
            {pending ? "Reject" : "Remove"}
          </button>
        </div>
      </div>
    </li>
  );
}

/// The form for a project typed in by hand. It lands under Pending, so the
/// screenshot is taken by Approve like any other.
function AddDialog({ add, onClose }: { add: (fields: Record<string, string>) => Promise<string | undefined>; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const el = dialog.current!;
    if (!el.open) el.showModal();
  }, []);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    setSending(true);
    setError("");
    const failed = await add(fields);
    setSending(false);
    if (failed) setError(failed);
    else dialog.current?.close();
  }

  return (
    <dialog
      ref={dialog}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) event.currentTarget.close();
      }}
      aria-labelledby="add-project-title"
      className="m-auto w-[min(420px,calc(100vw-32px))] rounded-xl bg-white p-0 text-[#0c0c0e] shadow-[0_24px_80px_rgb(0_0_0/22%),0_0_0_1px_rgb(0_0_0/6%)] backdrop:bg-black/25"
    >
      <form onSubmit={submit} className="flex flex-col gap-3 p-5">
        <h2 id="add-project-title" className="text-[17px] font-medium">
          Add project
        </h2>
        <input name="url" required autoFocus inputMode="url" aria-label="Project URL" placeholder="https://project.com" maxLength={200} className={FIELD} />
        <input name="name" required aria-label="Name" placeholder="Name" maxLength={60} className={FIELD} />
        <input name="credit" aria-label="Made by" placeholder="Made by (optional)" maxLength={40} className={FIELD} />
        {error && <p role="alert" className="text-[14px] text-[#a11f15]">{error}</p>}
        <div className="mt-1 flex justify-end gap-2">
          <button type="button" onClick={() => dialog.current?.close()} className={QUIET}>
            Cancel
          </button>
          <button type="submit" disabled={sending} className={FILLED}>
            {sending ? "Adding…" : "Add"}
          </button>
        </div>
      </form>
    </dialog>
  );
}

/// Approves, rejects and edits showcase projects. The token is checked by the
/// server on every request; this page only remembers it for the tab.
export function Admin() {
  const [token, setToken] = useState("");
  const [listing, setListing] = useState<Listing>();
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState("");
  const [adding, setAdding] = useState(false);

  /// Sends one request and answers the error sentence, or nothing on success.
  const request = useCallback(async (secret: string, change?: object): Promise<string | undefined> => {
    try {
      const response = await fetch("/api/showcase/admin", {
        method: change ? "POST" : "GET",
        headers: { Authorization: `Bearer ${secret}`, ...(change ? { "Content-Type": "application/json" } : {}) },
        body: change ? JSON.stringify(change) : undefined,
      });
      const body = (await response.json()) as Listing & { error?: string };
      if (!response.ok) {
        if (response.status === 401) {
          sessionStorage.removeItem(TOKEN_KEY);
          setListing(undefined);
        }
        return body.error ?? `The server answered ${response.status}.`;
      }
      sessionStorage.setItem(TOKEN_KEY, secret);
      setListing(body);
    } catch {
      return "The server could not be reached.";
    }
  }, []);

  const call = useCallback(
    async (secret: string, change?: object) => {
      setError("");
      setError((await request(secret, change)) ?? "");
    },
    [request],
  );

  useEffect(() => {
    const saved = sessionStorage.getItem(TOKEN_KEY);
    if (!saved) return;
    setToken(saved);
    void call(saved);
  }, [call]);

  const section = (title: string, projects: Project[], empty: string) => (
    <section className="mt-10">
      <h2 className="text-[15px] font-medium">
        {title} <span className="text-[#8a8a8a]">{projects.length}</span>
      </h2>
      {projects.length === 0 ? (
        <p className="mt-3 text-[14px] text-[#8a8a8a]">{empty}</p>
      ) : (
        <ul className="mt-3 space-y-3">
          {projects.map((project) => (
            <Row
              key={`${project.id}:${project.name}:${project.credit ?? ""}`}
              project={project}
              busy={busy === project.id}
              act={async (change) => {
                setBusy(project.id);
                await call(token, { ...change, id: project.id });
                setBusy(undefined);
              }}
            />
          ))}
        </ul>
      )}
    </section>
  );

  return (
    <main className="min-h-screen bg-[#f3f3f4] px-5 py-12 font-sans text-[#0c0c0e] antialiased">
      <div className="mx-auto max-w-[760px]">
        <div className="flex items-center justify-between gap-4">
          <h1 className="text-[28px] leading-8 tracking-[-0.03em]">Showcase admin</h1>
          {listing && (
            <button type="button" onClick={() => setAdding(true)} className={FILLED}>
              Add project
            </button>
          )}
        </div>
        {error && <p role="alert" className="mt-4 rounded-[8px] bg-[#c4281c]/10 px-3 py-2 text-[14px] text-[#a11f15]">{error}</p>}
        {!listing ? (
          <form
            className="mt-6 flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void call(token);
            }}
          >
            <input type="password" aria-label="Admin token" placeholder="Admin token" autoComplete="off" value={token} onChange={(event) => setToken(event.target.value)} className={`${FIELD} flex-1`} />
            <button type="submit" disabled={!token} className={FILLED}>
              Open
            </button>
          </form>
        ) : (
          <>
            {listing.missing.length > 0 && (
              <p className="mt-4 rounded-[8px] bg-[#b98a00]/10 px-3 py-2 text-[14px] text-[#7a5b00]">
                Approving needs these set on the server: {listing.missing.join(", ")}.
              </p>
            )}
            {adding && <AddDialog add={(fields) => request(token, { ...fields, action: "add" })} onClose={() => setAdding(false)} />}
            {section("Pending", listing.projects.filter((p) => p.status === "pending"), "Nothing is waiting.")}
            {section("Approved", listing.projects.filter((p) => p.status === "approved"), "Nothing is approved yet.")}
          </>
        )}
      </div>
    </main>
  );
}
