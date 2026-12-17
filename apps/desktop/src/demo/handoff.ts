export const handoff = {
  branch: "carbon/private-previews",
  title: "Share a private preview with a teammate",
  pullTitle: "Let teammates view and comment on a private preview",
  description: "Owners can share one preview with a teammate and revoke access at any time. Teammates can view the preview and reply without gaining access to the workspace.",
  number: 59,
  head: "74517a9",
  revision: "347dc33",
  url: "http://localhost:5173/preview/forge",
  source: "apps/cloud/src/preview.ts",
  tests: "apps/cloud/tests/preview.test.ts",
  checks: ["TypeScript", "Cloud tests", "Desktop build"],
  prompt: "Try it with Sam in a second session. Check that revoking access works, then ask me before merging.",
  intro: "I’ll open Forge as Sam, send a reply, then revoke the invitation and try the same link again.",
};

export const previewAccess = `export function canView(preview: Preview, user: User) {
  return preview.ownerId === user.id;
}`;

export const sharedAccess = `export function canView(preview: Preview, user: User) {
  if (preview.ownerId === user.id) return true;
  const invite = preview.invites.get(user.id);
  return !!invite && !invite.revoked;
}`;

export const previewTests = `import { expect, it } from "vitest";
import { privatePreview } from "./fixtures";

it("keeps other previews private", async () => {
  const forge = await privatePreview();
  const other = await privatePreview();
  await forge.invite("sam");
  expect(await other.openAs("sam")).toBeDenied();
});

it("rejects a queued reply after revocation", async () => {
  const forge = await privatePreview();
  await forge.invite("sam");
  const reply = forge.queueReply("sam", "Looks good");
  await forge.revoke("sam");
  expect(await reply.send()).toBeDenied();
});
`;
