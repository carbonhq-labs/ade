import { agents } from "./connections.mjs";
import { requireThat } from "./plans.mjs";

const binaries = {
  claude_code: ["claude", "claude.ai/install.sh"],
  codex: ["codex", "chatgpt.com/codex/install.sh"],
  pi: ["pi", "pi.dev/install.sh"],
  fx: ["fx", "fx.sh/setup.sh"],
  vibe: ["vibe-acp", "mistral.ai/vibe/install.sh"],
  grok: ["grok", "x.ai/cli/install.sh"],
};

const base = "http://127.0.0.1:7412";
const path = 'export PATH="$HOME/.local/bin:$HOME/.grok/bin:$HOME/.pi/agent/bin:$HOME/.bun/bin:$PATH"';

export function runtime({ harness = "claude_code", modelProvider = "anthropic" }, token) {
  requireThat(Object.hasOwn(agents, harness) && agents[harness].includes(modelProvider) &&
    (token === undefined || (typeof token === "string" && /^[\w-]+$/.test(token))), "Unsupported connection.");
  token ??= '"$(cat "$HOME/.carbon-gateway")"';
  const [bin, url] = binaries[harness];
  const install = `${path}
    if ! command -v ${bin} >/dev/null; then
      curl -fsSL https://${url} -o /tmp/install-agent.sh
      bash /tmp/install-agent.sh </dev/null >/dev/null 2>&1
    fi
    command -v ${bin} >/dev/null`;
  let env;
  let config;
  switch (harness) {
    case "claude_code":
      env = `ANTHROPIC_BASE_URL=${base} ANTHROPIC_AUTH_TOKEN=${token}`;
      break;
    case "codex":
      env = `OPENAI_BASE_URL=${base}/v1 OPENAI_API_KEY=${token}`;
      config = [".codex", "config.toml", `model_provider = "carbon"
[model_providers.carbon]
name = "Carbon"
base_url = "${base}/v1"
env_key = "OPENAI_API_KEY"
wire_api = "responses"
supports_websockets = false`];
      break;
    case "grok":
      env = `GROK_XAI_API_BASE_URL=${base}/v1 XAI_API_KEY=${token}`;
      break;
    case "vibe":
      env = `MISTRAL_API_KEY=${token}`;
      config = [".vibe", "config.toml", `active_model = "carbon"
enable_model_catalog = false
[[providers]]
name = "carbon"
api_base = "${base}/v1"
api_key_env_var = "MISTRAL_API_KEY"
backend = "mistral"
[[models]]
name = "devstral-latest"
provider = "carbon"
alias = "carbon"`];
      break;
    case "pi": {
      const anthropic = modelProvider === "anthropic";
      const key = anthropic ? "ANTHROPIC_API_KEY" : "OPENAI_API_KEY";
      env = `${key}=${token}`;
      config = [".pi/agent", "models.json", JSON.stringify({ providers: {
        [modelProvider]: { baseUrl: anthropic ? base : base + "/v1", apiKey: key },
      } })];
      break;
    }
    case "fx":
      env = `AI_GATEWAY_API_KEY=${token}`;
      config = [".fx", "settings.json", JSON.stringify({
        provider: "carbon", providers: { carbon: { protocol: "openai-chat-completions",
          base_url: base + "/v1", auth: { type: "bearer", env: "AI_GATEWAY_API_KEY" } } },
        models: { carbon: "openai/gpt-5.4-nano" },
      })];
      break;
  }
  const setup = config ? `mkdir -p "$HOME/${config[0]}"
    printf '%s\\n' '${config[2]}' > "$HOME/${config[0]}/${config[1]}"` : "";
  return { install, launch: `set -e
    umask 077
    ${path}
    ${setup}
    export CARBON_NO_ANALYTICS=1 ${env}
    exec "$HOME/.local/bin/carbon-serve" --port 7317` };
}

export const probeServer = `import errno, socket
with socket.socket() as s:
    s.settimeout(1)
    result = s.connect_ex(("127.0.0.1",7317))
    print({0:"warm", errno.ECONNREFUSED:"cold"}[result])`;

export const checkGateway = `import http.client, socket, time
from pathlib import Path
home = Path.home()
key = (home / ".carbon-gateway").read_text().strip()
for i in range(40):
    try:
        socket.create_connection(("127.0.0.1",7317),1).close()
        token = (home / ".carbon/serve-token").read_text().strip()
        gateway = http.client.HTTPConnection("127.0.0.1",7412,timeout=1)
        gateway.request("GET","/health",headers={"Authorization":"Bearer " + key})
        answer = gateway.getresponse()
        if token and answer.status == 200:
            print(token, answer.read(128).decode())
            break
    except (OSError, http.client.HTTPException):
        pass
    time.sleep(0.5)
else:
    raise SystemExit(1)`;
