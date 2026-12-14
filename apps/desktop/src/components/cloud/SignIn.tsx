import { useState } from "react";
import { ArrowRight } from "lucide-react";
import CarbonIcon from "@/components/CarbonIcon";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { request, socialLogin, type Catalog } from "@/lib/workspaceCloud";
import { useCloud, type Run } from "./useCloud";

export default function SignIn({ next, skip }: { next?: () => void; skip?: () => void }) {
  const { catalog, overview, hasSession, busy, error, run, refresh, logout } = useCloud();
  const onboarding = next || skip;
  return <div className="mx-auto max-w-sm text-center">
    {onboarding ? <CarbonIcon className="mx-auto mb-2 size-12" /> :
      <p className="text-ui text-muted-foreground">You’re using Carbon Free on this computer.</p>}
    {hasSession && <Button className={onboarding ? "fixed top-11 right-5" : "mt-2"} disabled={busy} size="sm" variant="ghost" onClick={() => run(async () => {
      await logout();
      if (!overview) await refresh();
    })}>Log out</Button>}
    <fieldset disabled={busy} className={onboarding ? "onboarding-step min-w-0" : "min-w-0"}>
      {overview ? <Button onClick={next}>Continue as {overview.user.name}<ArrowRight /></Button>
        : hasSession || !catalog ? error ? <Button variant="outline" onClick={() => run(refresh)}>Try again</Button>
          : <p role="status">{hasSession ? "Checking your account…" : "Loading sign-in…"}</p>
        : <Auth catalog={catalog} run={run} done={refresh} />}
    </fieldset>
    {error && <p role="alert" className="mt-3 text-destructive">{error}</p>}
    {skip && !hasSession && <div className="mx-auto max-w-xs border-t border-border pt-4">
      <Button type="button" variant="ghost" disabled={busy && !!catalog} onClick={skip}>Continue with Free<ArrowRight /></Button>
      <p className="mt-1 text-xs text-muted-foreground">Work locally. Sign in later in Settings → My account.</p>
    </div>}
  </div>;
}

function Auth({ catalog, run, done }: { catalog: Catalog; run: Run; done: () => Promise<void> }) {
  const [signup, setSignup] = useState(false);
  const [exchange, setExchange] = useState<(code: string) => Promise<void>>();
  return <form className="mx-auto grid max-w-xs gap-3 py-5" onSubmit={event => {
    event.preventDefault();
    const { previewCode, ...values } = Object.fromEntries(new FormData(event.currentTarget));
    run(async () => {
      if (exchange) await exchange(String(values.code));
      else await request(signup ? "api/auth/sign-up/email" : "api/auth/sign-in/email", values, undefined, previewCode ? String(previewCode) : undefined);
      await done();
    });
  }}>
    <h2 className="mb-1 text-center text-lg font-medium">{signup ? "Create your Carbon account" : "Sign in to Carbon"}</h2>
    {exchange ? <>
      <Input name="code" required placeholder="Code from your browser" aria-label="Sign-in code" />
      <Button>Finish sign-in</Button>
      <Button type="button" variant="ghost" onClick={() => setExchange(undefined)}>Use another method</Button>
    </> : <>
      {catalog.providers.map(id => <Button key={id} type="button" variant="outline"
        onClick={() => run(async () => { const finish = await socialLogin(id); setExchange(() => finish); })}>
        Continue with {id === "github" ? "GitHub" : "Google"}</Button>)}
      {signup && catalog.preview && <Input required name="previewCode" type="password" autoComplete="off" aria-label="Preview code" placeholder="Preview code" />}
      {signup && <Input required name="name" aria-label="Name" placeholder="Name" autoComplete="name" />}
      <Input required name="email" type="email" aria-label="Email" placeholder="Email" autoComplete="email" />
      <Input required minLength={8} name="password" type="password" aria-label="Password" placeholder="Password" autoComplete={signup ? "new-password" : "current-password"} />
      <Button>{signup ? "Create account" : "Sign in"}</Button>
      <Button type="button" variant="ghost" onClick={() => setSignup(!signup)}>{signup ? "Use an existing account" : "Create an account"}</Button>
    </>}
  </form>;
}
