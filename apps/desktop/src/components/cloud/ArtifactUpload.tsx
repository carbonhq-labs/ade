import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { FolderOpen, LockKeyhole, Upload } from "lucide-react";
import FileIcon from "@/components/FileIcon";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { formatBytes } from "@/lib/format";
import { looksSecret } from "@/lib/wake";
import { request, type Machine, type Workspace } from "@/lib/workspaceCloud";

export type Artifact = {
  nameUnavailable?: boolean;
  id: string; name: string; creator: string; project: string | null; machine: string | null;
  shared: boolean; revision: number; version: number; size: number; updated: number; sha256: string;
};
export type Source = { name: string; content: string; size: number };

function preview(content: string) {
  try {
    const start = atob(content.slice(0, 16));
    const type = start.startsWith("\x89PNG\r\n\x1a\n") ? "png" : start.startsWith("\xff\xd8\xff") ? "jpeg"
      : /^GIF8[79]a/.test(start) ? "gif" : start.startsWith("RIFF") && start.slice(8) === "WEBP" ? "webp" : null;
    if (type) return { image: `data:image/${type};base64,${content}` };
    const limit = 128 * 1024;
    const truncated = content.length > limit;
    const bytes = Uint8Array.from(atob(content.slice(0, limit)), c => c.charCodeAt(0));
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: truncated });
    if (!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) return { text, truncated };
  } catch { return null; }
}

export function ArtifactPreview({ source }: { source: Source }) {
  const data = useMemo(() => preview(source.content), [source.content]);
  const [broken, setBroken] = useState(false);
  return <div className="grid h-[clamp(10rem,36dvh,17rem)] grid-cols-1 grid-rows-1 overflow-auto overscroll-contain rounded-lg border border-border bg-background has-[img]:p-2">
    {data?.image && !broken ? <img alt={source.name} draggable={false} src={data.image} onError={() => setBroken(true)}
      className="m-auto max-h-full rounded-md object-contain outline -outline-offset-1 outline-black/10 dark:outline-white/10" />
      : data?.text ? <pre className="p-3 text-xs leading-5 select-text">{data.text}
        {data.truncated && <span className="block text-muted-foreground">Preview truncated.</span>}
      </pre> : <p className="m-auto text-muted-foreground">{source.size ? "No preview available" : "Empty file"}</p>}
  </div>;
}

const sensitive = /(?:^|[._ -])(?:node_modules|credentials?|secrets?|passwords?|tokens?|id_rsa|id_ed25519|id_dsa|id_ecdsa|env|pem|key|p8|p12|pfx|jks|keystore|npmrc|pypirc|netrc|ssh|aws)(?:[._ -]|$)/i;

function invalid(name: string) {
  const normalized = name.normalize("NFKC");
  return !name || name.length > 160 || /^[. ]|[. ]$|[\\/:*?"<>|\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(normalized)
    || sensitive.test(normalized) || looksSecret(normalized);
}

type UploadProps = {
  capture: boolean; remaining: number; cancel: () => void; done: (item: Artifact) => void;
} & ({ file?: never; w: Workspace; m?: Machine; revalidate: () => void } | { file: Artifact; workspace: string; sharing: string; failed: (e: unknown) => void });

export function ArtifactUpload(props: UploadProps) {
  const { file, remaining, cancel, done } = props;
  const workspace = file ? props.workspace : props.w.id;
  const machine = file ? file.machine : props.m?.id;
  const [project, setProject] = useState("");
  const [path, setPath] = useState("");
  const [source, setSource] = useState<Source>();
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const picker = useRef<HTMLInputElement>(null);
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const valid = path.split("/").every(part => !invalid(part));
  const projects = file || machine ? [] : props.w.projects.filter(p => !p.archived);
  const projectValid = !project || projects.some(p => p.id === project);
  const quota = source && source.size > remaining;
  async function choose(local?: File) {
    setError("");
    setSource(undefined);
    setPending(local ? "Reading file…" : "Reading from machine…");
    try {
      const name = local?.name.trim() ?? path.split("/").pop()!;
      if (invalid(name)) throw new Error("Choose a non-sensitive file with a plain, visible name of up to 160 characters.");
      if (local && local.size > 8 * 1048576) throw new Error("Choose a file up to 8 MiB.");
      if (local) {
        const bytes = new Uint8Array(await local.arrayBuffer());
        let binary = "";
        for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
        setSource({ name, size: local.size, content: btoa(binary) });
      } else {
        setSource(await request<Source>("artifactCapture", { workspace, machine, path }));
      }
      setRequestId(crypto.randomUUID());
    } catch (e) { setError(e instanceof Error ? e.message : "Couldn’t read that file."); }
    finally { setPending(""); }
  }
  async function save() {
    if (!source || pending || quota || !projectValid) return;
    setError("");
    setPending("Saving…");
    try {
      const { name, content } = source;
      const item = file
        ? await request<Artifact>("artifactReplace", { workspace, id: file.id, revision: file.revision, content })
        : await request<Artifact>("artifactCreate", { workspace, machine, project: project || undefined, name, content, requestId });
      if (active.current) done(item);
    } catch (e) {
      if (!active.current) return;
      if (file) props.failed(e);
      else {
        setError(e instanceof Error ? e.message : "Couldn’t save this file.");
        props.revalidate();
      }
    } finally { setPending(""); }
  }
  return <fieldset disabled={!!pending} className="grid min-w-0 grid-cols-1 gap-3">
    <div className="flex flex-wrap items-center gap-2">
      <h3 className="mr-auto font-medium">{file ? "Upload a new version" : "Upload a file"}</h3>
      {!file && !machine && <>
        <span className="text-xs text-muted-foreground">Save to</span>
        <SelectField label="Save to" value={project} className="max-w-56" options={[
          { value: "", label: "Workspace" }, ...projects.map(p => ({ value: p.id, label: p.name || p.repo })),
        ]} onChange={value => { setProject(value); setRequestId(crypto.randomUUID()); }} />
      </>}
    </div>
    <input ref={picker} hidden type="file" aria-label="Local file" onChange={e => {
      const local = e.target.files?.[0];
      e.target.value = "";
      if (local) void choose(local);
    }} />
    <div className="grid grid-cols-1 gap-3 rounded-xl border border-border bg-card p-3">
      <div className="flex items-center gap-3">
        {source ? <>
          <FileIcon path={source.name} className="size-5" />
          <div className="mr-auto grid min-w-0">
            <span className="font-medium wrap-anywhere">{source.name}</span>
            <span className="text-xs text-muted-foreground">{formatBytes(source.size)}</span>
          </div>
        </> : <span className="mr-auto text-muted-foreground">From this device · up to 8 MiB</span>}
        <Button size="sm" variant="outline" onClick={() => picker.current?.click()}><FolderOpen />{source ? "Change file" : "Choose file"}</Button>
      </div>
      {props.capture && !source && <div className="grid gap-1.5 border-t border-border pt-3">
        <span>Or read a file from this machine</span>
        <div className="flex items-center gap-2">
          <span className="font-mono text-xs text-muted-foreground">~/project/</span>
          <Input aria-label="Machine file path" spellCheck={false} placeholder="dist/report.json" value={path} onChange={e => setPath(e.target.value)} />
          <Button size="sm" variant="outline" disabled={!valid} onClick={() => choose()}>Read file</Button>
        </div>
        {path && !valid && <p className="text-xs text-destructive">Use a relative path without hidden or sensitive files.</p>}
      </div>}
      {source && <ArtifactPreview source={source} />}
    </div>
    {file?.shared ? <p className="wrap-anywhere">This adds a version of {file.name}. {props.sharing}</p>
      : <p className="flex items-center gap-1.5 wrap-anywhere text-muted-foreground"><LockKeyhole className="size-3.5 shrink-0" />
        {file ? `This adds a private version of ${file.name}.` : "Only you can see this file until you share it. You can’t move it later."}</p>}
    {(error || quota || !projectValid) && <p role="alert" className="text-destructive">{error || (quota
      ? "Not enough workspace storage. Choose a smaller file." : "Choose a project you can access.")}</p>}
    <div className="flex items-center justify-end gap-2">
      {pending && <p role="status" className="mr-auto text-muted-foreground">{pending}</p>}
      <Button size="sm" variant="ghost" onClick={cancel}>Cancel</Button>
      <Button size="sm" disabled={!source || quota || !projectValid} onClick={save}>
        <Upload />{file ? file.shared ? "Replace and share" : "Save new version" : "Save privately"}
      </Button>
    </div>
  </fieldset>;
}
