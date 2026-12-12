import { emit } from "@tauri-apps/api/event";
import { mockIPC } from "@tauri-apps/api/mocks";
import { createRoot } from "react-dom/client";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import { useBoardFeed, useBoardOverview } from "@/hooks/useBoard";
import type { BoardFeed, BoardOverview, BoardPost } from "@/lib/board/types";
import { LOCAL } from "@/lib/transport";
import "../App.css";

const channel = "www/production";
const posts: BoardPost[] = [];
let reads = 0;

mockIPC((command, args) => {
  if (command !== "server_invoke" || !args || !("cmd" in args)) return;
  if (args.cmd === "board_overview") {
    return {
      state: "on",
      channels: [{ path: channel, shared: false, readers: [], unread: posts.length, followers: [] }],
      counts: { inbox: posts.length, threads: 0, mentions: 0, tasks: 0 },
    } satisfies BoardOverview;
  }
  if (args.cmd === "board_feed") {
    reads += 1;
    return { posts: [...posts] } satisfies BoardFeed;
  }
  throw new Error("Unrecognized Board demo command.");
}, { shouldMockEvents: true });

function addPost() {
  posts.push({
    id: String(posts.length + 1),
    channel,
    text: `Release note ${posts.length + 1}`,
    author: { kind: "carbon", id: "carbon", name: "Carbon" },
    createdAt: new Date().toISOString(),
    labels: {},
    replyCount: 0,
    replyAuthors: [],
    unread: true,
    reactions: [],
    links: [],
  });
}

function relay(event: string, payload: unknown) {
  return emit("server_event", { server: LOCAL, event, payload });
}

function BoardDataDemo() {
  const overview = useBoardOverview();
  const feed = useBoardFeed(channel);
  return (
    <main className="mx-auto max-w-2xl space-y-4 p-6">
      <DemoThemeBar />
      <h1 className="text-lg font-semibold">#{channel}</h1>
      <p className="text-muted-foreground" aria-live="polite">
        {overview.data?.counts.inbox ?? 0} unread · {reads} feed reads
      </p>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => {
          addPost();
          const payload = { channels: [channel] };
          void Promise.all([relay("board_changed", payload), relay("board_changed", payload)]);
        }}>Post and emit twice</Button>
        <Button variant="outline" onClick={() => {
          addPost();
          void relay("live_state", {});
        }}>Post while offline and reconnect</Button>
      </div>
      {(overview.error || feed.error) && <p role="alert">{overview.error || feed.error}</p>}
      <ul className="divide-y rounded-xl border bg-card px-4" aria-label="Channel posts">
        {feed.data?.posts.map(post => (
          <li key={post.id} className="py-3">
            <span className="mr-3 font-medium">{post.author.name}</span>
            {post.text}
          </li>
        ))}
      </ul>
    </main>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<TooltipProvider><BoardDataDemo /></TooltipProvider>);
