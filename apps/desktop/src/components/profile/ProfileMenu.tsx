import { useState } from "react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { LogOut, Building2, Check, ChevronsUpDown, CircleUserRound, Cloud, Paintbrush, Server, Settings } from "lucide-react";

import ProfileAvatar from "@/components/profile/ProfileAvatar";
import type { SettingsTab } from "@/components/SettingsPage";
import ShortcutKeys from "@/components/ShortcutKeys";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { UserProfile } from "@/lib/userProfile";
import { cloudDialog, selectWorkspace, signOut, useCloudAccount } from "@/lib/workspaceCloud";
import { cn } from "@/lib/utils";
import "@/components/composer/workspace.css";

export function UserAvatar({ profile, className }: { profile: UserProfile; className?: string }) {
  return <ProfileAvatar name={profile.name} avatar={profile.avatar} className={className} />;
}

const sections = [
  { tab: "appearance", label: "Personalization", Icon: Paintbrush },
  { tab: "servers", label: "Servers", Icon: Server },
] as const;

export default function ProfileMenu({ profile, current, onOpen, onProfile, onSettings }: {
  profile: UserProfile;
  current?: "profile" | SettingsTab;
  onOpen?: () => void;
  onProfile: () => void;
  onSettings: (tab?: SettingsTab) => void;
}) {
  const { overview, w, plan, ready, hasSession } = useCloudAccount();
  const [logoutError, setLogoutError] = useState("");
  const otherSettings = current && current !== "profile" && !sections.some(({ tab }) => tab === current);
  return (<>
    <DropdownMenu onOpenChange={open => { if (open) onOpen?.(); }}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" aria-label="Profile menu"
              className={cn("size-9 transition-none hover:bg-sidebar-accent/50 dark:hover:bg-sidebar-accent/50 data-open:bg-sidebar-accent",
                current && "bg-sidebar-accent")}>
              <UserAvatar profile={profile} className="size-6 text-[10px] [&_svg]:size-3.5" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="right">Profile menu</TooltipContent>
      </Tooltip>
      <DropdownMenuContent side="right" align="end" sideOffset={8} collisionPadding={8}
        className="workspace-menu w-56" aria-label="Profile menu">
        <DropdownMenuItem onSelect={onProfile} aria-current={current === "profile" ? "page" : undefined}>
          <CircleUserRound />
          Profile
          {current === "profile" && <Check className="ml-auto" />}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {overview && w && plan && <>
          <DropdownMenuItem onSelect={() => onSettings("workspace")}>
            <Building2 />
            <span className="min-w-0 truncate font-medium">{w.name}</span>
            <span className={cn("-mr-1 ml-auto shrink-0 rounded-full px-1.5 text-[11px] leading-[18px] font-medium whitespace-nowrap",
              plan.id === "plus" && "bg-blue-500/15 text-blue-700 dark:text-blue-300",
              plan.id === "pro" && "bg-teal-500/15 text-teal-800 dark:text-teal-300",
              plan.id === "max" && "bg-violet-500/15 text-violet-700 dark:text-violet-300",
            )}>{plan.name.replace(/^Carbon /, "")}</span>
          </DropdownMenuItem>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger><ChevronsUpDown />Switch workspace</DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="workspace-menu w-56">
              {overview.workspaces.filter(item => item.plan).map(item => <DropdownMenuItem key={item.id} onSelect={() => selectWorkspace(item.id)}>
                <span className="truncate">{item.name}</span>{item.id === w.id && <Check className="ml-auto" />}
              </DropdownMenuItem>)}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuItem onSelect={() => onSettings("workspace")}><Settings />Workspace settings</DropdownMenuItem>
          <DropdownMenuSeparator />
        </>}
        {plan && <DropdownMenuItem onSelect={() => ready ? cloudDialog.emit({}) : onSettings("accounts")}>
          <Cloud />
          Carbon Cloud
        </DropdownMenuItem>}
        {sections.map(({ tab, label, Icon }) => (
          <DropdownMenuItem key={tab} onSelect={() => onSettings(tab)} aria-current={current === tab ? "page" : undefined}>
            <Icon />
            {label}
            {current === tab && <Check className="ml-auto" />}
          </DropdownMenuItem>
        ))}
        <DropdownMenuItem className="py-0.5" onSelect={() => onSettings()} aria-current={otherSettings ? "page" : undefined}>
          <Settings />
          Settings
          <ShortcutKeys ids={["settings"]} className="ml-auto" />
        </DropdownMenuItem>
        {hasSession && <>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => {
            if (current?.startsWith("workspace")) onSettings("accounts");
            void signOut().catch(error => setLogoutError(error instanceof Error ? error.message : "Couldn’t finish logging out."));
          }}>
            <LogOut />Log out
          </DropdownMenuItem>
        </>}
      </DropdownMenuContent>
    </DropdownMenu>
    {logoutError && <Dialog open onOpenChange={() => setLogoutError("")}>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>Carbon Cloud</DialogTitle>
        <p role="alert" className="text-ui">{logoutError}</p>
      </DialogContent>
    </Dialog>}
  </>);
}
