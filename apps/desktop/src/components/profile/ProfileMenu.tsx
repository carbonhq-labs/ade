import { ChevronRight, CircleUserRound, Cloud, Settings } from "lucide-react";

import ProfileAvatar from "@/components/profile/ProfileAvatar";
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

export function UserAvatar({ profile, className }: { profile: UserProfile; className?: string }) {
  return <ProfileAvatar name={profile.name} avatar={profile.avatar} className={className} />;
}

export default function ProfileMenu({ profile, current, onOpen, onProfile, onSettings }: {
  profile: UserProfile;
  current?: "profile" | "settings";
  onOpen?: () => void;
  onProfile: () => void;
  onSettings: () => void;
}) {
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
        className="w-56 p-1.5" aria-label="Profile menu">
        <DropdownMenuItem textValue="Profile" onSelect={onProfile} aria-current={current === "profile" ? "page" : undefined}
          className="gap-2.5 px-2 py-2">
          <UserAvatar profile={profile} className="size-7 text-[11px]" />
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium">{profile.name || "Your profile"}</span>
            <span className="block text-xs text-muted-foreground">Personal profile</span>
          </span>
          <ChevronRight className="size-3.5 text-muted-foreground" />
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onProfile} className="gap-2.5 px-2 py-1.5">
          <CircleUserRound strokeWidth={1.6} />
          Profile
        </DropdownMenuItem>
        {managedCloud && <DropdownMenuItem onSelect={() => cloudDialog.emit({})} className="gap-2.5 px-2 py-1.5">
          <Cloud strokeWidth={1.6} />
          Carbon Cloud
        </DropdownMenuItem>}
        <DropdownMenuItem onSelect={onSettings} aria-current={current === "settings" ? "page" : undefined}
          className="gap-2.5 px-2 py-1.5">
          <Settings strokeWidth={1.6} />
          Settings
          <span className="ml-auto"><ShortcutKeys ids={["settings"]} /></span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
