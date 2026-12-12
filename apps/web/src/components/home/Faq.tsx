"use client";

import { posthog } from "@/lib/posthog";
import { Section } from "@/components/home/Section";

export function Faq({ questions = FAQ }: { questions?: [string, string][] }) {
  return (
    <Section id="faq" className="py-20">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: faqSchema(questions) }} />
      <div className="flex flex-col gap-10 lg:flex-row lg:gap-24">
        <div className="flex shrink-0 flex-col gap-3 lg:w-72">
          <h2 className="font-sans text-[28px] leading-[32px] font-light tracking-[-0.03em] text-white sm:text-[36px] sm:leading-[40px] light:text-[#0A0A0A]">
            Frequently Asked Questions
          </h2>
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-px">
          {questions.map(([q, a]) => (
            <Item key={q} question={q} answer={a} />
          ))}
        </div>
      </div>
    </Section>
  );
}

const FAQ: [string, string][] = [
  [
    "What is Carbon?",
    "Carbon is a Mac app for working with coding agents. Give each agent a task, follow several sessions at once, and review code changes beside the conversation.",
  ],
  [
    "Is Carbon free?",
    "Yes. Carbon is free and open source under the Apache 2.0 license. Any subscription or API charges come from the providers you use.",
  ],
  [
    "Which agents does Carbon support?",
    "Carbon works with Claude Code, Codex, pi, fx, and Grok Build. In Settings → Agents, you can also add agents that support the Agent Client Protocol (ACP).",
  ],
  [
    "Is Carbon safe to use with my Claude subscription?",
    "Carbon runs Anthropic’s official Claude Code CLI. If your plan includes Claude Code, sign in to the CLI with your Claude account. Your usual plan limits apply.",
  ],
  [
    "Does Carbon send my code off my machine?",
    "Your project lives on the Mac or server where you run the session. An agent using a cloud model can send prompts and relevant code to its provider. Carbon’s usage analytics exclude both.",
  ],
  [
    "Does Carbon run on Linux?",
    "Yes. Connect a Linux server over SSH from the Mac app. Your agents run on the server and can keep working when you close your laptop.",
  ],
];

function faqSchema(questions: [string, string][]) {
  return JSON.stringify({
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: questions.map(([name, text]) => ({
      "@type": "Question",
      name,
      acceptedAnswer: { "@type": "Answer", text },
    })),
  }).replace(/</g, "\\u003c");
}

// Height animates through `::details-content` with `interpolate-size`; a
// browser lacking either just toggles, and reduced motion drops the transition.
function Item({ question, answer }: { question: string; answer: string }) {
  return (
    // A shared `name` makes the group exclusive: opening one closes the rest.
    <details
      name="faq"
      className="group bg-[#FFFFFF1A] px-6 py-5 not-open:hover:bg-[#FFFFFF24] light:bg-[#F4F4F5] light:not-open:hover:bg-[#EBEBEB] light:open:bg-[#303030] [interpolate-size:allow-keywords] open:bg-[#303030] details-content:h-0 details-content:overflow-clip open:details-content:h-auto motion-safe:transition-colors motion-safe:details-content:transition-[height,content-visibility] motion-safe:details-content:transition-discrete motion-safe:details-content:duration-300 motion-safe:details-content:ease-out"
    >
      {/* Counted on the click, not on toggle: opening one closes another, and
          that close is no reader's choice. */}
      <summary
        onClick={(e) =>
          posthog.capture("faq_toggle", { question, open: !e.currentTarget.parentElement?.hasAttribute("open") })
        }
        className="flex cursor-pointer list-none items-center justify-between gap-6 [&::-webkit-details-marker]:hidden">
        <span className="text-lg leading-6 tracking-[-0.02em] text-white light:text-[#0A0A0A] light:group-open:text-white">{question}</span>
        {/* A plus whose upright bar turns flat when open, leaving Paper's minus. */}
        <span aria-hidden className="relative size-[11px] shrink-0 text-[#8A8A8A] group-open:text-white">
          <span className="absolute inset-x-0 top-1/2 h-[1.5px] -translate-y-1/2 bg-current" />
          <span className="absolute inset-x-0 top-1/2 h-[1.5px] -translate-y-1/2 rotate-90 bg-current group-open:rotate-0 motion-safe:transition-transform motion-safe:duration-300" />
        </span>
      </summary>
      <p className="pt-2.5 text-[15px] leading-[22px] text-[#FFFFFFCC]">{answer}</p>
    </details>
  );
}
