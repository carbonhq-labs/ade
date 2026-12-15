import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import { field, now, Refusal, requireThat } from "./plans.mjs";
import { credential, maxFile, sensitive } from "./artifactPolicy.mjs";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const limit = 64 * 1024 * 1024;
const unavailable = "This artifact is unavailable.";
const changed = "This artifact changed. Refresh before continuing.";

export const artifactSchema = `
  CREATE TABLE IF NOT EXISTS artifacts(
    id TEXT PRIMARY KEY, workspace TEXT NOT NULL REFERENCES workspaces ON DELETE CASCADE,
    creator TEXT NOT NULL REFERENCES "user", project TEXT REFERENCES projects ON DELETE CASCADE,
    machine TEXT REFERENCES machines ON DELETE CASCADE, name TEXT NOT NULL,
    shared INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL, version INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS artifact_workspace ON artifacts(workspace);
  CREATE INDEX IF NOT EXISTS artifact_machine ON artifacts(machine);
  CREATE TABLE IF NOT EXISTS artifact_versions(
    artifact TEXT REFERENCES artifacts ON DELETE CASCADE, version INTEGER NOT NULL,
    updated INTEGER NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL,
    content TEXT NOT NULL, PRIMARY KEY(artifact,version)
  );
  CREATE TABLE IF NOT EXISTS artifact_requests(
    workspace TEXT REFERENCES workspaces ON DELETE CASCADE, creator TEXT NOT NULL,
    request TEXT NOT NULL, digest TEXT NOT NULL, artifact TEXT NOT NULL,
    PRIMARY KEY(workspace,creator,request)
  );`;

function filename(input) {
  const name = field(input, "file name", 160).normalize("NFC");
  const safe = name.normalize("NFKC");
  requireThat(name.isWellFormed() && !/^[. ]|[. ]$|[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>:"/\\|?*]/u.test(safe) &&
    !/^(?:con|aux|prn|nul|com\d|lpt\d)(?:\.|$)/i.test(safe) && !sensitive.test(safe) && !credential.test(safe),
    "Choose a visible file name without paths or credentials.");
  return name;
}

function validate(bytes) {
  requireThat(Buffer.isBuffer(bytes) && bytes.length <= maxFile, "Choose a file up to 8 MiB.", 413);
  requireThat(!credential.test(bytes.toString("latin1")), "Remove possible credentials before saving this file.");
  return bytes;
}

function upload(content) {
  requireThat(typeof content === "string" && content.length <= Math.ceil(maxFile / 3) * 4, "Choose a file up to 8 MiB.", 413);
  const bytes = Buffer.from(content, "base64");
  requireThat(bytes.toString("base64") === content, "Invalid file content.");
  return validate(bytes);
}

const access = (table, member) => `(${table}.creator=${member} OR ${table}.audience='workspace' OR
  (${table}.audience='specific' AND EXISTS (SELECT 1 FROM grants g WHERE g.resource=${table}.id AND g."user"=${member})))`;

const orphaned = `(NOT EXISTS (SELECT 1 FROM members WHERE members.workspace=artifacts.workspace AND "user"=artifacts.creator)
  OR (project IS NOT NULL AND NOT EXISTS (SELECT 1 FROM projects p WHERE p.id=artifacts.project AND ${access("p", "artifacts.creator")})))`;

export async function revokeArtifacts(store, workspace) {
  await store.run(`UPDATE artifacts SET shared=0,revision=revision+1 WHERE workspace=? AND ${orphaned}`, workspace);
}

export function artifacts(store, fleet, authSecret, capture) {
  const { one, all, run, atomic } = store;
  const key = hkdfSync("sha256", authSecret, "", "carbon/artifacts/v1", 32);
  const identity = hkdfSync("sha256", authSecret, "", "carbon/artifact-requests/v1", 32);
  const context = (a, part) => Buffer.from(JSON.stringify([a.workspace, a.creator, a.id, part]));
  function seal(a, part, bytes) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(context(a, part));
    const content = Buffer.concat([cipher.update(bytes), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), content]).toString("base64");
  }
  function open(a, part, value) {
    try {
      const bytes = Buffer.from(value, "base64");
      const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
      cipher.setAAD(context(a, part));
      cipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]);
    } catch {
      throw new Refusal(409, "Couldn’t verify this artifact.");
    }
  }
  async function visible(workspace, user, where, ...args) {
    const rows = await all(`SELECT a.*,v.size,v.updated,v.sha256 FROM artifacts a
      JOIN artifact_versions v ON v.artifact=a.id AND v.version=a.version
      JOIN members owner ON owner.workspace=a.workspace AND owner."user"=a.creator
      JOIN members viewer ON viewer.workspace=a.workspace AND viewer."user"=?
      LEFT JOIN projects p ON p.id=a.project AND p.workspace=a.workspace
      LEFT JOIN machines m ON m.id=a.machine AND m.workspace=a.workspace AND m.creator=a.creator
      WHERE a.workspace=? AND (a.creator=viewer."user" OR a.shared=1)
      AND (a.project IS NULL OR (${access("p", 'viewer."user"')} AND ${access("p", "a.creator")}))
      AND (a.machine IS NULL OR (m.kind IN ('task','atom') AND m.state NOT IN ('deleted','deleting')
        AND (m.project=a.project OR (m.project IS NULL AND a.project IS NULL)) AND ${access("m", 'viewer."user"')}))
      ${where} ORDER BY v.updated DESC,a.id`, user, workspace, ...args);
    const items = [];
    for (const { workspace, ...row } of rows) {
      row.shared = !!row.shared;
      try {
        row.name = open({ ...row, workspace }, "name", row.name).toString();
      } catch (error) {
        if (!(error instanceof Refusal)) throw error;
        if (row.creator !== user) continue;
        row.name = `Artifact-${row.id.slice(0, 8)}.bin`;
        row.nameUnavailable = true;
      }
      items.push(row);
    }
    return items;
  }
  async function get(workspace, user, id) {
    const [a] = await visible(workspace, user, "AND a.id=?", field(id, "artifact"));
    requireThat(a, unavailable, 404);
    return a;
  }
  async function scope(workspace, user, data, creating) {
    const machine = data.machine == null ? null : field(data.machine, "machine");
    let project = data.project == null ? null : field(data.project, "project");
    if (machine) {
      const m = await fleet.access(workspace, user, machine, creating);
      requireThat(["atom","task"].includes(m.kind) && !["deleted","deleting"].includes(m.state) &&
        (!project || m.project === project), "Choose an accessible machine.", 403);
      project = m.project;
    } else if (project) {
      const p = await one("SELECT * FROM projects WHERE workspace=? AND id=?", workspace, project);
      requireThat(p && await store.allowed(p, user), "You don’t have access to this project.", 403);
    }
    return { project, machine };
  }
  async function usage(workspace) {
    const row = await one(`SELECT COALESCE(SUM(v.size),0) AS used FROM artifact_versions v
      JOIN artifacts a ON a.id=v.artifact WHERE a.workspace=?`, workspace);
    return Number(row.used);
  }
  async function reclaimable(workspace) {
    const rows = await all(`SELECT id,revision,(SELECT SUM(size) FROM artifact_versions WHERE artifact=artifacts.id) AS size
      FROM artifacts WHERE workspace=? AND ${orphaned} ORDER BY id`, workspace);
    if (!rows.length) return;
    const token = createHmac("sha256", identity).update(JSON.stringify(["purge", workspace, rows])).digest("hex");
    return { count: rows.length, size: rows.reduce((n, row) => n + Number(row.size), 0), token };
  }
  async function append(a, bytes) {
    const version = a.version + 1;
    requireThat(version <= 20, "This file has 20 versions. Save a new artifact.", 409);
    requireThat(await usage(a.workspace) + bytes.length <= limit, "Artifact storage is full. Delete an artifact to free space.", 409);
    await run("INSERT INTO artifact_versions VALUES(?,?,?,?,?,?)", a.id, version, now(), bytes.length, hash(bytes), seal(a, version, bytes));
    await run("UPDATE artifacts SET version=?,revision=revision+1 WHERE id=?", version, a.id);
    return get(a.workspace, a.creator, a.id);
  }
  async function create(workspace, creator, data) {
    const { machine, project } = await scope(workspace, creator, data, true);
    const request = field(data.requestId, "request ID");
    const name = filename(data.name);
    const bytes = upload(data.content);
    const digest = createHmac("sha256", identity).update(JSON.stringify([project, machine, name, hash(bytes)])).digest("hex");
    const prior = await one("SELECT * FROM artifact_requests WHERE workspace=? AND creator=? AND request=?", workspace, creator, request);
    if (prior) {
      requireThat(prior.digest === digest, "This upload request changed.", 409);
      return get(workspace, creator, prior.artifact);
    }
    const { count } = await one("SELECT COUNT(*) AS count FROM artifacts WHERE workspace=?", workspace);
    requireThat(Number(count) < 200, "This workspace has 200 artifacts. Delete one before adding another.", 409);
    const a = { id: randomUUID(), workspace, creator, version: 0 };
    await run(`INSERT INTO artifacts(id,workspace,creator,project,machine,name,revision,version) VALUES(?,?,?,?,?,?,0,0)`,
      a.id, workspace, creator, project, machine, seal(a, "name", name));
    await run("INSERT INTO artifact_requests VALUES(?,?,?,?,?)", workspace, creator, request, digest, a.id);
    return append(a, bytes);
  }
  async function read(a, version) {
    requireThat(Number.isSafeInteger(version) && version >= 1 && version <= a.version, "Choose a saved version.");
    const row = await one("SELECT * FROM artifact_versions WHERE artifact=? AND version=?", a.id, version);
    requireThat(row, unavailable, 404);
    const bytes = open(a, version, row.content);
    requireThat(bytes.length === row.size && hash(bytes) === row.sha256, "Couldn’t verify this version.", 409);
    return bytes;
  }
  return async (action, w, user, data) => {
    const workspace = w.id, uid = user.id;
    if (action === "artifactCapture") {
      requireThat(capture, "Saving machine outputs requires a private worker.", 403);
      const path = field(data.path, "project file", 512);
      const name = filename(path.split("/").at(-1));
      const bytes = validate(await fleet.act(w, user, action, { id: data.machine, path }));
      return { name, size: bytes.length, sha256: hash(bytes), content: bytes.toString("base64") };
    }
    return atomic(async () => {
      const current = await store.access(workspace, uid, false, true);
      store.paid(current);
      const owner = current.owner === uid;
      if (action === "artifactList") {
        const { machine, project } = await scope(workspace, uid, data, false);
        const items = machine ? await visible(workspace, uid, "AND a.machine=?", machine)
          : project ? await visible(workspace, uid, "AND a.project=?", project) : await visible(workspace, uid, "");
        return { items, used: owner ? await usage(workspace) : null, limit,
          orphaned: owner && !machine && !project ? await reclaimable(workspace) : undefined };
      }
      if (action === "artifactPurge") {
        requireThat(owner, "Only the workspace owner can free this space.", 403);
        const pending = await reclaimable(workspace);
        requireThat(pending && pending.token === data.token, "The files changed. Review the storage total again.", 409);
        await run(`DELETE FROM artifacts WHERE workspace=? AND ${orphaned}`, workspace);
        return;
      }
      if (action === "artifactCreate") return create(workspace, uid, data);
      const item = await get(workspace, uid, data.id);
      const a = { ...item, workspace };
      if (action === "artifactHistory") return { versions: await all(
        "SELECT version,size,sha256,updated FROM artifact_versions WHERE artifact=? ORDER BY version DESC", a.id) };
      if (action === "artifactRead") {
        const bytes = await read(a, data.version);
        return { name: a.name, version: data.version, size: bytes.length, sha256: hash(bytes), content: bytes.toString("base64") };
      }
      requireThat(uid === a.creator, "Only the author can change this artifact.", 403);
      requireThat(a.revision === data.revision, changed, 409);
      requireThat(!a.nameUnavailable || action === "artifactDelete" || (action === "artifactShare" && data.shared === false),
        "Couldn’t verify the file name. Download a verified version and save a new copy.", 409);
      if (action === "artifactReplace") return append(a, upload(data.content));
      if (action === "artifactRestore") return append(a, await read(a, data.version));
      if (action === "artifactShare") {
        requireThat(typeof data.shared === "boolean", "Choose artifact access.");
        await run("UPDATE artifacts SET shared=?,revision=revision+1 WHERE id=?", Number(data.shared), a.id);
        return get(workspace, uid, a.id);
      }
      requireThat(action === "artifactDelete", "Unknown artifact action.");
      await run("DELETE FROM artifacts WHERE id=?", a.id);
    });
  };
}
