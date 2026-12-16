import type { ReactNode } from "react";
import { Clock, Cloud, Cpu, FolderGit2, Info, KeyRound, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { sizeAllowed } from "@/lib/taskOptions";
import type { Catalog } from "@/lib/workspaceCloud";
import PlanArtwork from "./PlanArtwork";

type Plan = Catalog["plans"][number];
type Sizes = Catalog["sizes"];

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return <Tooltip>
    <TooltipTrigger type="button" aria-label={label} className="-mx-1 inline-grid size-6 shrink-0 cursor-help place-items-center rounded-md text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
      <Info className="size-3" aria-hidden />
    </TooltipTrigger>
    <TooltipContent side="bottom" align="start" alignOffset={-6} sideOffset={1} collisionPadding={12}
      className="block w-max max-w-[min(20rem,calc(100vw-24px))] rounded-lg px-3 py-2.5 text-left text-ui leading-5 shadow-md motion-reduce:animate-none!">
      {children}
    </TooltipContent>
  </Tooltip>;
}

function Usage({ plan, sizes }: { plan: Plan; sizes: Sizes }) {
  return <>
    <p className="font-medium">{plan.minutes.toLocaleString("en-US")} machine minutes a month</p>
    {sizes.length > 0 && <table className="mt-2 w-full text-right tabular-nums">
      <thead className="text-xs text-muted-foreground">
        <tr><th className="text-left font-normal">Machine</th><th className="px-3 font-normal">Per minute</th><th className="font-normal">Hours</th></tr>
      </thead>
      <tbody>{sizes.map(size => <tr key={size.id}>
        <td className="py-0.5 text-left text-muted-foreground">{size.cpu} CPU / {size.ram} GB</td>
        <td className="px-3">{size.weight}</td>
        <td>{(plan.minutes / size.weight / 60).toLocaleString("en-US", { maximumFractionDigits: 1 })} h</td>
      </tr>)}</tbody>
    </table>}
    <p className="mt-2 border-t border-border pt-2 text-xs text-pretty text-muted-foreground">
      Everyone in your workspace shares these minutes. {sizes.length > 0 && "Hours show how long each size could run on its own."}
    </p>
  </>;
}

function PlanCard({ plan, sizes, choose, hosted }: { plan: Plan; sizes: Sizes; choose: (id: string) => void; hosted: boolean }) {
  const largest = sizes.at(-1);
  return <article className="flex min-w-0 flex-col rounded-xl bg-card p-1.5 text-left shadow-(--shadow-surface) ring-1 ring-foreground/10 dark:bg-[color-mix(in_oklab,var(--background),var(--card)_45%)]">
    <header className="relative isolate flex h-[124px] flex-col justify-between overflow-hidden rounded-[calc(var(--radius-xl)-6px)] bg-[#0a0e14] px-5 py-[21px] text-white">
      <PlanArtwork plan={plan.id} />
      <h3 className="text-sm font-medium">{plan.name}</h3>
      <p className="flex items-baseline gap-1.5">
        <strong className="text-[30px] leading-9 font-medium tracking-tight">${plan.dollars}</strong>
        <span className="text-sm text-white/70">/mo</span>
      </p>
    </header>
    <div className="flex-1 divide-y divide-hairline text-[13px] @min-[666px]:@max-[720px]:text-xs leading-5 [&_li]:flex [&_li]:min-h-6 [&_li]:items-center [&_li]:gap-1.5 [&_li>svg]:size-3.5 [&_li>svg]:shrink-0 [&_li>svg]:stroke-[1.5] [&_li>svg]:text-muted-foreground [&_strong]:font-medium">
      <ul className="grid gap-0.5 px-2.5 py-3">
        <li><Clock aria-hidden /><span><strong>{plan.minutes.toLocaleString("en-US")}</strong> machine minutes</span>
          <Detail label={plan.name + " machine hours"}><Usage plan={plan} sizes={sizes} /></Detail>
        </li>
        {hosted ? <>
          <li><FolderGit2 aria-hidden />Private GitHub project</li>
          <li><KeyRound aria-hidden />Your Anthropic API key</li>
        </> : <>
          <li><Users aria-hidden />Unlimited members
            <Detail label={plan.name + " member pricing"}>The monthly price covers the whole workspace. Adding teammates costs nothing extra.</Detail>
          </li>
          <li><KeyRound aria-hidden />Your own model keys
            <Detail label={plan.name + " model billing"}>Connect your model provider in Settings → Accounts. Your provider bills you separately for model usage.</Detail>
          </li>
        </>}
      </ul>
      <ul className="grid gap-0.5 px-2.5 py-3">
        <li><Cpu aria-hidden />{largest ? <span>Up to <strong>{largest.cpu} CPU / {largest.ram} GB</strong></span> : "Machines unavailable"}</li>
        {hosted ? <>
          <li><Cloud aria-hidden />Claude Code on Boat</li>
          {largest && <li><Clock aria-hidden />{sizes.length > 1 && `${sizes[0].weight}–`}{largest.weight}× machine minutes</li>}
        </> : <>
          <li><FolderGit2 aria-hidden />Shared projects</li>
          <li><Cloud aria-hidden />Cloud tasks and Atoms</li>
        </>}
      </ul>
    </div>
    <div className="px-2.5 pt-1 pb-2.5">
      <Button type="button" className="h-7 w-full rounded-md! text-xs" disabled={hosted && !largest} onClick={() => choose(plan.id)}>Get {plan.name}</Button>
    </div>
  </article>;
}

export default function Plans({ catalog, choose, account }: { catalog: Catalog; choose: (id: string) => void; account?: string }) {
  return <section className="@container pt-3 text-center" aria-labelledby="plan-title">
    <h2 id="plan-title" className="text-[22px]! font-medium tracking-tight">Choose a plan</h2>
    <p className="mt-1 text-sm wrap-anywhere text-muted-foreground">{catalog.hosted
      ? <>Polar will charge you monthly for {account}. Anthropic bills model usage separately.</>
      : catalog.sandbox
      ? "Polar sandbox · Test checkout only. No real charges or paid machines."
      : "One monthly subscription for your workspace."}</p>
    <p className="mt-1.5 text-xs text-muted-foreground">Free includes local tasks with your own subscriptions and keys.</p>
    {catalog.preview && <p className="mt-2">Test checkout only. Machines and Cloud Atoms are disabled in this preview.</p>}
    <TooltipProvider delayDuration={180}>
      <div className="mt-6 grid grid-cols-[minmax(0,22rem)] justify-center gap-3 @min-[666px]:grid-cols-3">
        {catalog.plans.map(plan => <PlanCard key={plan.id} plan={plan} choose={choose} hosted={!!catalog.hosted}
          sizes={catalog.sizes.filter(size => sizeAllowed({ plan: plan.id }, size)).sort((a, b) => a.cpu - b.cpu)} />)}
      </div>
    </TooltipProvider>
  </section>;
}
