import { useState } from "react";
import { ArrowUp, LockKeyhole, MessageCircle, ShieldCheck } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { welcomeImage } from "./threadWelcome";

const comment = "Looks good. I can open the preview and leave a reply.";
const scenes = ["Owner", "Sam", "Revoked"] as const;
type Scene = typeof scenes[number];

function Screen({ scene }: { scene: Scene }) {
  return <span className="relative block overflow-hidden rounded-lg bg-[#f7f6f3] text-[#302b28]">
    <img src={welcomeImage} alt="Forge welcome screen" className="block w-full" />
    {scene === "Revoked" ? <span className="absolute inset-0 grid place-content-center justify-items-center gap-[.6em] bg-[#eeedea]">
      <LockKeyhole size="1.6em" />
      <strong>Access revoked</strong>
      <span className="text-[.85em] text-[#746f69]">Ask the owner for a new invitation.</span>
    </span> : <span className="absolute top-[6%] right-[4%] flex items-center gap-[.4em] rounded-full bg-white px-[.8em] py-[.4em] shadow-sm">
      {scene === "Owner" ? <ShieldCheck size="1em" /> : <MessageCircle size="1em" />}
      {scene === "Owner" ? "Shared with Sam" : "Can comment"}
    </span>}
  </span>;
}

export function PreviewResults() {
  const [selected, select] = useState<Scene>();
  return <div className="grid w-full max-w-[510px] grid-cols-[2fr_1fr] gap-1">
    {scenes.map(scene => <button key={scene} aria-label={"Inspect Forge preview · " + scene}
      className="min-w-0 cursor-zoom-in rounded-lg text-[8px] first:row-span-2 first:text-xs hover:brightness-95"
      onClick={() => select(scene)}><Screen scene={scene} /></button>)}
    {selected && <Dialog open onOpenChange={open => !open && select(undefined)}>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>Forge preview · {selected}</DialogTitle>
        <Screen scene={selected} />
        <div className="flex justify-center gap-1">{scenes.map(scene =>
          <button key={scene} aria-pressed={selected === scene} onClick={() => select(scene)}
            className="rounded-full px-3 py-1 text-xs hover:bg-foreground/5 aria-pressed:bg-foreground/10">{scene}</button>)}</div>
      </DialogContent>
    </Dialog>}
  </div>;
}

export function ForgePreview() {
  const [owner, setOwner] = useState(true);
  const [shared, setShared] = useState(false);
  const [messages, setMessages] = useState([{ author: "Sam", text: comment }]);
  const [draft, setDraft] = useState({ Owner: "", Sam: "" });
  const author = owner ? "Owner" : "Sam";
  const allowed = owner || shared;
  return <article className="mx-auto max-w-2xl p-5 text-[13px] text-zinc-900">
    <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
      <h1 className="flex items-center gap-2 font-medium"><LockKeyhole size={14} />Private preview</h1>
      <div className="flex rounded-full bg-zinc-100 p-1">
        {(["Owner", "Sam"] as const).map(role => <button key={role} aria-pressed={author === role}
          className="rounded-full px-3 py-1 text-xs aria-pressed:bg-white aria-pressed:shadow-sm" onClick={() => setOwner(role === "Owner")}>{role}</button>)}
      </div>
    </header>
    {owner && !shared ? <img src={welcomeImage} alt="Forge welcome screen" className="w-full rounded-xl" /> :
      <Screen scene={owner ? "Owner" : shared ? "Sam" : "Revoked"} />}
    {owner && <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-100 py-4">
      <span className="text-zinc-500" role="status">{shared ? "Sam can view and comment" : "Only you have access"}</span>
      <button className="rounded-full bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-700"
        onClick={() => setShared(!shared)}>{shared ? "Revoke access" : "Invite Sam"}</button>
    </div>}
    {allowed && <>
      <div className="space-y-3 py-5">{messages.map((m, i) =>
        <p key={i} className="break-words"><strong className="mr-2 font-medium">{m.author}</strong>{m.text}</p>)}</div>
      <form className="flex items-center rounded-full border border-zinc-200 p-1.5 pl-4 shadow-sm" onSubmit={event => {
        event.preventDefault();
        const text = draft[author].trim();
        if (!text) return;
        setMessages([...messages, { author, text }]);
        setDraft({ ...draft, [author]: "" });
      }}>
        <input className="min-w-0 flex-1 outline-none" value={draft[author]} placeholder={"Reply as " + author}
          onChange={e => setDraft({ ...draft, [author]: e.target.value })} />
        <button aria-label="Send reply" disabled={!draft[author].trim()} className="grid size-7 place-items-center rounded-full bg-zinc-900 text-white disabled:opacity-30"><ArrowUp size={15} /></button>
      </form>
    </>}
  </article>;
}
