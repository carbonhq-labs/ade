import { Check, CircleUserRound, Cloud, Paintbrush, Server, Settings } from "lucide-react";

import ProfileAvatar from "@/components/profile/ProfileAvatar";
import type { SettingsTab } from "@/components/SettingsPage";
import ShortcutKeys from "@/components/ShortcutKeys";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { UserProfile } from "@/lib/userProfile";
import { cloudDialog, managedCloud } from "@/lib/workspaceCloud";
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
  const otherSettings = current && current !== "profile" && !sections.some(({ tab }) => tab === current);
  return (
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
        {managedCloud && <DropdownMenuItem onSelect={() => cloudDialog.emit({})}>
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
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
