import { useEffect, useRef, useState } from "react";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { open } from "@tauri-apps/plugin-dialog";
import PermissionRequest from "@/components/chat/PermissionRequest";
import QuestionRequest from "@/components/chat/QuestionRequest";
import SecretRequests from "@/components/chat/SecretRequests";
import { Markdown } from "@/components/chat/Markdown";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { usePendingSecretSessions } from "@/lib/secrets";
import { captureCaps, decodeCapture } from "@/lib/islandCapture";
import { microphonePermission, noMicrophoneAudio } from "@/lib/microphone";
import { invoke, listen, LOCAL, splitPath } from "@/lib/transport";
import { useServers } from "@/lib/servers";
import type { AgentAvailability, ApprovalPolicy, Effort, Harness, Model, Project, SessionSnapshot, StartRefusal, TranscribeOutcome } from "@/types/events";
import { askKey, rowKey, transcriptText, type Ask } from "./state";
import { connectIsland, older, refresh, retire, useIslandStore, view } from "./store";

type Picks = { project: string; harness: Harness; model: string; effort: Effort | null; permissionMode: ApprovalPolicy; worktree: boolean; fast: boolean };
type Draft = { text: string; paths: string[] };
const EMPTY: Draft = { text: "", paths: [] };
const newPicks: Picks = { project: "", harness: "codex", model: "", effort: null, permissionMode: "manual", worktree: true, fast: false };

function Button({ label, chord, children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string; chord?: string }) {
  return <Tooltip><TooltipTrigger asChild><button aria-label={label} {...props}>{children ?? label}</button></TooltipTrigger>
    <TooltipContent>{label}{chord && <> <kbd>{chord}</kbd></>}</TooltipContent></Tooltip>;
}

export default function Island() {
  const store = useIslandStore();
  const servers = useServers();
  const pendingSecrets = usePendingSecretSessions();
  const [server, setServer] = useState(LOCAL);
  const [selected, setSelected] = useState("");
  const [query, setQuery] = useState("");
  const [projects, setProjects] = useState<Project[]>([]);
  const [agents, setAgents] = useState<AgentAvailability[]>([]);
  const [models, setModels] = useState<Model[]>([]);
  const [picks, setPicks] = useState<Picks>(newPicks);
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() => {
    try { return JSON.parse(localStorage.getItem("carbon.windowsIsland.drafts") ?? "{}"); } catch { return {}; }
  });
  const [prefs, setPrefs] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [sending, setSending] = useState(false);
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [audioPath, setAudioPath] = useState<string | null>(null);
  const [level, setLevel] = useState(0);
  const text = useRef<HTMLTextAreaElement>(null);
  const dictating = useRef(false);
  const dictationBusy = useRef(false);
  const dictationKey = useRef("");
  const current = useRef({ key: "", server, selected, picks });
  const actions = useRef({ dictate: async () => {}, hide: async () => {}, capture: async () => {}, select: (_id: string) => {}, words: (_outcome: TranscribeOutcome) => {} });
  const row = store.rows.find(row => rowKey(row.server, row.sessionId) === selected) ?? null;
  const key = row ? rowKey(row.server, row.sessionId) : `new:${server}:${picks.project}`;
  const draft = drafts[key] ?? EMPTY;
  const activeServer = row?.server ?? server;
  current.current = { key, server: activeServer, selected, picks };

  function updateDraft(patch: Partial<Draft>, target = current.current.key) {
    setDrafts(saved => ({ ...saved, [target]: { ...(saved[target] ?? EMPTY), ...patch } }));
  }

  function addText(value: string, target = current.current.key) {
    setDrafts(saved => {
      const draft = saved[target] ?? EMPTY;
      return { ...saved, [target]: { ...draft, text: [draft.text, value].filter(Boolean).join("\n\n") } };
    });
  }

  function addPaths(paths: string[], target = current.current.key) {
    setDrafts(saved => {
      const draft = saved[target] ?? EMPTY;
      return { ...saved, [target]: { ...draft, paths: [...new Set([...draft.paths, ...paths])] } };
    });
  }

  useEffect(() => {
    try { localStorage.setItem("carbon.windowsIsland.drafts", JSON.stringify(drafts)); } catch { /* The live draft remains usable when storage is full. */ }
  }, [drafts]);

  useEffect(() => {
    let disposed = false;
    const subscriptions: Promise<() => void>[] = [];
    const on = <T,>(event: string, fn: (payload: T) => void) => subscriptions.push(listen<T>(event, ({ payload }) => { if (!disposed) fn(payload); }));
    on("island-dictate", () => { void actions.current.dictate(); });
    on("island-hide-request", () => { void actions.current.hide(); });
    on("island-capture-request", () => { void actions.current.capture(); });
    on("island-disabled", () => {
      if (dictating.current) void invoke("island_dictation", { cmd: "cancel_transcription" }).catch(() => {});
      dictating.current = false;
      setRecording(false);
    });
    on<string>("island-error", setError);
    on<string>("island-attachment", path => addPaths([path]));
    on<string>("island-ink-attachment", path => addPaths([path], dictationKey.current));
    on<TranscribeOutcome>("island-dictation-text", outcome => actions.current.words(outcome));
    on<string>("island-done", id => {
      setNotice("Session finished");
      actions.current.select(id);
      void invoke("island_panel", { action: "notify" }).catch(err => setError(String(err)));
    });
    const readPrefs = () => { void invoke<Record<string, string>>("island_prefs").then(setPrefs).catch(err => setError(String(err))); };
    on("island-prefs", readPrefs);
    on<string>("island-adopt", id => actions.current.select(id));
    on<boolean>("island-opened", focus => {
      readPrefs();
      if (focus) {
        text.current?.focus();
      }
    });
    const drag = getCurrentWebviewWindow().onDragDropEvent(({ payload }) => {
      if (payload.type === "drop") addPaths(payload.paths);
    });
    void Promise.all([connectIsland(), ...subscriptions, drag]).then(() => {
      if (!disposed) {
        readPrefs();
        return invoke("island_panel", { action: "ready" });
      }
    }).catch(err => setError(String(err)));
    return () => { disposed = true; subscriptions.forEach(sub => { void sub.then(off => off()); }); void drag.then(off => off()); };
  }, []);

  const connected = [LOCAL, ...servers.filter(server => server.status === "connected").map(server => server.id)].join("\n");
  useEffect(() => {
    void connectIsland().then(() => Promise.all(connected.split("\n").map(server => refresh(server))));
    const timer = setInterval(() => { void Promise.all(connected.split("\n").map(server => refresh(server))); }, 15000);
    return () => clearInterval(timer);
  }, [connected]);

  useEffect(() => { void view(row); }, [row?.sessionId, row?.server]);

  useEffect(() => {
    let disposed = false;
    Promise.all([invoke<Project[]>("list_projects", {}, server), invoke<AgentAvailability[]>("agent_availability", {}, server)])
      .then(([projects, agents]) => {
        if (disposed) return;
        setProjects(projects);
        const available = agents.filter(agent => agent.available && (server !== LOCAL || agent.harness !== "fx"));
        setAgents(available);
        setPicks(saved => ({ ...saved, project: projects.some(project => project.path === saved.project) ? saved.project : projects[0]?.path ?? "",
          harness: available.some(agent => agent.harness === saved.harness) ? saved.harness : available[0]?.harness ?? "codex" }));
      }).catch(err => { if (!disposed) setError(String(err)); });
    return () => { disposed = true; };
  }, [server]);

  useEffect(() => {
    let disposed = false;
    invoke<Model[]>("list_models", { harness: picks.harness }, server).then(models => {
      if (disposed) return;
      setModels(models);
      setPicks(saved => {
        const model = models.find(model => model.id === saved.model) ?? models[0];
        return { ...saved, model: model?.id ?? "", effort: model?.defaultEffort ?? null };
      });
    }).catch(err => { if (!disposed) setError(String(err)); });
    return () => { disposed = true; };
  }, [picks.harness, server]);

  useEffect(() => {
    if (!recording) return;
    const timer = setInterval(() => {
      void invoke<number>("island_dictation", { cmd: "transcription_level" }).then(setLevel).catch(() => setLevel(0));
    }, 100);
    return () => clearInterval(timer);
  }, [recording]);

  const seenAsks = useRef(new Set<string>());
  useEffect(() => {
    const fresh = store.asks.filter(ask => !seenAsks.current.has(askKey(ask)));
    seenAsks.current = new Set(store.asks.map(askKey));
    if (fresh.length) {
      setNotice(`${store.asks.length} ${store.asks.length === 1 ? "session needs" : "sessions need"} your attention`);
      void invoke("island_panel", { action: "notify" }).catch(err => setError(String(err)));
    }
  }, [store.asks]);

  const seenSecrets = useRef(new Set<string>());
  const secretSessionKey = [...store.secrets, ...pendingSecrets].sort().join("\n");
  useEffect(() => {
    const pending = new Set(secretSessionKey.split("\n").filter(Boolean));
    if ([...pending].some(id => !seenSecrets.current.has(id))) {
      setNotice("A session needs a private hand-off");
      void invoke("island_panel", { action: "notify" }).catch(err => setError(String(err)));
    }
    seenSecrets.current = pending;
  }, [secretSessionKey]);

  async function dictate() {
    if (dictationBusy.current || sending) return;
    dictationBusy.current = true;
    setError("");
    try {
      if (!dictating.current) {
        const target = current.current.key;
        const refusal = await invoke<StartRefusal | null>("island_dictation", { cmd: "start_transcription" });
        if (refusal) {
          setError(refusal.kind === "needsModel" ? "Choose a dictation model in Carbon Settings → Transcription." : microphonePermission);
          return;
        }
        dictationKey.current = target;
        dictating.current = true;
        setRecording(true);
        setAudioPath(null);
      } else {
        setTranscribing(true);
        try {
          placeDictation(await invoke<TranscribeOutcome>("island_dictation", { cmd: "stop_transcription" }));
        } finally {
          dictating.current = false;
          setRecording(false);
        }
      }
    } catch (err) { setError(String(err)); }
    finally { dictationBusy.current = false; setTranscribing(false); }
  }

  function placeDictation(outcome: TranscribeOutcome) {
    switch (outcome.kind) {
      case "text": addText(outcome.value, dictationKey.current); setAudioPath(null); break;
      case "empty": setNotice("No words heard"); break;
      case "noAudio": setError(noMicrophoneAudio); break;
      case "needsModel": setAudioPath(outcome.value.audioPath); setError("Choose a dictation model in Carbon Settings → Transcription, then retry."); break;
      case "failed": setAudioPath(outcome.value.audioPath); setError(outcome.value.message); break;
    }
  }

  async function retryDictation() {
    if (!audioPath || transcribing) return;
    setTranscribing(true);
    try { placeDictation(await invoke<TranscribeOutcome>("island_dictation", { cmd: "retry_transcription", path: audioPath })); }
    catch (err) { setError(String(err)); }
    finally { setTranscribing(false); }
  }

  async function hide() {
    if (dictationBusy.current) return;
    if (dictating.current) {
      try { await invoke("island_dictation", { cmd: "cancel_transcription" }); }
      catch (err) { setError(String(err)); return; }
      dictating.current = false;
      setRecording(false);
    }
    await invoke("island_panel", { action: "hide" }).catch(err => setError(String(err)));
  }

  async function captureScreen() {
    if (dictationBusy.current || sending) return;
    try {
      if (dictating.current) { await dictate(); if (dictating.current) return; }
      await invoke("island_capture_start");
    } catch (err) { setError(String(err)); }
  }

  actions.current = { dictate, hide, capture: captureScreen, words: placeDictation, select: id => {
    const row = store.rows.find(row => row.sessionId === id);
    if (row && !dictating.current) { setSelected(rowKey(row.server, id)); setServer(row.server); }
  } };

  async function respond(ask: Ask, cmd: string, args: Record<string, unknown>) {
    try {
      await invoke(cmd, { sessionId: ask.event.sessionId, requestId: "requestId" in ask.event.payload ? ask.event.payload.requestId : "", ...args }, ask.server);
      retire(ask);
      return true;
    } catch (err) { setError(String(err)); return false; }
  }

  async function send(delivery: "steer" | "queue" = "steer") {
    if (sending || transcribing || dictating.current || (!draft.text.trim() && !draft.paths.length)) return;
    const target = key;
    const written = { ...draft };
    setSending(true);
    setError("");
    try {
      const fresh = row ? await invoke<SessionSnapshot | null>("get_session_by_id", { sessionId: row.sessionId, turns: 0 }, row.server) : null;
      if (row && !fresh) throw new Error("This session no longer exists.");
      const settings = fresh ?? picks;
      const cwd = fresh?.cwd ?? picks.project;
      if (!cwd) throw new Error("Choose a project first.");
      const paths = activeServer === LOCAL ? written.paths : await Promise.all(written.paths.map(path => invoke<string>("upload_attachment", { server: activeServer, path, id: crypto.randomUUID() })));
      const id = row?.sessionId ?? crypto.randomUUID();
      const outcome = await invoke<{ snapshot?: SessionSnapshot }>("send_msg", {
        sessionId: id, prompt: written.text, attachmentPaths: paths,
        cwd, harness: settings.harness, model: settings.model, effort: settings.effort,
        permissionMode: settings.permissionMode, fast: settings.fast ?? false,
        useWorktree: row ? false : picks.worktree, isNewSession: !row,
        branch: null, worktreeName: null, baseRef: null, delivery,
      }, activeServer);
      setDrafts(saved => {
        const current = saved[target] ?? EMPTY;
        return { ...saved, [target]: { text: current.text === written.text ? "" : current.text, paths: current.paths.filter(path => !written.paths.includes(path)) } };
      });
      await refresh(activeServer);
      if (!row && outcome.snapshot) setSelected(rowKey(activeServer, id));
      setNotice(delivery === "queue" ? "Queued" : "Sent");
    } catch (err) { setError(String(err)); }
    finally { setSending(false); }
  }

  async function saveDraft() {
    if (!draft.text.trim() || sending || recording || transcribing) return;
    if (draft.paths.length) { setError("Drafts hold text only. Remove attachments to save one."); return; }
    try {
      const settings = row ?? picks;
      const projectPath = row?.projectPath ?? picks.project;
      if (!projectPath) throw new Error("Choose a project first.");
      await invoke("create_draft", { draft: {
        id: crypto.randomUUID(), prompt: draft.text, created: new Date().toISOString(), projectPath: splitPath(projectPath).path,
        harness: settings.harness, model: settings.model, effort: settings.effort, permissionMode: settings.permissionMode,
        fast: settings.fast ?? false, useWorktree: row ? !!row.worktreeName : picks.worktree,
      } }, activeServer);
      updateDraft({ text: "" });
      setNotice("Saved as draft");
    } catch (err) { setError(String(err)); }
  }

  async function setPref(name: string, value: string) {
    try {
      await invoke("set_island_pref", { name, value });
      setPrefs(saved => ({ ...saved, [name]: value }));
    } catch (err) { setError(String(err)); }
  }

  const asks = store.asks.filter(ask => !row || rowKey(ask.server, ask.event.sessionId) === selected);
  const attention = new Set([...store.asks.map(ask => rowKey(ask.server, ask.event.sessionId)), ...store.rows.filter(row => pendingSecrets.has(row.sessionId) || store.secrets.includes(row.sessionId)).map(row => rowKey(row.server, row.sessionId))]);
  const rows = [...store.rows].filter(row => !query || `${row.title} ${row.cwd}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
    .sort((a, b) => Number(attention.has(rowKey(b.server, b.sessionId))) - Number(attention.has(rowKey(a.server, a.sessionId))) || b.modified.localeCompare(a.modified));
  const model = models.find(model => model.id === picks.model);
  const capture = decodeCapture(prefs["island.captureKey"] ?? "19 4608");

  return <main className="windows-island" onKeyDown={event => {
    if (event.key === "Escape") { event.preventDefault(); void hide(); }
    if (event.ctrlKey && event.key.toLowerCase() === "s") { event.preventDefault(); void saveDraft(); }
    if (event.ctrlKey && event.key.toLowerCase() === "n" && !recording) { event.preventDefault(); setSelected(""); text.current?.focus(); }
  }}>
    <header className="island-header" data-tauri-drag-region="deep">
      <strong>Carbon Island</strong><span className="island-header-space" />
      <Button label="Capture screen" chord={capture ? captureCaps(capture).join(" ") : undefined} disabled={transcribing || sending} onClick={() => void captureScreen()}>Capture</Button>
      <Button label="Hide Island" chord="Esc" onClick={() => void hide()}>×</Button>
    </header>
    <section className="island-navigation">
      <div className="island-row">
        <select aria-label="Server" value={server} disabled={recording || sending || transcribing} onChange={event => { setServer(event.target.value); setSelected(""); }}>
          <option value={LOCAL}>This PC</option>{servers.map(server => <option key={server.id} value={server.id} disabled={server.status !== "connected"}>{server.name}{server.status !== "connected" ? " (offline)" : ""}</option>)}
        </select>
        <Button label="New session" chord="Ctrl N" disabled={recording || sending || transcribing} onClick={() => setSelected("")}>New</Button>
        <Button label="Show transcript" aria-pressed={prefs["island.transcript"] !== "hidden"} onClick={() => void setPref("island.transcript", prefs["island.transcript"] === "hidden" ? "shown" : "hidden")}>Transcript</Button>
      </div>
      {recording && <p className="island-notice">Hold Shift and draw on any screen to attach what you mean.</p>}
      <input aria-label="Search sessions" placeholder="Find a session…" value={query} onChange={event => setQuery(event.target.value)} />
      {prefs["island.captureTaken"] && <p className="island-notice">The capture shortcut is used by another app. Choose another in Carbon Settings → Island.</p>}
      {!!attention.size && <button className="island-attention" disabled={recording || transcribing || sending} onClick={() => {
        const next = store.rows.find(row => attention.has(rowKey(row.server, row.sessionId)));
        if (next) { setSelected(rowKey(next.server, next.sessionId)); setServer(next.server); }
      }}>{attention.size} {attention.size === 1 ? "session needs" : "sessions need"} your attention</button>}
      <select aria-label="Session" value={selected} disabled={recording || sending || transcribing} onChange={event => {
        setSelected(event.target.value);
        const next = store.rows.find(row => rowKey(row.server, row.sessionId) === event.target.value);
        if (next) setServer(next.server);
      }}>
        <option value="">New session</option>
        {rows.map(row => <option key={rowKey(row.server, row.sessionId)} value={rowKey(row.server, row.sessionId)}>
          {attention.has(rowKey(row.server, row.sessionId)) ? "● " : row.status === "in_progress" ? "◌ " : ""}{row.title || "Untitled"}{row.server !== LOCAL ? ` · ${servers.find(server => server.id === row.server)?.name ?? row.server}` : ""}
        </option>)}
      </select>
      {!row && <div className="island-picks">
        <select aria-label="Project" value={picks.project} onChange={event => setPicks(saved => ({ ...saved, project: event.target.value }))}>
          {!projects.length && <option value="">Add a project in Carbon</option>}{projects.map(project => <option key={project.path} value={project.path}>{project.name}</option>)}
        </select>
        <select aria-label="Agent" value={picks.harness} onChange={event => setPicks(saved => ({ ...saved, harness: event.target.value as Harness }))}>
          {agents.map(agent => <option key={agent.harness} value={agent.harness}>{agent.label}</option>)}
        </select>
        <select aria-label="Model" value={picks.model} onChange={event => {
          const model = models.find(model => model.id === event.target.value);
          setPicks(saved => ({ ...saved, model: event.target.value, effort: model?.defaultEffort ?? null }));
        }}>{models.map(model => <option key={model.id} value={model.id}>{model.label}</option>)}</select>
        {!!model?.efforts.length && <select aria-label="Effort" value={picks.effort ?? ""} onChange={event => setPicks(saved => ({ ...saved, effort: event.target.value as Effort }))}>
          {model.efforts.map(effort => <option key={effort} value={effort}>{effort}</option>)}
        </select>}
        <select aria-label="Permissions" value={picks.permissionMode} onChange={event => setPicks(saved => ({ ...saved, permissionMode: event.target.value as ApprovalPolicy }))}>
          <option value="manual">Ask me</option><option value="auto">Auto</option><option value="plan">Plan</option><option value="bypassPermissions">Skip approvals</option>
        </select>
        <label><input type="checkbox" checked={picks.worktree} onChange={event => setPicks(saved => ({ ...saved, worktree: event.target.checked }))} /> Worktree</label>
        <label><input type="checkbox" checked={picks.fast} onChange={event => setPicks(saved => ({ ...saved, fast: event.target.checked }))} /> Fast</label>
      </div>}
    </section>
    <div className="island-content">
      {(error || store.error) && <div className="island-error" role="alert">{error || store.error}{audioPath && <button onClick={() => void retryDictation()} disabled={transcribing}>Retry dictation</button>}</div>}
      {notice && <p className="island-notice" role="status">{notice}</p>}
      {row && prefs["island.transcript"] !== "hidden" && <section className="island-transcript" aria-label="Transcript">
        {store.olderBefore !== null && <button onClick={() => void older(row).catch(err => setError(String(err)))}>Load earlier messages</button>}
        {store.events.map(event => {
          const part = transcriptText(event);
          if (!part) return null;
          return <article key={event.id} className={event.payload.type === "user_message" ? "island-user" : ""}><small>{part.label}</small>
            {event.payload.type === "assistant_text" || event.payload.type === "user_message" ? <Markdown>{part.text}</Markdown> : <details><summary>{part.text.slice(0, 100) || part.label}</summary><pre>{part.text}</pre></details>}
          </article>;
        })}
        {store.preview && <article><small>Carbon</small><p className="island-preview">{store.preview}</p></article>}
      </section>}
      {asks.map(ask => <section key={askKey(ask)} className="island-approval">
        <button className="island-session-link" onClick={() => { setSelected(rowKey(ask.server, ask.event.sessionId)); setServer(ask.server); }}>
          {store.rows.find(row => row.server === ask.server && row.sessionId === ask.event.sessionId)?.title || "Session needs attention"}
        </button>
        {ask.event.payload.type === "permission_requested" && <PermissionRequest
          description={ask.event.payload.description ?? ask.event.payload.title ?? ask.event.payload.displayName ?? ask.event.payload.toolName}
          argument={JSON.stringify(ask.event.payload.input, null, 2)} options={ask.event.payload.options}
          onRespond={optionId => respond(ask, "respond_permission", { optionId })} />}
        {ask.event.payload.type === "questions_asked" && <QuestionRequest requestId={askKey(ask)} questions={ask.event.payload.questions}
          onAnswer={answers => respond(ask, "answer_questions", { answers })} />}
      </section>)}
      {row && <SecretRequests sessionId={row.sessionId} active />}
      {!row && !asks.length && <p className="island-empty">Start a session, dictate a thought, or capture something on screen.</p>}
    </div>
    <footer className="island-composer">
      <textarea ref={text} aria-label="Message" placeholder={row ? "Message this session…" : "What would you like to do?"} value={draft.text}
        disabled={sending} onChange={event => updateDraft({ text: event.target.value })}
        onPaste={event => {
          event.preventDefault();
          const pasted = event.clipboardData.getData("text/plain");
          const element = event.currentTarget;
          const target = key;
          const before = element.value;
          const from = element.selectionStart;
          const to = element.selectionEnd;
          void invoke<string[]>("paste_attachments").catch(() => []).then(paths => {
            if (paths.length) {
              setDrafts(saved => { const draft = saved[target] ?? EMPTY; return { ...saved, [target]: { ...draft, paths: [...new Set([...draft.paths, ...paths])] } }; });
            } else if (pasted) {
              setDrafts(saved => {
                const draft = saved[target] ?? EMPTY;
                return { ...saved, [target]: { ...draft, text: draft.text === before ? `${before.slice(0, from)}${pasted}${before.slice(to)}` : `${draft.text}${pasted}` } };
              });
              requestAnimationFrame(() => { if (current.current.key === target) element.setSelectionRange(from + pasted.length, from + pasted.length); });
            }
          });
        }}
        onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(event.ctrlKey ? "queue" : "steer"); } }} />
      {!!draft.paths.length && <ul className="island-attachments">{draft.paths.map(path => <li key={path}>
        <span>{path.split(/[\\/]/).at(-1)}</span><button aria-label={`Remove ${path}`} disabled={sending} onClick={() => updateDraft({ paths: draft.paths.filter(item => item !== path) })}>×</button>
      </li>)}</ul>}
      <div className="island-row">
        <Button label={recording ? "Stop dictation" : "Start dictation"} aria-pressed={recording} disabled={sending || transcribing} onClick={() => void dictate()}>
          {recording ? "Stop mic" : transcribing ? "Transcribing…" : "Dictate"}
        </Button>
        {recording && <meter min={0} max={1} value={level} aria-label="Microphone level" />}
        <Button label="Attach files" disabled={sending} onClick={() => {
          void open({ multiple: true, title: "Attach files" }).then(paths => { if (paths) addPaths(Array.isArray(paths) ? paths : [paths]); }).catch(err => setError(String(err)));
        }}>Attach</Button>
        <Button label="Save as draft" chord="Ctrl S" disabled={sending || recording || transcribing} onClick={() => void saveDraft()}>Save</Button>
        <span className="island-header-space" />
        {row?.status === "in_progress" && <Button label="Stop session" onClick={() => { void invoke("interrupt_session", { sessionId: row.sessionId }, row.server).catch(err => setError(String(err))); }}>Stop</Button>}
        <Button label={row?.status === "in_progress" ? "Steer session" : "Send message"} chord="Enter" className="island-primary" disabled={sending || recording || transcribing || (!draft.text.trim() && !draft.paths.length)} onClick={() => void send()}>{sending ? "Sending…" : "Send"}</Button>
      </div>
      <div className="island-row island-bottom">
        <button onClick={() => void setPref("island.placement", prefs["island.placement"] === "notch" ? "bottom" : "notch")}>{prefs["island.placement"] === "notch" ? "Top of screen" : "Bottom of screen"}</button>
        <button onClick={() => void setPref("island.mode", prefs["island.mode"] === "compact" ? "expanded" : "compact")}>{prefs["island.mode"] === "compact" ? "Expand" : "Compact"}</button>
        {row && <button onClick={() => { void invoke("show_session", { sessionId: row.sessionId }, row.server).catch(err => setError(String(err))); }}>Open in Carbon</button>}
      </div>
    </footer>
  </main>;
}
