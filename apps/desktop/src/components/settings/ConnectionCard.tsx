import { useState, type FormEvent, type ReactNode } from "react";
import { ChevronLeft } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ExternalLinkOutline18 } from "@/components/icons/nucleo";
import { Button } from "@/components/ui/button";
import { DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cloudProviders, type CloudProvider } from "@/lib/cloudAccounts";
import CommandChip from "./CommandChip";

export type ConnectionProps = { back: () => void; cancel: () => void; done: (target?: string) => void };

export const drawer = "top-0 right-0 left-auto h-full max-w-[40rem] translate-x-0 translate-y-0 overflow-y-auto rounded-none border-y-0 border-r-0 bg-background text-ui data-open:zoom-in-100 data-open:slide-in-from-right-4";

export function ConnectionCommand({ command, machine = "your computer", children }: {
  command: string;
  machine?: string;
  children?: ReactNode;
}) {
  return (
    <>
      <span className="text-right leading-7 text-muted-foreground" aria-hidden>1.</span>
      <div className="grid min-w-0 gap-1.5">
        <div className="flex min-h-7 flex-wrap items-center gap-2">
          <span className="mr-auto">Run this on {machine}</span>
          {children}
        </div>
        <CommandChip command={command}
          className="h-auto min-h-8 bg-input/15 py-0.5 pl-2.5 [&_code]:whitespace-normal [&_code]:break-words [&_code]:font-sans [&_code]:text-ui" />
      </div>
    </>
  );
}

export function ConnectionCard({ id, back, cancel, description, busy, error, children, onSubmit, action, disabled }: {
  id: CloudProvider;
  back: () => void;
  cancel: () => void;
  description: string;
  busy: boolean;
  error: string;
  children: ReactNode;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  action: string;
  disabled?: boolean;
}) {
  const [helpFailed, setHelpFailed] = useState(false);
  return (
    <DialogContent dismissible={!busy} showClose={!busy}
      className={`${drawer} grid-rows-[auto_1fr] gap-0 p-0`}>
      <DialogHeader className="gap-2 px-5 pt-5">
        <div className="flex items-center gap-2.5 pr-6">
          <button type="button" disabled={busy} aria-label="Back to connections" onClick={back}
            className="-ml-1 cursor-pointer rounded-sm text-muted-foreground hover:text-foreground">
            <ChevronLeft className="size-4" />
          </button>
          <DialogTitle className="text-sm">{cloudProviders[id].title}</DialogTitle>
        </div>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      <form onSubmit={onSubmit} autoComplete="off" className="flex min-w-0 flex-col justify-between">
        <div className="grid grid-cols-[1rem_minmax(0,1fr)] gap-x-2 gap-y-3 px-5 pt-4 pb-8">
          {children}
          {(error || helpFailed) && <p role="alert" className="col-start-2 text-destructive">
            {error || "Couldn’t open connection help."}
          </p>}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border px-5 py-4">
          <button type="button" className="mr-auto inline-flex cursor-pointer items-center gap-1 text-[#405bd7] hover:underline dark:text-[#819aff]"
            onClick={() => void openUrl(cloudProviders[id].help).catch(() => setHelpFailed(true))}>
            Connection help <ExternalLinkOutline18 className="size-3" />
          </button>
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={cancel}>Cancel</Button>
          <Button type="submit" size="sm" className="bg-[#435ddd] text-white hover:bg-[#374fc7]" disabled={busy || disabled}>
            {action}
          </Button>
        </div>
      </form>
    </DialogContent>
  );
}
