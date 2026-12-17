import { useState } from "react";
import { Download, ExternalLink, FileText, LoaderCircle } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { pushNotice } from "@/hooks/useNotices";
import { formatBytes } from "@/lib/format";
import type { DemoNotice } from "./remoteToasts";
import { handoff } from "./handoff";
import { downloadFile } from "./threadDownload";
import archive from "./forge-preview.zip?url&inline";

const report = `# Forge preview verification

Pull request ade#${handoff.number} · Commit ${handoff.head}
Branch ${handoff.branch}

## Access checks

- The owner invited Sam to the Forge welcome screen.
- Sam opened the preview and posted a reply.
- The owner received the reply and revoked the invitation.
- Sam could no longer open the link.
- The owner retained access.

## Results at the time of verification

All 161 Cloud tests passed. TypeScript passed. The desktop build was pending.

This is a Carbon demo. No production services were used.
`;
const files = {
  archive: {
    title: "Forge preview files",
    file: new File([Uint8Array.from(atob(archive.split(",")[1]), c => c.charCodeAt(0))], "forge-preview.zip", { type: "application/zip" }),
    description: "README.md\npreview.ts\nsessions.json\nwelcome.svg",
  },
  report: {
    title: "Preview verification",
    file: new File([report], "forge-verification.md", { type: "text/markdown" }),
    description: report,
  },
};

function ZipIcon() {
  return <svg aria-hidden width="16" height="16" viewBox="0 0 16 16" fill="currentColor" className="text-orange-400">
    <path opacity=".55" d="M1 5V4a2 2 0 0 1 2-2h3l2 1.5h5A2 2 0 0 1 15 5z" />
    <path fillRule="evenodd" d="M1 6h14v6a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2zM1 9h7v-.5h3a1.5 1.5 0 0 1 0 3H8v-1H1z" />
    <path d="M2 9h1v1H2zm2 0h1v1H4zm2 0h1v1H6z" />
    <circle cx="11" cy="10" r=".6" />
  </svg>;
}

export function ThreadFile({ kind, sessionId }: { kind: keyof typeof files; sessionId: string }) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const { title, file, description } = files[kind];
  const noticeId = sessionId + "/" + file.name;
  const meta = formatBytes(file.size) + " · " + file.name.split(".").at(-1)!.toUpperCase();
  async function save() {
    if (saving) return;
    setSaving(true);
    try {
      const result = await downloadFile(file);
      if (result) {
        const notice: DemoNotice = { ...result, kind: "completed", sessionId: noticeId, action: "View file", onTake: () => setOpen(true) };
        pushNotice(notice);
        setOpen(false);
      }
    } catch {
      const notice: DemoNotice = { sessionId: noticeId, kind: "completed", symbol: "warning", label: "Download failed",
        subject: file.name, action: "Try again", onTake: save };
      pushNotice(notice);
    } finally {
      setSaving(false);
    }
  }
  return <div className="group/file relative flex h-12 w-60 max-w-full items-center rounded-lg border border-foreground/10 bg-foreground/5 p-[5px] shadow-sm">
    <button type="button" aria-label={"Preview " + file.name} onClick={() => setOpen(true)}
      className="flex min-w-0 flex-1 items-center gap-2 text-left group-hover/file:pr-[52px] group-focus-within/file:pr-[52px] [@media(hover:none)]:pr-[52px]">
      <span className="grid size-9 shrink-0 place-items-center rounded-md bg-foreground/8">
        {kind === "archive" ? <ZipIcon /> : <FileText size={16} className="text-blue-400" />}
      </span>
      <span className="min-w-0">
        <span className="block truncate font-medium">{title}</span>
        <span className="block text-[11px] leading-4 text-muted-foreground">{meta}</span>
      </span>
    </button>
    <div className="absolute right-1 flex opacity-0 group-hover/file:opacity-100 group-focus-within/file:opacity-100 [@media(hover:none)]:opacity-100">
      <Tooltip><TooltipTrigger asChild>
        <button type="button" aria-label={"Download " + file.name} disabled={saving} onClick={save}
          className="grid size-6 place-items-center rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground">
          {saving ? <LoaderCircle size={13} className="animate-spin" /> : <Download size={13} />}
        </button>
      </TooltipTrigger><TooltipContent>Download {file.name}</TooltipContent></Tooltip>
      <Tooltip><TooltipTrigger asChild>
        <button type="button" aria-label={"Open " + file.name} onClick={() => setOpen(true)}
          className="grid size-6 place-items-center rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground">
          <ExternalLink size={13} />
        </button>
      </TooltipTrigger><TooltipContent>Open {file.name}</TooltipContent></Tooltip>
    </div>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent aria-describedby={undefined} className="rounded-2xl">
        <DialogTitle>{file.name}</DialogTitle>
        <pre className="max-h-[55vh] overflow-auto rounded-lg bg-foreground/5 p-3 text-xs leading-5 whitespace-pre-wrap">{description}</pre>
        <div className="flex items-center justify-between text-xs">
          <span className="text-muted-foreground">{meta}</span>
          <button type="button" disabled={saving} onClick={save} className="flex h-7 items-center gap-2 rounded-full bg-foreground px-3 text-background shadow-sm">
            <Download size={13} />Download
          </button>
        </div>
      </DialogContent>
    </Dialog>
  </div>;
}
