import type { AgentAccounts } from "@/types/events";

export function cloudAccountState(agent: AgentAccounts | null | undefined) {
  if (!agent || agent.error) return "unknown";
  if (!agent.installed) return "missing";
  if (agent.accounts.some((a) => a.state === "logged_in")) return "connected";
  if (agent.accounts.some((a) => a.state === "logged_out")) return "signed_out";
  // pi lists configured providers only. A fresh installation has no rows.
  return agent.harness === "pi" && !agent.accounts.length ? "signed_out" : "unknown";
}

export const cloudProviders = {
  codex: { name: "Codex", host: "chatgpt.com", title: "Connect your ChatGPT subscription",
    command: "codex login", remote: "codex login --device-auth",
    step: "Choose Sign in with ChatGPT. Complete the sign-in in your browser.",
    help: "https://developers.openai.com/codex/auth" },
  claude_code: { name: "Claude", host: "api.anthropic.com", title: "Connect your Claude subscription",
    command: "claude auth login", remote: "claude auth login",
    step: "Choose your Claude subscription and follow the link in Terminal.",
    help: "https://code.claude.com/docs/en/authentication#generate-a-long-lived-token" },
  grok: { name: "Grok Build", host: "grok.com", title: "Connect your Grok account",
    command: "grok login", remote: "grok login --device-auth",
    step: "Open the link in Terminal and sign in with your Grok account.",
    help: "https://docs.grok.com/build/overview" },
  vibe: { name: "Mistral Vibe", host: "mistral.ai", title: "Connect your Mistral account",
    command: "vibe-acp --setup", remote: "vibe-acp --setup",
    step: "Choose browser sign-in and finish connecting your Mistral account.",
    help: "https://docs.mistral.ai/vibe/code/cli/" },
  pi: { name: "pi", host: "pi.dev", title: "Connect a subscription to pi",
    command: "pi", remote: "pi",
    step: "Type /login in pi, choose Sign in with an account, then select your provider and finish signing in.",
    help: "https://docs.pi.dev/latest/subscriptions" },
  fx: { name: "fx", host: "fx.sh", title: "Connect a subscription to fx",
    command: "fx login", remote: "fx login",
    step: "Choose your provider in Terminal and follow its sign-in instructions.",
    help: "https://fx.sh/docs/getting-started/authentication" },
  github: { name: "GitHub", host: "github.com", title: "Connect your GitHub account",
    command: "gh auth login --hostname github.com --git-protocol https --web",
    remote: "gh auth login --hostname github.com --git-protocol https --web",
    step: "Copy the one-time code from Terminal, open the link and authorize GitHub CLI.",
    help: "https://cli.github.com/manual/gh_auth_login" },
};

export type CloudProvider = keyof typeof cloudProviders;
export const providerIds = Object.keys(cloudProviders) as CloudProvider[];

export type CloudLoginSettings = { disabled: CloudProvider[]; codex: boolean; claude: boolean };
