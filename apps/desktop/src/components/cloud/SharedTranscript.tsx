import { useEffect, useState, type ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { request, type Chat, type Transcript } from "@/lib/workspaceCloud";

export function SharedTranscript({ workspace, item, close, access }: {
  workspace: string; item: Transcript; close: () => void; access: ReactNode;
}) {
  const [messages, setMessages] = useState<Chat["messages"]>();
  const [error, setError] = useState("");
  useEffect(() => {
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const data = await request<Pick<Chat, "messages">>("transcriptRead", { workspace, id: item.id });
        if (closed) return;
        setMessages(data.messages);
        setError("");
      } catch (e) {
        if (closed) return;
        setMessages(undefined);
        setError((e as Error).message);
      }
      timer = setTimeout(read, 3500);
    }
    void read();
    return () => { closed = true; clearTimeout(timer); };
  }, [workspace, item.id]);
  return <section className="grid gap-3">
    <div className="flex items-center gap-2">
      <Button size="icon-sm" variant="ghost" aria-label="Back" onClick={close}><ArrowLeft /></Button>
      <h2 className="mr-auto truncate font-medium">{item.name}</h2>{access}
    </div>
    <p className="text-muted-foreground">Read-only · Updates while the creator’s Mac is connected</p>
    {error ? <p role="alert">{error}</p> : !messages?.length ? <p>Waiting for messages…</p> :
      messages.map(({ role, text }, index) => role === "output" || role === "tool" ?
        <details key={index}><summary className="cursor-pointer truncate text-muted-foreground">{role === "tool" ? "Tool call" : "Tool output"} · {text.slice(0, 60)}</summary>
          <pre className="mt-1 max-h-80 overflow-auto rounded-xl bg-muted p-3 whitespace-pre-wrap break-all">{text}</pre></details> :
        <div key={index}><h3 className="mb-1 font-medium capitalize">{role}</h3><p className="whitespace-pre-wrap break-words">{text}</p></div>)}
  </section>;
}
