import { randomUUID } from "node:crypto";
import { field, requireThat } from "./plans.mjs";
import { now } from "./store.mjs";

export async function saveLabels(store, workspace, id, labels) {
  if (!labels) return;
  const list = values => {
    requireThat(Array.isArray(values) && values.length <= 30, "Choose up to 30 labels.");
    return [...new Set(values.map(value => field(value, "label", 48)))];
  };
  const clean = { folders: list(labels.folders), tags: list(labels.tags) };
  await store.run("INSERT INTO task_labels VALUES(?,?,?)", id, workspace, JSON.stringify(clean));
}

export function transcript(store, w, uid, action, data) {
  return store.atomic(async () => {
    store.paid(await store.access(w.id, uid, false, true));
    if (action === "transcriptCreate") {
      const id = randomUUID();
      await store.run("INSERT INTO transcripts VALUES(?,?,?,?,'private','[]',?)", id, w.id, uid, field(data.name, "task", 80), now());
      await store.share(w, uid, id, data.audience, data.users);
      await saveLabels(store, w.id, id, data.labels);
      return { id };
    }
    const id = field(data.id, "task");
    const item = await store.one("SELECT * FROM transcripts WHERE id=? AND workspace=?", id, w.id);
    requireThat(item && await store.allowed(item, uid), "You don’t have access to this task.", 403);
    if (action === "transcriptRead") return { messages: JSON.parse(item.messages) };
    requireThat(item.creator === uid, "Only the creator can change this transcript.", 403);
    if (action === "transcriptDelete") {
      await store.run("DELETE FROM grants WHERE resource=?", id);
      await store.run("DELETE FROM task_labels WHERE resource=?", id);
      await store.run("DELETE FROM transcripts WHERE id=?", id);
      return;
    }
    requireThat(action === "transcriptSync" && Array.isArray(data.messages), "Expected a transcript.");
    const messages = data.messages.map(({ role, text }) => {
      requireThat(["user", "assistant", "tool", "output"].includes(role) && typeof text === "string", "Check transcript.");
      return { role, text };
    });
    await store.run("UPDATE transcripts SET messages=?,updated=? WHERE id=?", JSON.stringify(messages), now(), id);
  });
}
