import { useState, type ReactNode } from "react";
import { Check } from "lucide-react";
import ProfileAvatar from "@/components/profile/ProfileAvatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PROJECT_IMAGE_TYPES, readSquareImage } from "@/lib/projectAppearance";
import { MAX_PROFILE_NAME_LENGTH, type UserProfile } from "@/lib/userProfile";

export function Heading({ title, children }: { title: string; children: ReactNode }) {
  return <header className="mb-9">
    <h1 className="text-[clamp(32px,5vw,46px)] leading-tight font-medium tracking-[-.045em]">{title}</h1>
    <p className="mx-auto mt-3 max-w-[410px] text-base leading-6 text-balance text-muted-foreground">{children}</p>
  </header>;
}

export function Choice({ selected, pick, children }: { selected: boolean; pick: () => void; children: ReactNode }) {
  return <Button type="button" variant="outline" aria-pressed={selected} onClick={pick}
    className="h-9 justify-center gap-2 px-4 font-normal aria-pressed:border-foreground/50 aria-pressed:bg-foreground/10">
    {children}
    {selected && <Check className="size-3.5" />}
  </Button>;
}

export function Profile({ profile, change, loading, setLoading }: {
  profile: UserProfile; change: (next: UserProfile) => void; loading: boolean; setLoading: (loading: boolean) => void;
}) {
  const [error, setError] = useState("");
  async function photo(file: File) {
    setLoading(true);
    setError("");
    try {
      change({ ...profile, avatar: await readSquareImage(file, 256) });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not open this photo.");
    } finally {
      setLoading(false);
    }
  }
  return <>
    <Heading title="Set up your profile">This is how you’ll appear on Board.</Heading>
    <ProfileAvatar {...profile} size={100} className="mx-auto ring-1 ring-border ring-offset-8 ring-offset-background" />
    <div className="mt-5 mb-6 flex items-center justify-center gap-2">
      <label className="cursor-pointer rounded-full px-3 py-1 text-[13px] hover:bg-muted focus-within:ring-2">
        {loading ? "Opening photo…" : profile.avatar ? "Change photo" : "Choose photo"}
        <input type="file" className="sr-only" accept={PROJECT_IMAGE_TYPES} disabled={loading} onChange={event => {
          const file = event.target.files?.[0];
          if (file) void photo(file);
          event.target.value = "";
        }} />
      </label>
      {profile.avatar && <Button type="button" variant="ghost" size="sm" disabled={loading}
        onClick={() => { change({ ...profile, avatar: null }); setError(""); }}>Remove</Button>}
    </div>
    {error && <p role="alert" className="mb-3 text-sm text-destructive">{error}</p>}
    <label className="mx-auto block max-w-xs text-left text-sm">Display name
      <Input autoFocus required autoComplete="name" disabled={loading} maxLength={MAX_PROFILE_NAME_LENGTH}
        className="mt-2 h-10 rounded-xl" placeholder="Your name" value={profile.name}
        onChange={event => change({ ...profile, name: event.target.value })} />
    </label>
  </>;
}
