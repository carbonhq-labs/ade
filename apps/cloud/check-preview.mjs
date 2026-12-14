import assert from "node:assert/strict";
import { secret } from "./store.mjs";

const url = process.env.BETTER_AUTH_URL;
const code = process.env.PREVIEW_CODE;
if (!url || !code) throw new Error("Specify the preview origin and registration code.");
const endpoint = new URL(url).origin;
async function post(path, body, token, status = 200, registration) {
  const result = await fetch(endpoint + "/" + path, { method: "POST", redirect: "error", headers: {
    origin: "tauri://localhost", "content-type": "application/json",
    ...token && { authorization: "Bearer " + token }, ...registration && { "x-carbon-preview": registration },
  }, body: JSON.stringify(body) });
  assert.equal(result.status, status, path + " returned " + result.status);
  if (registration || path === "api/auth/sign-in/email") {
    assert(result.headers.get("access-control-expose-headers")?.includes("set-auth-token"));
    return result.headers.get("set-auth-token");
  }
  return result.json();
}
async function account(name) {
  const email = secret() + "@example.test";
  const password = secret();
  const first = await post("api/auth/sign-up/email", { name, email, password }, null, 200, code);
  assert(first);
  await post("api/auth/sign-out", {}, first);
  const token = await post("api/auth/sign-in/email", { email, password });
  assert(token);
  return (path, body = {}, status) => post(path, body, token, status);
}
async function confirm({ url }) {
  assert.equal(new URL(url).origin, endpoint);
  assert(new URL(url).pathname.startsWith("/fixture/"));
  const result = await fetch(url, { method: "POST", redirect: "error" });
  assert.equal(result.status, 200, "Test checkout failed");
}
const catalog = await (await fetch(endpoint + "/plans")).json();
assert(catalog.preview && catalog.demo && !catalog.compute);
await post("api/auth/sign-up/email", {}, null, 403);
const owner = await account("Test owner");
const member = await account("Test member");
const { id: workspace } = await owner("workspace", { name: "Collaboration test" });
await confirm(await owner("checkout", { workspace, plan: "plus" }));
await owner("create", { workspace }, 503);
await member("sharedList", { workspace }, 403);
await member("join", await owner("invite", { workspace }));
const { id } = await owner("sharedWrite", { workspace, kind: "page", title: "Test", body: "Shared copy" });
assert.equal((await member("sharedRead", { workspace, id })).body, "Shared copy");
const canvas = await member("sharedWrite", { workspace, kind: "canvas", title: "Test canvas" });
const read = async () => (await owner("sharedRead", { workspace, ...canvas })).body;
const previous = await read();
const change = props => {
  const doc = JSON.parse(previous);
  Object.assign(doc.pages[0], props);
  return { workspace, ...canvas, previous, content: JSON.stringify(doc) };
};
await Promise.all([
  member("canvasSave", change({ name: "Cover" })),
  owner("canvasSave", change({ background: "#ffffff" })),
]);
const page = JSON.parse(await read()).pages[0];
assert.equal(page.name, "Cover");
assert.equal(page.background, "#ffffff");
await member("canvasSave", change({ name: "Conflict" }), 409);
await confirm(await owner("portal", { workspace }));
await member("sharedRead", { workspace, id }, 402);
await owner("deleteWorkspace", { workspace, confirm: "Collaboration test" });
await owner("api/auth/sign-out");
await member("api/auth/sign-out");
console.log("Passed registration, sign-in, checkout, invite, shared page, concurrent canvas edits, conflict handling, compute block, cancellation and deletion.");
