import { createInterface } from "node:readline";
import { releaseRegistry, rpc } from "./src/mcp.ts";
import { WorkspaceStore } from "./src/workspace.ts";

const projectId = process.argv[2];
const store = new WorkspaceStore();
const tools = new Set(["openmotion_get_project", "openmotion_edit_project", "openmotion_list_versions", "openmotion_restore_version"]);

async function answer(request) {
  const { id, method, params } = request;
  if (id === undefined) return null;
  const error = (code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });
  if (method === "tools/call") {
    if (!tools.has(params?.name)) return error(-32602, "This video supports timeline edits and history.");
    const args = params.arguments ?? {};
    if (args.projectId && args.projectId !== projectId) return error(-32602, "This connection is for another project.");
    request = { ...request, params: { ...params, arguments: { ...args, projectId } } };
  } else if (!["initialize", "ping", "tools/list"].includes(method)) {
    return error(-32601, "Method not found");
  }
  const reply = await rpc(request, store, releaseRegistry);
  if (method === "initialize" && reply?.result) {
    reply.result.capabilities = { tools: {} };
    reply.result.instructions = `Edit Carbon video ${projectId}. Read the current revision, version, and complete composition before editing. Keep its media local. Edits appear in the video's Version history.`;
  }
  if (method === "tools/list" && reply?.result) {
    reply.result.tools = reply.result.tools.filter(tool => tools.has(tool.name));
  }
  return reply;
}

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  if (!line.trim()) continue;
  let request;
  try {
    request = JSON.parse(line);
    const reply = await answer(request);
    if (reply) process.stdout.write(JSON.stringify(reply) + "\n");
  } catch (reason) {
    const error = { code: request ? -32603 : -32700, message: String(reason) };
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request?.id ?? null, error }) + "\n");
  }
}
