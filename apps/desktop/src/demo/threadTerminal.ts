import type { SessionIndexItem } from "@/types/events";
import type { Workspace } from "./threadWorkspace";

type Shell = { id: string; number: number; input: string; output: string; wake?: () => void };
const shells = new Map<string, Shell[]>();

function result(command: string, repo: Workspace, item: SessionIndexItem) {
  if (repo.commands.has(command)) return repo.commands.get(command);
  if (command.startsWith("cat ")) return repo.files.get(command.slice(4)) ?? "File not in this demo";
  switch (command) {
    case "": return "";
    case "pwd": return item.cwd;
    case "ls": return [...repo.files.keys()].join("\n");
    case "git status":
    case "git status --short":
      return [`On branch ${item.branch}`, ...repo.changes.map(f => " M " + f.path)].join("\n");
    case "git diff": return [...repo.versions].map(([name, f]) => `${name}\n-${f.oldText}\n+${f.newText}`).join("\n");
    case "pnpm test": return [...repo.commands].filter(([cmd]) => cmd.includes("test")).map(([, text]) => text).join("\n") || "Tests passed";
    case "pnpm dev": return "Preview available in the Browser tool";
    case "help": return "pwd    ls    cat <file>    git status    git diff    pnpm test    clear";
    default: return "Simulated shell. Type help to see available commands.";
  }
}

export async function terminalCommand(cmd: string, args: Record<string, unknown>, item: SessionIndexItem, repo: Workspace) {
  const { sessionId } = item;
  const tabs = shells.get(sessionId) ?? [];
  const id = String(args.id);
  const prompt = `\x1b[36m${item.projectPath.split("/").at(-1)}\x1b[0m \x1b[90m${item.branch}\x1b[0m $ `;
  if (cmd === "terminal_open") {
    if (!tabs.length || args.additional) {
      tabs.push({ id, number: (tabs.at(-1)?.number ?? 0) + 1, input: "",
        output: "Carbon demo shell  ·  Type help for commands\r\n\r\n" + prompt + "git status\r\n" +
          result("git status", repo, item)!.replaceAll("\n", "\r\n") + "\r\n" + prompt });
      shells.set(sessionId, tabs);
    }
    return tabs.map(({ id, number }) => ({ id, number }));
  }
  const shell = tabs.find(t => t.id === id);
  if (!shell) return null;
  if (cmd === "terminal_close") {
    tabs.splice(tabs.indexOf(shell), 1);
    shell.wake?.();
  }
  if (cmd === "terminal_write") {
    for (const c of String(args.data)) {
      if (c === "\r" || c === "\n" || c === "\x03") {
        const command = c === "\x03" ? "" : shell.input.trim();
        const text = result(command, repo, item);
        shell.output += command === "clear" ? "\x1b[2J\x1b[H" : "\r\n" + (text ? text.replaceAll("\n", "\r\n") + "\r\n" : "");
        shell.output += prompt;
        shell.input = "";
      } else if (c === "\x7f" || c === "\b") {
        if (shell.input) shell.output += "\b \b";
        shell.input = shell.input.slice(0, -1);
      } else if (c >= " ") {
        shell.input += c;
        shell.output += c;
      }
    }
    shell.wake?.();
  }
  if (cmd === "terminal_read") {
    const start = Number(args.offset);
    if (args.wait && start === new TextEncoder().encode(shell.output).length) {
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, 1500);
        shell.wake = () => { clearTimeout(timer); resolve(); };
      });
    }
    const bytes = new TextEncoder().encode(shell.output);
    const data = btoa(String.fromCharCode(...bytes.subarray(start, start + 32768)));
    return { start, data, end: bytes.length, exited: !tabs.includes(shell) };
  }
  return null;
}
