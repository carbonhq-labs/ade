import { AgentIntegrations } from "./settings/AgentIntegrations";
import { InputSettings, NotificationSettings, SidebarSettings } from "@/components/settings/TaskPreferences";
import type { ProfileAppearance, ProfileAppearances } from "@/lib/profileAppearance";
import type { SettingsFocus } from "@/lib/board/context";
import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";

import AppIcon from "@/components/AppIcon";
import LinearIcon from "@/components/LinearIcon";
import type { PanelSide } from "@/components/RightPanel";
import ShortcutKeys from "@/components/ShortcutKeys";
import { AccountSettings as MyAccount } from "./settings/CloudPreferences";
import type { ProjectSetup } from "@/lib/workspaceCloud";
import WorkspaceSettings from "@/components/settings/WorkspaceSettings";
import SettingsNavigation, { SETTINGS_TABS, type SettingsTab } from "@/components/settings/SettingsNavigation";
import "@/components/composer/workspace.css";
import ThemeSwatches, { useRovingGroup } from "@/components/ThemeSwatches";
import ChangelogSettings from "@/components/settings/ChangelogSettings";
import { CancelOrConfirm } from "@/components/settings/InRowConfirm";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuClass,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Kbd } from "@/components/ui/kbd";
import Spinner from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { useIntegrations } from "@/hooks/useIntegrations";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import { SOUNDS_KEY } from "@/lib/soundPref";
import { chordFor, useShortcutOverrides } from "@/hooks/useShortcuts";
import { useTheme } from "@/hooks/useTheme";
import { type ManualCheck, updateFailure } from "@/hooks/useUpdater";
import { downloadChromium, removeChromium, useChromium } from "@/lib/browser";
import { chromiumBusy, chromiumPercent, describeChromium } from "@/lib/chromium";
import {
  cachedApps,
  fileOpenerChoices,
  load,
  OPEN_FILE_KEY,
  pickFileOpener,
} from "@/lib/openWith";
import AccountsSettings from "@/components/settings/AccountsSettings";
import BoardRow from "@/components/settings/BoardSettings";
import AgentsSettings from "@/components/settings/AgentsSettings";
import McpSettings from "@/components/settings/McpSettings";
import SkillsSettings from "@/components/settings/SkillsSettings";
import {
  CheckOutline18,
  ChevronDownOutline18,
  StarOutline18,
  XmarkOutline18,
} from "@/components/icons/nucleo";
import AppShell from "@/components/layout/AppShell";
import WindowToolbar from "@/components/layout/WindowToolbar";
import { SettingsHeaderSlot } from "@/components/settings/headerAction";
import ServersSettings from "@/components/settings/ServersSettings";
import HandoffSettings from "@/components/settings/HandoffSettings";
import SettingRow from "@/components/settings/SettingRow";
import MainFontRow from "@/components/settings/MainFontRow";
import FontSizeRow from "@/components/settings/FontSizeRow";
import { FONT_SLOTS } from "@/lib/fontSize";
import ShortcutsSettings from "@/components/settings/ShortcutsSettings";
import SpacesSettings from "@/components/settings/SpacesSettings";
import TranscriptionSettings from "@/components/settings/TranscriptionSettings";
import { useTranscriptionSettings } from "@/hooks/useTranscription";
import { IS_MAC, FILE_MANAGER, LOCAL_MACHINE } from "@/lib/platform";
import { hasLightMode, modeFor, type ThemeMode } from "@/lib/theme";
import { cn } from "@/lib/utils";
import type {
  ExternalApp,
  Project,
  UpdateChannel,
  UpdateStatus,
} from "@/types/events";

export type { SettingsTab } from "@/components/settings/SettingsNavigation";

const REPO_URL = "https://github.com/carbonhq-labs/ade";
const ISSUES_URL = `${REPO_URL}/issues/new`;
// The landing page's own link, so both ask through one door.

/// The app's preferences, such as they are.
///
/// A page taking the whole window, drawn by `App` in place of the shell, which
/// it hides rather than unmounts so every transcript is where it was left.
///
/// Mounted in `App` rather than beside the gear that opens it: the sidebar
/// unmounts when it collapses, and a page living there would take the ⌘,
/// shortcut with it. Mounted while closed too, and drawing nothing, because
/// the transcription hook's download listener has to outlive the page.
export default function SettingsPage({
  open,
  onClose,
  tab,
  onTabChange,
  focus,
  projectSetup,
  onFocused,
  onOpenBoardChannel,
  rail,
  navigation,
  collapsed = false,
  fullscreen,
  projects,
  spaces,
  profileAppearances,
  onProfileAppearanceChange,
  onProjectAppearanceChange,
  onSetProjectSpace,
  onRemoveProject,
  onCreateSpace,
  onRenameSpace,
  onRemoveSpace,
  onMoveSpace,
  onMoveProject,
  autoHidePanel,
  onAutoHidePanelChange,
  panelSide,
  onPanelSideChange,
  integrations,
  updateStatus,
  updateManual,
  updateBlocked,
  onCheckUpdates,
  onInstallUpdate,
  updateChannel,
  onBetaUpdatesChange,
  cwd,
}: {
  open: boolean;
  onClose: () => void;
  /// Owned by App so direct links and Back/Forward restore the same section.
  tab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  rail: ReactNode;
  navigation: ReactNode;
  collapsed?: boolean;
  fullscreen: boolean;
  /// Every attached project, not the active space's — this is where one is
  /// filed into a space, so a narrowed list would hide the rows to move.
  projects: Project[];
  spaces: string[];
  profileAppearances: ProfileAppearances;
  onProfileAppearanceChange: (name: string, appearance: ProfileAppearance) => void;
  onProjectAppearanceChange: Parameters<typeof SpacesSettings>[0]["onProjectAppearanceChange"];
  onSetProjectSpace: (path: string, space: string | null) => void;
  onRemoveProject: (path: string) => void;
  onCreateSpace: (name: string, appearance: ProfileAppearance) => void;
  onRenameSpace: (from: string, to: string) => void;
  onRemoveSpace: (name: string) => void;
  onMoveSpace: (name: string, delta: number) => void;
  onMoveProject: (path: string, delta: number) => void;
  /// Owned by `App`: the effect that acts on this lives there, and a second
  /// `useLocalStorage` copy here would write a value that effect never sees.
  autoHidePanel: boolean;
  onAutoHidePanelChange: (next: boolean) => void;
  panelSide: PanelSide;
  onPanelSideChange: (next: PanelSide) => void;
  /// Owned by `App`, because the issues page and the composer read it too.
  integrations: ReturnType<typeof useIntegrations>;
  /// The updater's state, owned by `App` — the rail and the sidebar draw the
  /// same fields, and a second copy of the hook would run its own check.
  updateStatus: UpdateStatus | null;
  updateManual: ManualCheck;
  /// A turn is in flight somewhere, so installing would kill a child mid-turn.
  updateBlocked: boolean;
  onCheckUpdates: () => void;
  onInstallUpdate: () => void;
  updateChannel: UpdateChannel;
  onBetaUpdatesChange: (enabled: boolean) => void;
  /// Where the Accounts tab asks its questions: every probe runs here and the
  /// login terminal opens here, since a CLI resolves its own config against the
  /// directory it is started in.
  cwd: string;
  /// An entry to open on its tab, asked for by a Board chip.
  focus?: SettingsFocus | null;
  projectSetup?: ProjectSetup;
  /// Acknowledges `focus` once its entry is shown.
  onFocused?: (n: number) => void;
  /// Opens an archived Board channel on the Atoms page, to read it.
  onOpenBoardChannel?: (path: string) => void;
}) {
  const transcription = useTranscriptionSettings(open);

  if (!open) return null;

  return (
    <SettingsTabs tab={tab} onTabChange={onTabChange} onClose={onClose} hasTracker={integrations.connected.linear} rail={rail} collapsed={collapsed} navigation={navigation} fullscreen={fullscreen}>
      {(goTo, target) => ({
        appearance: (
          <>
            <Section title="Appearance">
              <ThemeRow />
              <ModeRow />
            </Section>
            <Section title="Typography">
              <MainFontRow />
              {FONT_SLOTS.map((slot) => (
                <FontSizeRow key={slot.id} slot={slot} />
              ))}
              <ZoomRow />
            </Section>
            <Section title="Workspace">
              <AutoHideRow
                label="Auto-hide side tabs outside Chat"
                checked={autoHidePanel}
                onChange={onAutoHidePanelChange}
              />
              <PanelSideRow value={panelSide} onChange={onPanelSideChange} />
              <SoundsRow />
            </Section>
            <SidebarSettings />
          </>
        ),
        composer: <><InputSettings /><HandoffSettings /></>,
        notifications: <NotificationSettings />,
        shortcuts: <ShortcutsSettings reveal={target} />,
        spaces: (
          <SpacesSettings
            projects={projects}
            spaces={spaces}
            appearances={profileAppearances}
            onAppearanceChange={onProfileAppearanceChange}
            onProjectAppearanceChange={onProjectAppearanceChange}
            onSetProjectSpace={onSetProjectSpace}
            onRemoveProject={onRemoveProject}
            onCreateSpace={onCreateSpace}
            onRenameSpace={onRenameSpace}
            onRemoveSpace={onRemoveSpace}
            onMoveSpace={onMoveSpace}
            onMoveProject={onMoveProject}
          />
        ),
        servers: <ServersSettings reveal={target} />,
        cloudAccount: <MyAccount />,
        workspaceReviews: <WorkspaceSettings section="Reviews" />,
        workspaceIssues: <WorkspaceSettings section="Issues" />,
        workspaceActivity: <WorkspaceSettings section="Activity" />,
        workspace: <WorkspaceSettings section="General" />,
        workspaceMembers: <WorkspaceSettings section="Members" />,
        workspaceProjects: <WorkspaceSettings section="Projects" projectSetup={projectSetup} />,
        workspaceMachines: <WorkspaceSettings section="Machines" />,
        workspaceUsage: <WorkspaceSettings section="Usage" />,
        workspaceBilling: <WorkspaceSettings section="Billing" />,
        accounts: <AccountsSettings cwd={cwd} />,
        agents: <AgentsSettings cwd={cwd} />,
        mcp: <McpSettings projects={projects} focus={focus?.tab === "mcp" ? focus : undefined} onFocused={onFocused} />,
        skills: <SkillsSettings focus={focus?.tab === "skills" ? focus : undefined} onFocused={onFocused} />,
        transcription: (
          <TranscriptionSettings
            status={transcription.status}
            downloads={transcription.downloads}
            onDownload={transcription.download}
            onCancelDownload={transcription.cancelDownload}
            onDelete={transcription.remove}
            onSelectModel={transcription.selectModel}
            onSelectDevice={transcription.selectDevice}
            onSetMute={transcription.setMute}
          />
        ),
        integrations: (
          <>
            <Section title="Applications">
              <OpenFilesRow />
              <BrowserRow />
            </Section>
            <Section title="Connections">
              <IssueTrackerRow {...integrations} />
              <BoardRow onOpenChannel={onOpenBoardChannel} />
            </Section>
            <AgentIntegrations manage={() => goTo("mcp")} />
          </>
        ),
        about: (
          <>
            <Section title="Software">
              <UpdatesRow
                status={updateStatus}
                manual={updateManual}
                blocked={updateBlocked}
                onCheck={onCheckUpdates}
                onInstall={onInstallUpdate}
              />
              <SettingRow
                id="beta-updates"
                label="Beta updates"
                description="Get early releases before they’re fully tested."
              >
                <Switch
                  id="beta-updates"
                  checked={updateChannel === "beta"}
                  onCheckedChange={onBetaUpdatesChange}
                />
              </SettingRow>
              <SettingRow
                id="changelog"
                label="What's new"
                description="Every release, with what changed in each."
              >
                <Button id="changelog" variant="outline" size="sm" onClick={() => goTo("changelog")}>
                  View changelog
                </Button>
              </SettingRow>
            </Section>
            <Section title="Support">
              <SupportBlock />
            </Section>
            <Section title="Feedback">
              <ContactBlock />
            </Section>
          </>
        ),
        changelog: <ChangelogSettings channel={updateChannel} />,
      })}
    </SettingsTabs>
  );
}

/// The chords only — zoom has no control of its own. It scales the whole
/// window on top of the two font sizes above it.
function ZoomRow() {
  const id = useId();
  useShortcutOverrides();
  const hints = (
    [
      ["In", "zoom.in"],
      ["Out", "zoom.out"],
      ["Reset", "zoom.reset"],
    ] as const
  ).filter(([, chord]) => chordFor(chord));
  return (
    <SettingRow
      id={id}
      asGroup
      label="Zoom"
      description="Makes text and everything else larger or smaller."
    >
      <span className="flex flex-wrap items-center gap-3 text-ui text-muted-foreground">
        {hints.map(([word, chord]) => (
          <span key={chord} className="flex items-center gap-1.5">
            {word} <ShortcutKeys ids={[chord]} />
          </span>
        ))}
      </span>
    </SettingRow>
  );
}

/// The palette, picked by looking at it — the swatches are [ThemeSwatches].
///
/// **The one row here with no description**, deliberately: the control is the
/// explanation. A sentence saying "the palette everything uses" next to two visible,
/// named palettes is words spent on something the reader has already seen.
///
/// [ThemeSwatches]: ./ThemeSwatches.tsx
function ThemeRow() {
  const id = useId();
  useShortcutOverrides();

  return (
    <SettingRow
      id={id}
      asGroup
      stacked
      label="Theme"
      // Gone with the chord: "Cycle" and no keys is a word pointing at nothing.
      trailing={
        chordFor("theme.next") && (
          <span className="flex items-center gap-1.5 text-ui text-muted-foreground">
            Cycle <ShortcutKeys ids={["theme.next"]} />
          </span>
        )
      }
    >
      <ThemeSwatches labelledBy={id} />
    </SettingRow>
  );
}

/// Which app a filename in the transcript opens in.
///
/// Finder is the default and the fallback, and it *reveals* rather than opens —
/// which is also what the link did before this setting existed, so an
/// uninstalled editor or a launch that fails costs the preference and never the
/// click. The menu offers editors and Finder only: a terminal is in the panel
/// button's list because it can be handed a directory, and handing it one file
/// answers nothing.
///
/// Drawn disabled rather than hidden wherever it cannot apply, since the
/// sentence underneath explains why a list without editors cannot change anything.
function OpenFilesRow() {
  const id = useId();
  const [stored, setStored] = useLocalStorage<string | null>(OPEN_FILE_KEY, null);
  // `null` until the first read lands, so an empty list can still mean "this
  // machine has nothing" rather than "nobody has asked yet".
  const [apps, setApps] = useState<ExternalApp[] | null>(() => {
    const warm = cachedApps();
    return warm.length ? warm : null;
  });

  /// Asks again, on mount and whenever the menu opens — an editor installed
  /// while Carbon was running is otherwise absent until a restart, and the menu
  /// opening is the one moment the list has to be current.
  const refresh = useCallback(() => {
    void load().then(setApps);
  }, []);

  useEffect(refresh, [refresh]);

  const choices = fileOpenerChoices(apps ?? []);
  const pick = pickFileOpener(apps ?? [], stored);
  const editors = choices.filter((app) => app.kind === "editor");

  const unavailable = apps !== null && editors.length === 0
    ? `No editor Carbon knows about is installed, so filenames open in ${FILE_MANAGER}.`
    : null;

  return (
    <SettingRow
      id={id}
      label="Open files with"
      description={
        unavailable ??
        `Where a filename in the chat opens. Markdown opens in the panel instead, and ${FILE_MANAGER} selects a file rather than opening it.`
      }
    >
      {/* Opening the menu re-reads the list — see `refresh`. */}
      <DropdownMenu onOpenChange={(open) => open && refresh()}>
        <DropdownMenuTrigger asChild>
          <Button
            id={id}
            variant="outline"
            size="sm"
            // `apps === null` is the read not having landed. Disabled rather
            // than drawn from a guess, the same bargain the analytics switch
            // makes — either guess is wrong for somebody.
            disabled={apps === null || unavailable !== null}
            className="justify-between font-normal"
          >
            <span className="flex min-w-0 items-center gap-1.5">
              {pick && <AppIcon app={pick} className="size-4" />}
              {/* "None" rather than "Finder" where nothing was detected: off
                  macOS the reveal is some other file manager, and naming
                  Finder there would be a control lying about what it does. */}
              <span className="truncate">{pick?.name ?? "None"}</span>
            </span>
            <ChevronDownOutline18 className="size-3 shrink-0 opacity-60" />
          </Button>
        </DropdownMenuTrigger>

        {/* Aligned to the end because the control sits at the page's right
            edge, where a start-aligned menu opens past it.

            Sized to the longest app name, floored at the trigger's own width.
            The default is the other way round — `w-(--radix-…-trigger-width)`
            pins the menu *to* the trigger — which is right for a control that
            fills its row and wrong for one that has shrunk to a single app
            name, where it made the menu narrower than its own items. */}
        <DropdownMenuContent
          align="end"
          className="w-auto min-w-(--radix-dropdown-menu-trigger-width)"
        >
          {choices.map((app, i) => (
            <Fragment key={app.path}>
              {/* An inset dotted rule between the editors and Finder,
                  `PickerMenu`'s own idiom and the same one the panel's split
                  button uses. Finder is a different kind of answer, and a flat
                  list of both reads as one. */}
              {i > 0 && choices[i - 1].kind !== app.kind && (
                <DropdownMenuSeparator className="mx-2 my-1 h-0 border-t border-dotted border-border/80 bg-transparent" />
              )}
              <DropdownMenuItem
                onSelect={() => setStored(app.path)}
                className="cursor-pointer"
              >
                <AppIcon app={app} className="size-4" />
                <span className="flex-1 truncate">{app.name}</span>
                {app.path === pick?.path && <CheckOutline18 className="size-3.5 shrink-0" />}
              </DropdownMenuItem>
            </Fragment>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </SettingRow>
  );
}

/// Set *and* order, so a mode added later is one entry. System leads because it is
/// the answer for anyone who has already told their OS once.
const MODES: { id: ThemeMode; label: string }[] = [
  { id: "system", label: "System" },
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
];

/// Three segments rather than a switch, because there are three answers.
///
/// A switch can only ask light-or-dark, which leaves `system` — the one most people
/// want, and the only one that keeps following the OS after it is set — reachable
/// from nowhere. Driven off `mode` as *chosen*, never `resolvedMode`: the whole point
/// of System is that it reads Dark today and Light tonight, and a control drawn from
/// what is on screen would show Dark and lose the distinction.
///
/// The group disables whole on a dark-only theme rather than dropping its light
/// segments. Two segments where there were three reads as the control being broken,
/// and it would still be lying — `system` is not offerable either, since the OS can
/// resolve it to light. The selected segment reads `modeFor`, so it is honest about
/// what is rendering.
function ModeRow() {
  const id = useId();
  useShortcutOverrides();
  const { theme, mode: chosen, setMode } = useTheme();
  const available = hasLightMode(theme);
  // What is drawn: a dark-only theme shows Dark selected, while the reader's own
  // mode waits in the store for the next theme that can use it.
  const mode = modeFor(theme, chosen);

  return (
    <SettingRow
      id={id}
      asGroup
      label="Mode"
      // Hidden where the chord does nothing: a dark-only theme has no light to flip to.
      trailing={
        available &&
        chordFor("mode.toggle") && <ShortcutKeys ids={["mode.toggle"]} />
      }
      // On a dark-only theme the control gives way to the one fact, rather than
      // three disabled segments under a sentence explaining them. The row stays,
      // so the reader still learns why there is no light here.
      description={!available && "This theme is dark only."}
    >
      {available && (
        <SegmentedRadio options={MODES} value={mode} onPick={setMode} labelledBy={id} />
      )}
    </SettingRow>
  );
}

/// Track and thumb, the way a segmented control reads everywhere: the selected
/// one is a raised card sitting *in* a recessed rail, so the group says "one of
/// these" before any label is read. Shared so every pick on this page has one
/// radius and one rail.
function SegmentedRadio<T extends string>({
  options,
  value,
  onPick,
  labelledBy,
}: {
  options: readonly { id: T; label: string }[];
  value: T;
  onPick: (next: T) => void;
  labelledBy: string;
}) {
  const index = options.findIndex((o) => o.id === value);
  const { refs, onKeyDown } = useRovingGroup(options.length, index, (next) =>
    onPick(options[next].id),
  );

  return (
    <div
      role="radiogroup"
      aria-labelledby={labelledBy}
      onKeyDown={onKeyDown}
      className="inline-flex w-fit gap-0.5 rounded-full bg-muted p-0.5"
    >
      {options.map(({ id, label }, i) => (
        <button
          key={id}
          ref={(el) => {
            refs.current[i] = el;
          }}
          type="button"
          role="radio"
          aria-checked={value === id}
          tabIndex={value === id ? 0 : -1}
          onClick={() => onPick(id)}
          className={cn(
            "rounded-full px-3 py-1 text-ui",
            "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
            "cursor-pointer",
            value === id
              ? "bg-card text-foreground shadow-2xs"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/// Check for updates, and install one that has already downloaded.
///
/// The same answer the menu item gives, in a place a collapsed sidebar cannot
/// take away — `UpdateRow` lives inside `<aside>`, so "Check for Updates…" had
/// nowhere to report to while the sidebar was shut.
///
/// **One button, and its label is the whole state.** Checking, up to date,
/// downloading and ready are four answers to one question, so a sentence under
/// the row would say a second time what the label already says — and the label
/// is where the reader is looking, having just pressed it. The verdicts retire
/// themselves after a few seconds, so the button settles back to the offer.
///
/// It draws whatever the updater is doing rather than only what this button
/// started: a background check that already found something leaves the row
/// offering the restart, which is the more useful of the two answers. A blocked
/// install takes the rail button's treatment exactly — `aria-disabled` and a
/// tooltip, never `disabled`, which fires no pointer events to open one.
function UpdatesRow({
  status,
  manual,
  blocked,
  onCheck,
  onInstall,
}: {
  status: UpdateStatus | null;
  manual: ManualCheck;
  blocked: boolean;
  onCheck: () => void;
  onInstall: () => void;
}) {
  const id = useId();
  const ready = status?.state === "ready";
  const downloading = status?.state === "downloading";

  const label = ready
    ? `Restart to update (v${status.version})`
    : downloading
      ? `Downloading${status.percent === null ? "…" : ` ${status.percent}%`}`
      : manual === "checking"
        ? "Checking…"
        : manual === "up_to_date"
          ? "Up to date"
          : manual === "failed"
            ? "Couldn't check"
            : "Check for updates";

  const button = (
    <Button
      id={id}
      variant="outline"
      size="sm"
      // Only the install has a reason worth a tooltip, so only it gives up
      // `disabled` for the aria form. A download in flight is its own answer,
      // and the hook's in-flight guard would refuse a second check anyway.
      aria-disabled={ready && blocked}
      disabled={!ready && (manual === "checking" || downloading)}
      onClick={() => {
        if (!ready) return onCheck();
        if (!blocked) onInstall();
      }}
      className="aria-disabled:cursor-default aria-disabled:opacity-50"
    >
      {manual === "checking" && !ready && <Spinner className="size-3.5" />}
      {label}
    </Button>
  );

  // The same sentence the sidebar row draws, since this page covers it — a
  // reader who pressed the button here would otherwise get no answer at all.
  return (
    <SettingRow id={id} label="Updates" description={updateFailure(manual)}>
      {ready && blocked ? (
        <Tooltip>
          <TooltipTrigger asChild>{button}</TooltipTrigger>
          <TooltipContent side="top">
            Waiting for the running turn to finish.
          </TooltipContent>
        </Tooltip>
      ) : (
        button
      )}
    </SettingRow>
  );
}

function SoundsRow() {
  const id = useId();
  const [on, setOn] = useLocalStorage(SOUNDS_KEY, true);
  return (
    <SettingRow
      id={id}
      label="Sounds"
      description="Notifications, dictation tones and the sidebar swipe in this window."
    >
      <Switch id={id} checked={on} onCheckedChange={setOn} />
    </SettingRow>
  );
}

/// Whether the Browser view takes a pane of chrome with it. Personalization rather
/// than Integrations: the setting is about what the window does with its own
/// chrome, not about the browser.
function AutoHideRow({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  const id = useId();

  return (
    <SettingRow
      id={id}
      // "Auto" carries what the sentence under it used to: the pane comes back
      // on its own on the way out.
      label={label}
    >
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </SettingRow>
  );
}

const PANEL_SIDES: { id: PanelSide; label: string }[] = [
  { id: "left", label: "Left" },
  { id: "right", label: "Right" },
];

function PanelSideRow({
  value,
  onChange,
}: {
  value: PanelSide;
  onChange: (next: PanelSide) => void;
}) {
  const id = useId();
  useShortcutOverrides();

  return (
    <SettingRow
      id={id}
      asGroup
      label="Issue details position"
      description="Where issue details open on the Issues page."
    >
      <span className="flex items-center gap-3">
        {/* Gone with the chord, for the Theme row's reason. */}
        {chordFor("panel.side") && (
          <span className="flex items-center gap-1.5 text-ui text-muted-foreground">
            Switch <ShortcutKeys ids={["panel.side"]} />
          </span>
        )}
        <SegmentedRadio options={PANEL_SIDES} value={value} onPick={onChange} labelledBy={id} />
      </span>
    </SettingRow>
  );
}

/// The in-app browser's Chromium: downloaded after install rather than shipped,
/// so this is where the reader sees it land, retries a failed fetch, or takes
/// the 300MB back. Nothing to draw in a build without the browser, where the
/// status read fails and stays `null`.
///
/// Remove asks twice in the row, the way the model list does — the file comes
/// back with one press, but only after a download the reader may not want
/// twice on a slow link.
function BrowserRow() {
  const id = useId();
  const status = useChromium();
  const [confirming, setConfirming] = useState(false);
  // Why the last Remove was refused — once CEF has loaded the framework the
  // answer is "quit and reopen", and a button that swallows that looks like
  // one that does nothing.
  const [error, setError] = useState<string | null>(null);

  if (!status) return null;

  return (
    <SettingRow
      id={id}
      label="Browser"
      description={
        error ? (
          <span className="text-destructive">{error}</span>
        ) : confirming ? (
          "Chromium will be downloaded again the next time Carbon starts."
        ) : (
          describeChromium(status)
        )
      }
    >
      {!IS_MAC ? (
        <span className="text-ui text-muted-foreground">Included with Carbon</span>
      ) : chromiumBusy(status) ? (
        status.state === "downloading" ? (
          <span className="text-ui tabular-nums text-muted-foreground">
            {chromiumPercent(status)}%
          </span>
        ) : (
          <Spinner className="size-4 text-muted-foreground" />
        )
      ) : status.state === "ready" ? (
        confirming ? (
          <CancelOrConfirm
            verb="Remove"
            onCancel={() => {
              setConfirming(false);
              setError(null);
            }}
            onConfirm={async () => {
              try {
                await removeChromium();
                setConfirming(false);
                setError(null);
              } catch (e) {
                setError(String(e));
              }
            }}
          />
        ) : (
          <Button id={id} variant="outline" size="sm" onClick={() => setConfirming(true)}>
            Remove
          </Button>
        )
      ) : (
        <Button id={id} variant="outline" size="sm" onClick={() => void downloadChromium()}>
          {status.state === "failed" ? "Retry" : "Download"}
        </Button>
      )}
    </SettingRow>
  );
}

/// The connected issue tracker — and **only** when there is one.
///
/// Connecting happens on the issues page, not here. That page is the surface
/// with nothing to show without a key, so it is where the field that fixes it
/// belongs; a second copy in this page would be a second form for one slot,
/// and a settings row offering to connect something the reader has never seen
/// is a row they cannot judge. What is left here is what settings are actually
/// for: seeing what is connected, and taking it back.
function IssueTrackerRow({
  integrations,
  busy,
  error,
  disconnect,
}: ReturnType<typeof useIntegrations>) {
  const id = useId();
  /// The button arms a confirm that replaces it — the same shape the sidebar's
  /// delete and the PR panel's merge use. Asked for because the key is not
  /// recoverable from here: taking it back means finding the tracker's own
  /// settings page and minting a new one, which is a long way to be sent by a
  /// button pressed on the way to somewhere else.
  const [confirming, setConfirming] = useState(false);

  const account = integrations?.linear ?? null;

  // Nothing connected is nothing to say. The reader is not missing a control:
  // the Issues page in the sidebar is where this starts.
  if (!account) return null;

  return (
    <div className="flex flex-col gap-2">
        <SettingRow
          id={id}
          label="Issue tracker"
          description={
            confirming
              ? "Carbon will forget the key. Sessions keep the issues they are tagged with."
              : // The mark rather than the word, since the word is already the row's
                // subject — and it is what makes this row findable at a glance in a
                // dialog of sentences.
                <span className="flex items-center gap-1.5">
                  <LinearIcon className="size-3.5" />
                  {account.orgName}, as {account.userName}
                </span>
          }
        >
          {confirming ? (
            <CancelOrConfirm
              verb="Disconnect"
              busy={busy}
              onCancel={() => setConfirming(false)}
              onConfirm={async () => {
                await disconnect();
                setConfirming(false);
              }}
            />
          ) : (
            <Button variant="outline" size="sm" onClick={() => setConfirming(true)}>
              Disconnect
            </Button>
          )}
        </SettingRow>

      {error && <p className="text-ui text-destructive">{error}</p>}
    </div>
  );
}

/// Feedback goes to public issues so others can find existing reports.
function ContactBlock() {
  return (
    <div className="flex flex-col gap-2.5">
      <p className="text-ui text-muted-foreground">
        Found a bug or want something? Open an issue on GitHub, or send a PR.
      </p>
      <div className="flex items-center gap-1.5">
        <Button variant="secondary" size="sm" onClick={() => void openUrl(ISSUES_URL)}>
          Open an issue
        </Button>
      </div>
    </div>
  );
}

/// Gives users a way to support the open source project.
function SupportBlock() {
  return (
    <div className="flex flex-col gap-2.5">
      <p className="text-ui text-muted-foreground">
        Carbon is free and open source. Star the repository to support the project.
      </p>
      <div className="flex items-center gap-1.5">
        <Button variant="secondary" size="sm" onClick={() => void openUrl(REPO_URL)}>
          <StarOutline18 />
          Star on GitHub
        </Button>
      </div>
    </div>
  );
}

/// A run of rows, optionally under a quiet heading.
///
/// The heading is the exception now that the groups are tabs: the tab's own
/// label already names what is below it, so a heading repeating it is a second
/// copy of one word. What still earns one is a block carrying no label of its
/// own, which is the support and feedback links and nothing else.
///
/// Untitled it is still worth being: the tab panel spaces its groups apart at
/// `gap-7` and this holds rows together at `gap-4`, which is the whole of how a
/// heading ends up nearer what it names than what it follows.
function Section({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="settings-section" data-setting={title}>
      {title && <h2>{title}</h2>}
      <div className="settings-card settings-rows">{children}</div>
    </section>
  );
}

/// A line under a tab's title saying what the tab is for. Accounts has one
/// because its harness switches change what the composer's picker offers,
/// which nothing on the page itself would show.
const TAB_SUBTITLES: Partial<Record<SettingsTab, string>> = {
  accounts: "Manage each harness's sign-in. Switch one off to hide it from the model picker.",
  agents: "Choose ACP agents for the agent picker, or add your own command.",
  mcp: `MCP servers on ${LOCAL_MACHINE}, read from each agent’s config. New sessions pick up changes.`,
  skills: `Skills on ${LOCAL_MACHINE}, read from each agent’s resources. New sessions pick up changes.`,
  composer:
    "The buttons that rise out of the composer's top edge on hover. Each sends its prompt as if you had typed it.",
};

/// Bodies are switched, not hidden, unlike the right panel's. There is no
/// scroll position or expensive render to preserve here, and mounting them all
/// would have the external-app scan run on every open whichever tab the reader
/// wanted. App owns the pick so section visits also belong to navigation history.
function SettingsTabs({
  tab,
  hasTracker,
  onTabChange: setTab,
  onClose,
  rail,
  navigation,
  collapsed = false,
  fullscreen,
  children,
}: {
  tab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  onClose: () => void;
  rail: ReactNode;
  navigation: ReactNode;
  collapsed?: boolean;
  fullscreen: boolean;
  hasTracker: boolean;
  children: (goTo: (tab: SettingsTab) => void, target?: string) => Record<SettingsTab, ReactNode>;
}) {
  const id = useId();
  // State rather than a ref, since a portal needs the node during render and a
  // ref holds nothing on the first one.
  const [slot, setSlot] = useState<HTMLElement | null>(null);

  const current = SETTINGS_TABS.find(t => t.id === tab)!;
  const scroll = useRef<HTMLDivElement>(null);
  const [jump, setJump] = useState<{ tab: SettingsTab; row?: string } | null>(null);
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0;
  }, [tab]);
  useLayoutEffect(() => {
    if (!jump) return;
    if (jump.tab !== tab) {
      setJump(null);
      return;
    }
    const root = scroll.current!;
    const heading = root.querySelector("h1")!;
    const done = () => setJump(null);
    const reveal = () => {
      const row = Array.from(root.querySelectorAll<HTMLElement>("[data-setting]"))
        .find(node => node.dataset.setting === jump.row && !node.matches(":disabled"));
      if (!row) return false;
      const needsTabIndex = !row.matches("button, input, [tabindex]");
      if (needsTabIndex) row.tabIndex = -1;
      row.dataset.revealed = "";
      row.addEventListener("blur", () => {
        delete row.dataset.revealed;
        if (needsTabIndex) row.removeAttribute("tabindex");
      }, { once: true });
      row.focus({ preventScroll: true });
      row.scrollIntoView({ block: row.offsetHeight > root.clientHeight ? "start" : "center" });
      done();
      return true;
    };
    // A destination can load after the page. Stop following it if the reader moves on.
    let pending: MutationObserver | undefined;
    const frame = requestAnimationFrame(() => {
      if (jump.row && reveal()) return;
      root.scrollTop = 0;
      heading.focus({ preventScroll: true });
      if (!jump.row) return done();
      heading.addEventListener("blur", done, { once: true });
      pending = new MutationObserver(() => {
        if (document.activeElement === heading) reveal();
      });
      pending.observe(root, { subtree: true, childList: true, attributeFilter: ["disabled"] });
    });
    return () => {
      cancelAnimationFrame(frame);
      pending?.disconnect();
      heading.removeEventListener("blur", done);
    };
  }, [jump, tab]);
  // On the document, so Escape leaves from wherever focus is, body included.
  // Anything inside that answers Escape itself — a menu, the chord recorder,
  // the space name field — marks the event handled first, and keeps it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <AppShell
      rail={rail}
      sidebarMode={collapsed ? "hidden" : "docked"}
      header={
        <WindowToolbar fullscreen={fullscreen}>
          <div className="flex shrink-0 items-center">{navigation}</div>
          <span aria-hidden className="h-4 w-px shrink-0 bg-hairline" />
          <span className="truncate text-ui text-muted-foreground">Settings</span>
          <div className="ml-auto flex shrink-0 items-center">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Close Settings"
                  onClick={onClose}
                  className="opacity-80 transition-opacity hover:opacity-100 active:not-aria-[haspopup]:translate-y-0"
                >
                  <XmarkOutline18 className="size-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                Close Settings
                <Kbd>Esc</Kbd>
              </TooltipContent>
            </Tooltip>
          </div>
        </WindowToolbar>
      }
      sidebar={
        <SettingsNavigation tab={tab} onTabChange={setTab} panelId={id} focusOnMount={!collapsed}
          hasTracker={hasTracker} onResult={(tab, row) => { setTab(tab); setJump({ tab, row }); }} />
      }
      footer={null}
    >
      <DropdownMenuClass.Provider value="workspace-menu">
        <div ref={scroll} className="settings-scroll">
          <div className="settings-page">
            <header className="settings-heading">
              <div className="flex flex-wrap items-center gap-2">
                <h1 tabIndex={-1}>{current.label}</h1>
                <div ref={setSlot} className="contents" />
              </div>
              {TAB_SUBTITLES[tab] && <p className="text-ui text-muted-foreground">{TAB_SUBTITLES[tab]}</p>}
            </header>
            <div role="tabpanel" id={`${id}-panel`}
              aria-label={collapsed ? current.label : undefined}
              aria-labelledby={collapsed ? undefined : `${id}-${tab}`}
              className="settings-body">
              <SettingsHeaderSlot.Provider value={slot}>
                {children(setTab, jump?.tab === tab ? jump.row : undefined)[tab]}
              </SettingsHeaderSlot.Provider>
            </div>
          </div>
        </div>
      </DropdownMenuClass.Provider>
    </AppShell>
  );
}
