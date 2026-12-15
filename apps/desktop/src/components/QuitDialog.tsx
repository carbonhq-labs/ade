import { useEffect, useRef, useState } from "react";

import { getCurrentWindow } from "@tauri-apps/api/window";
import { IS_WINDOWS_DESKTOP } from "@/lib/platform";
import { invoke, listen } from "@/lib/transport";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

/// Confirms every quit.
///
/// The backend refuses both routes out — the window's close button and its own
/// ⌘Q menu item — and asks here instead, so this dialog is the only thing that
/// can end the process. Cancelling is therefore not "carry on quitting later":
/// the quit has already been dropped by the time this is on screen.
///
/// It asks regardless of what is running. A quit is cheap to confirm and
/// expensive to get wrong, and a dialog that appears only sometimes is one
/// nobody builds a habit around. Sessions live in the background server, so
/// Quit leaves them running and Quit completely stops that server too.
export default function QuitDialog() {
  const [open, setOpen] = useState(false);
  const [stopError, setStopError] = useState("");
  const [stopping, setStopping] = useState(false);
  const quitRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const unlisten = listen("quit_requested", () => setOpen(true));
    return () => void unlisten.then((f) => f());
  }, []);

  // Windows hides the native menu bar, and its Ctrl+Q accelerator never fires
  // from the webview after that. Opening here rather than asking the backend
  // keeps a second press from tripping its quit-without-asking escape hatch.
  useEffect(() => {
    if (!IS_WINDOWS_DESKTOP) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey || e.shiftKey || e.metaKey || e.key.toLowerCase() !== "q") return;
      e.preventDefault();
      setOpen(true);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (stopping) return;
        setStopError("");
        setOpen(next);
        // Tells the backend the question was answered. Left unsent, the next
        // ⌘Q would be read as the second half of an unanswered pair and exit
        // without asking.
        if (!next) void invoke("dismiss_quit");
      }}
    >
      <AlertDialogContent
        // Focus on Quit rather than Radix's Cancel: the dialog confirms every
        // quit, so ⌘Q then ⏎ has to be the whole of the common case.
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          quitRef.current?.focus();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>Quit Carbon?</AlertDialogTitle>
          <AlertDialogDescription>
            {IS_WINDOWS_DESKTOP
              ? "Hide to tray keeps Carbon running in the background. Quit leaves sessions and terminals running. Quit completely stops them."
              : "Sessions and terminals keep running in the background. Quit completely stops local sessions and your terminal tabs."}
          </AlertDialogDescription>
          {stopError && <p role="alert" className="text-sm text-destructive">{stopError}</p>}
        </AlertDialogHeader>
        {/* Stopping every session is the rare choice, so it is a quiet ghost
            across the footer from Cancel and Quit rather than beside them. */}
        <AlertDialogFooter className="sm:justify-between">
          <AlertDialogAction
            variant="ghost"
            className="px-px text-muted-foreground hover:bg-transparent hover:text-destructive dark:hover:bg-transparent"
            disabled={stopping}
            onClick={(event) => {
              event.preventDefault();
              setStopping(true);
              void invoke("confirm_quit", { stopSessions: true }).catch((error) => {
                setStopping(false);
                setStopError(String(error));
              });
            }}
          >
            Quit completely
          </AlertDialogAction>
          <div className="flex gap-2">
            <AlertDialogCancel disabled={stopping}>Cancel</AlertDialogCancel>
            {IS_WINDOWS_DESKTOP && (
              <AlertDialogAction disabled={stopping} variant="ghost" onClick={() => void getCurrentWindow().hide()}>
                Hide to tray
              </AlertDialogAction>
            )}
            <AlertDialogAction disabled={stopping} ref={quitRef} onClick={() => void invoke("confirm_quit", { stopSessions: false })}>
              Quit
            </AlertDialogAction>
          </div>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
