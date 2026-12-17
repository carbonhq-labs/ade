import { useWorkspacePreview } from "@/components/WorkspacePreview";
import { Fragment, useEffect, useRef, useState } from "react";
import {
  GitPullRequest, Activity, CircleUser, ListChecks, Bell, Building2, ChartColumn, Cloud, CreditCard, FolderGit2, Users, Blocks, Boxes, Info, Cpu, Keyboard, KeyRound, Layers, MessageSquareText,
  Mic, Newspaper, Paintbrush, Plug, Search, Server, X,
} from "lucide-react";

import { useRovingGroup } from "@/components/ThemeSwatches";
import { useFeatureFlags } from "@/hooks/useFeatureFlags";
import { useChromium } from "@/lib/browser";
import { DIGIT_CHORDS } from "@/lib/digitChords";
import { FONT_SLOTS } from "@/lib/fontSize";
import { BUILTIN_HANDOFF } from "@/lib/handoff";
import { managedCloud, useCloudAccount, useCloudPlan } from "@/lib/workspaceCloud";
import { useServers } from "@/lib/servers";
import { SHORTCUTS, SHORTCUT_GROUPS } from "@/lib/shortcuts";

export const SETTINGS_TABS = [
  { id: "cloudAccount", label: "My account", Icon: CircleUser, group: "", rows: ["Display name", "Plans and workspaces", "Password", "Sessions"] },
  { id: "appearance", label: "Personalization", Icon: Paintbrush, group: "",
    rows: ["Appearance", "Theme", "Mode", "Typography", "Main font", ...FONT_SLOTS.map(s => s.label), "Zoom", "Workspace", "Auto-hide side tabs outside Chat", "Issue details position", "Sounds", "Sidebar pages"] },
  { id: "spaces", label: "Profiles", Icon: Layers, group: "", rows: ["Project profiles", "New profile", "Projects"] },
  { id: "composer", label: "Composer", Icon: MessageSquareText, group: "", rows: ["During a turn", "Enter", "Alt / Option + Enter", "Quick actions", ...BUILTIN_HANDOFF.map(b => b.label), "Add button"] },
  { id: "notifications", label: "Notifications", Icon: Bell, group: "", rows: ["Desktop notifications", "Task titles", "In-app alerts", "Task sound", "Custom sound", "Task finished", "Needs input", "Local tasks", "Remote tasks"] },
  { id: "shortcuts", label: "Shortcuts", Icon: Keyboard, group: "", rows: ["Search shortcuts"] },
  { id: "transcription", label: "Transcription", Icon: Mic, group: "", rows: ["Model", "Input", "Microphone", "Mute while recording"] },
  { id: "accounts", label: "Accounts", Icon: KeyRound, group: "Agents & tools", rows: ["Count Claude Code and Codex runs outside Carbon", "GitHub"] },
  { id: "agents", label: "Agents", Icon: Cpu, group: "Agents & tools", rows: ["Filter agents", "Add agent"] },
  { id: "mcp", label: "MCP", Icon: Plug, group: "Agents & tools", rows: ["Add server"] },
  { id: "skills", label: "Skills", Icon: Boxes, group: "Agents & tools", rows: ["Import", "New skill"] },
  { id: "servers", label: "Servers", Icon: Server, group: "Connections", rows: ["Add server", "Remote access"] },
  { id: "integrations", label: "Integrations", Icon: Blocks, group: "Connections", rows: ["Applications", "Open files with", "Browser", "Connections", "Issue tracker", "Carbon Board", "Paper", "Slack"] },
  { id: "workspace", label: "General", Icon: Building2, group: "Workspace", rows: ["Workspace name", "Workspace ID", "Sharing defaults"] },
  { id: "workspaceMembers", label: "Members", Icon: Users, group: "Workspace", rows: ["Invitations"] },
  { id: "workspaceProjects", label: "Projects", Icon: FolderGit2, group: "Workspace", rows: ["GitHub repository", "Issue sources"] },
  { id: "workspaceMachines", label: "Cloud machines", Icon: Cloud, group: "Workspace", rows: [] },
  { id: "workspaceReviews", label: "PR reviews", Icon: GitPullRequest, group: "Workspace", rows: ["Automatic reviews", "PR filters", "Review history"] },
  { id: "workspaceIssues", label: "Issues", Icon: ListChecks, group: "Workspace", rows: ["Issue prefix", "Issue states", "Labels"] },
  { id: "workspaceActivity", label: "Activity", Icon: Activity, group: "Workspace", rows: ["Audit log"] },
  { id: "workspaceUsage", label: "Usage", Icon: ChartColumn, group: "Workspace", rows: ["Machine minutes", "Usage breakdown"] },
  { id: "workspaceBilling", label: "Billing", Icon: CreditCard, group: "Workspace", rows: ["Plan"] },
  { id: "changelog", label: "Changelog", Icon: Newspaper, group: "Carbon", rows: [] },
  { id: "about", label: "About", Icon: Info, group: "Carbon", rows: ["Software", "Updates", "Beta updates", "What's new", "Support", "Feedback"] },
] as const;

export type SettingsTab = (typeof SETTINGS_TABS)[number]["id"];

export function useVisibleSettingsTabs() {
  const preview = useWorkspacePreview();
  const { w } = useCloudAccount();
  return SETTINGS_TABS.filter(page => {
    if (preview && page.id === "workspace") return true;
    if (page.id === "cloudAccount") return managedCloud;
    if (page.id === "workspaceActivity") return !!(w?.plan && w.admin);
    return page.group !== "Workspace" || (w && (w.plan || page.id === "workspace" || page.id === "workspaceBilling"));
  });
}

type PickResult = (tab: SettingsTab, row?: string) => void;

function Results({ query, onPick, hasTracker }: { query: string; onPick: PickResult; hasTracker: boolean }) {
  const preview = useWorkspacePreview();
  const { pagesEnabled } = useFeatureFlags();
  const servers = useServers();
  const chromium = useChromium();
  const hasPlan = useCloudPlan();
  const terms = query.toLowerCase().split(/\s+/);
  const matches = (text: string) => terms.every(term => text.toLowerCase().includes(term));
  const { w, overview } = useCloudAccount();
  const results = useVisibleSettingsTabs().flatMap(page => {
    const rows: string[] = page.id === "cloudAccount" && !overview ? ["Sign in"] : page.rows.filter(row =>
      (row !== "Issue tracker" || hasTracker) && (row !== "Browser" || chromium) &&
      !(page.id === "cloudAccount" && (overview?.sandbox || overview?.hosted) && (row === "Password" || row === "Sessions"))
    );
    if (page.id === "workspace") {
      if (overview?.apiAccess && !overview.preview) rows.push("API keys");
      rows.push(w?.owner ? "Delete workspace" : "Leave workspace");
      if (!w?.plan) rows.splice(rows.indexOf("Sharing defaults"), 1);
    }
    if (page.id === "workspaceMembers" && !(w?.admin || w?.owner)) rows.length = 0;
    if (page.id === "accounts" && hasPlan) rows.push("Your connections");
    if (page.id === "servers" && servers.length) {
      rows.push("Connection", "Release", "Release channel");
      if (servers.some(server => !server.id.startsWith("cloud-"))) rows.push("Wake command");
    }
    if (page.id === "shortcuts") {
      rows.push(...SHORTCUT_GROUPS);
      for (const { id, label } of SHORTCUTS) {
        if (preview?.demo && id === "crew.toggle") continue;
        if (pagesEnabled || (id !== "spaces.open" && id !== "page.new")) rows.push(label);
      }
      rows.push(...DIGIT_CHORDS.map(c => c.label));
    }
    const match = matches(page.group === "Workspace" ? page.group + " " + page.label : page.label);
    const hits = [...new Set(rows)].filter(row => matches(row) || (!match && matches(page.label + " " + row)));
    return match || hits.length ? [{ page, hits, match }] : [];
  });
  results.sort((a, b) => Number(b.match) - Number(a.match));

  return (
    <nav aria-label="Settings search results" className="flex flex-col gap-3">
      {!results.length && <p role="status" className="px-2 py-3 text-ui text-muted-foreground">No matching settings</p>}
      {results.map(({ page: { id, label, Icon }, hits, match }) => (
        <div key={id}>
          {match ? (
            <button type="button" className="settings-link" onClick={() => onPick(id)}><Icon />{label}</button>
          ) : (
            <div className="settings-result-heading"><Icon />{label}</div>
          )}
          {hits.map(row => (
            <button key={row} type="button" className="settings-link settings-result" onClick={() => onPick(id, row)}>
              {row}
            </button>
          ))}
        </div>
      ))}
    </nav>
  );
}

export default function SettingsNavigation({ tab, onTabChange, onResult, panelId, focusOnMount, hasTracker }: {
  tab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  onResult: PickResult;
  panelId: string;
  focusOnMount: boolean;
  hasTracker: boolean;
}) {
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const tabs = useVisibleSettingsTabs();
  const index = tabs.findIndex(t => t.id === tab);
  const { w } = useCloudAccount();
  useEffect(() => {
    if (index < 0) onTabChange(w ? "workspace" : "appearance");
  }, [index, onTabChange, w]);
  const { refs, onKeyDown } = useRovingGroup(tabs.length, index, next => onTabChange(tabs[next].id));
  const search = query.trim();

  useEffect(() => { if (focusOnMount) refs.current[index]?.focus(); }, []);
  useEffect(() => { setQuery(""); }, [tab]);
  useEffect(() => {
    if (!search) refs.current[index]?.scrollIntoView({ block: "nearest" });
  }, [index, search]);

  function handleKey(event: React.KeyboardEvent) {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === "Escape" && query) {
      event.preventDefault();
      setQuery("");
      input.current?.focus();
      return;
    }
    if (!search || !["Enter", "ArrowDown", "ArrowUp"].includes(event.key)) return;
    const buttons = Array.from(list.current!.querySelectorAll<HTMLButtonElement>("nav button"));
    if (event.key === "Enter" && event.target === input.current) {
      event.preventDefault();
      buttons[0]?.click();
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const position = buttons.indexOf(event.target as HTMLButtonElement);
      const next = position + (event.key === "ArrowDown" ? 1 : -1);
      (position < 0 && event.key === "ArrowUp" ? buttons.at(-1) : buttons[next] ?? input.current)?.focus();
    }
  }

  return (
    <aside className="settings-nav" aria-label="Settings navigation" onKeyDown={handleKey}>
      <div className="settings-search">
        <Search aria-hidden />
        <input ref={input} aria-label="Search settings" placeholder="Search settings" value={query} spellCheck={false}
          onChange={event => { setQuery(event.target.value); list.current!.scrollTop = 0; }} />
        {query && <button type="button" aria-label="Clear search" onClick={() => { setQuery(""); input.current?.focus(); }}><X /></button>}
      </div>
      <div ref={list} className="min-h-0 flex-1 overflow-y-auto p-2">
        {search && <Results query={search} hasTracker={hasTracker} onPick={(page, row) => {
          setQuery("");
          onResult(page, row);
        }} />}
        <div hidden={!!search} role="tablist" aria-label="Settings" aria-orientation="vertical" onKeyDown={onKeyDown}>
          {tabs.map(({ id, label, Icon, group }, i) => (
            <Fragment key={id}>
              {group && group !== tabs[i - 1]?.group && <div aria-hidden className="settings-nav-heading">{group}</div>}
              <button type="button" role="tab" ref={el => { refs.current[i] = el; }}
                id={`${panelId}-${id}`} aria-selected={tab === id} aria-controls={`${panelId}-panel`}
                tabIndex={tab === id ? 0 : -1} onClick={() => onTabChange(id)} className="settings-link">
                <Icon />{label}
              </button>
            </Fragment>
          ))}
        </div>
      </div>
    </aside>
  );
}
