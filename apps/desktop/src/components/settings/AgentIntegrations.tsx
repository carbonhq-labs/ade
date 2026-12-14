import { useState } from "react";
import { useMcpLogin } from "@/hooks/useMcpLogin";
import { useMcpServers } from "@/hooks/useMcpServers";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { openCloudSettings, useCloudAccount } from "@/lib/workspaceCloud";

const target = { file: "carbon", project: null } as const;
const tools = [
  { name: "paper", label: "Paper", url: "https://mcp.paper.design", description: "Read and edit designs with your Paper account." },
  { name: "slack", label: "Slack", url: "https://mcp.slack.com/mcp", description: "Search and reply as you. Enter the name of the environment variable containing your Slack MCP user token." },
];

export function AgentIntegrations({ manage }: { manage: () => void }) {
  const { overview, plan } = useCloudAccount();
  const { sources, busy, status, error, save, logout, remove, refresh } = useMcpServers();
  const { states, signIn } = useMcpLogin();
  const [variable, setVariable] = useState("SLACK_USER_TOKEN");
  const [pending, setPending] = useState("");
  const [message, setMessage] = useState("");
  const group = sources?.find(s => s.file === "carbon" && !s.project);
  const act = async (name: string, fn: () => Promise<void>) => {
    setPending(name); setMessage("");
    try { await fn(); }
    catch (e) { setMessage(String(e)); }
    finally { setPending(""); }
  };
  return <section className="settings-section text-ui">
    <h2>Agent connections</h2>
    <div className="settings-card settings-rows">
      {plan && <div data-setting="GitHub" className="flex items-center justify-between gap-2">
        <div>GitHub<p className="text-muted-foreground">Private checkouts and automatic reviews</p></div>
        <Button size="sm" variant="outline" onClick={() => openCloudSettings.emit("accounts")}>{overview?.connections.includes("github") ? "Manage GitHub" : "Connect GitHub"}</Button>
      </div>}
      {tools.map(({ name, label, url, description }) => {
        const server = group?.servers.find(s => s.name === name);
        const state = server && status?.statuses.find(s => s.owner === group?.owner && !s.project && s.name === name)?.status;
        const key = (group?.id ?? "carbon:") + "\n" + name;
        const login = states[key];
        const slack = name === "slack";
        const foreign = server && server.url !== url;
        return <fieldset key={name} data-setting={label} disabled={!sources || !!pending || busy || login?.pending} className="grid gap-2">
          <div className="flex flex-wrap items-center gap-2"><h3 className="mr-auto">{label}</h3>
            {foreign ? <Button variant="outline" size="sm" onClick={manage}>Manage existing server</Button> : server ? <>
              <span className="text-muted-foreground">{login?.pending ? "Waiting for sign-in" : state === "connected" ? "Connected" : state === "failed" ? "Check connection" : state === "needs_auth" ? "Sign in required" : state === "disabled" ? "Disabled" : "Configured"}</span>
              {!slack && state !== "connected" && <Button variant="outline" size="sm" onClick={() => signIn(key, target, name)}>Sign in</Button>}
              <Button variant="outline" size="sm" onClick={() => act(name, async () => {
                if (!slack) await logout(target, name);
                await remove(target, name);
              })}>Disconnect</Button>
            </> : <Button size="sm" variant="outline" disabled={slack && !/^[A-Z_][A-Z_0-9]*$/.test(variable)} onClick={() => act(name, async () => {
              await save(target, null, { name, url, transport: "http", enabled: true, inherited: false, command: null, args: [], env: [],
                headers: slack ? [{ name: "Authorization", value: "Bearer ${" + variable + "}" }] : [] });
              if (!slack) await signIn(key, target, name);
            })}>Connect {label}</Button>}
          </div>
          <p className="text-muted-foreground">{foreign ? "A server with this name already exists." : description}</p>
          {slack && !server && <Input aria-label="Slack token variable name" autoComplete="off" spellCheck={false} value={variable} onChange={e => setVariable(e.target.value)} />}
          {login?.error && <p role="alert" className="text-destructive">{login.error}</p>}
        </fieldset>;
      })}
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-auto text-muted-foreground">Slack and Paper are available to local agents via MCP.</span>
        <Button size="sm" variant="ghost" onClick={refresh}>Refresh</Button>
        <Button size="sm" variant="outline" onClick={manage}>Manage MCP</Button>
      </div>
      {(message || error) && <p role="alert" className="text-destructive">{message || error}</p>}
    </div>
  </section>;
}
