import { UserRound } from "lucide-react";
import { useState } from "react";

import { profileColor, profileInitials } from "@/lib/profileAvatar";
import { cn } from "@/lib/utils";

/// A person's round avatar: their photo, or initials on a fill derived from
/// their name. The rail, Settings and Board all draw the user through this, so
/// a profile looks the same everywhere. `label` names it for screen readers;
/// without one it is decoration beside a name already on screen.
export default function ProfileAvatar({ name, avatar, size, label, className }: {
  name: string;
  avatar: string | null;
  size?: number;
  label?: string;
  className?: string;
}) {
  const [failedPhoto, setFailedPhoto] = useState<string | null>(null);
  const photo = avatar && avatar !== failedPhoto ? avatar : null;
  const initials = profileInitials(name, size !== undefined && size < 18 ? 1 : 2);
  const fill = !photo && initials ? profileColor(name) : undefined;
  return (
    <span role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}
      className={cn(
        "grid shrink-0 place-items-center overflow-hidden rounded-full font-semibold leading-none select-none",
        !photo && (fill ? "text-white" : "bg-muted text-muted-foreground"),
        className,
      )}
      style={{
        ...size !== undefined && { width: size, height: size, fontSize: Math.round(size * (initials.length > 1 ? 0.4 : 0.5)) },
        backgroundColor: fill,
      }}>
      {photo ? <img src={photo} alt="" draggable={false}
        className="size-full rounded-full object-cover outline-1 -outline-offset-1 outline-black/10 dark:outline-white/10"
        onError={() => setFailedPhoto(photo)} /> : initials || <UserRound className="size-1/2" strokeWidth={1.5} />}
    </span>
  );
}
