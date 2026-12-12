import type { ComponentType, ReactNode, SVGProps } from "react";
import {
  Atom as AtomIcon, Boxes, CircleDot, File as FileIcon, FileText, LoaderCircle, MessageSquare, MessagesSquare, PenTool, Plug, X,
} from "lucide-react";

import { ClipboardCheckGlyph18 } from "@/components/icons/nucleo";
import { formatSize, previewKind, referenceOpensTab, type BoardFile, type ParsedReference, type ReferenceKind } from "@/lib/board/context";
import { OPENS_TAB } from "@/lib/newTabIntent";
import { fileSrc } from "@/lib/transport";
import { cn } from "@/lib/utils";

/// A file on its way to the board: drawn as a chip until `board_attach` answers.
export type PendingFile = { key: string; name: string };

/// A message's files: images as thumbnails, videos as players, a PDF as its
/// first page, anything else as a chip. In the composer each takes a remove
/// button and the drawings shrink, so a tray of ten still leaves room to type.
export function BoardFiles({ files, pending = [], onRemove, compact }: {
  files: readonly BoardFile[];
  pending?: readonly PendingFile[];
  onRemove?: (id: string) => void;
  compact?: boolean;
}) {
  if (!files.length && !pending.length) return null;
  return (
    <div className={cn("board-files", compact && "board-files-compact")} aria-label="Attachments">
      {files.map((file) => (
        <BoardFileTile key={file.id} file={file} compact={compact}
          remove={onRemove && <button type="button" className="board-file-remove" aria-label={`Remove ${file.name}`}
            onClick={() => onRemove(file.id)}><X /></button>} />
      ))}
      {pending.map((file) => (
        <span key={file.key} className="board-chip board-file-chip" aria-busy="true">
          <LoaderCircle className="animate-spin" />{file.name}
        </span>
      ))}
    </div>
  );
}

function BoardFileTile({ file, compact, remove }: { file: BoardFile; compact?: boolean; remove?: ReactNode }) {
  const kind = previewKind(file);
  const caption = `${file.name}, ${formatSize(file.size)}`;
  if (kind === "image" && file.path) {
    return <figure className="board-file board-file-media" title={caption}>
      <img src={fileSrc(file.path)} alt={file.name} loading="lazy" draggable={false} />
      {remove}
    </figure>;
  }
  if (kind === "video" && file.path) {
    return <figure className="board-file board-file-media" title={caption}>
      {/* The composer shows a still; a post plays it where it sits. */}
      <video src={fileSrc(file.path)} controls={!compact} muted={compact} preload="metadata" aria-label={file.name} />
      {remove}
    </figure>;
  }
  if (kind === "pdf" && file.preview) {
    return <figure className="board-file board-file-pdf" title={caption}>
      <img src={fileSrc(file.preview)} alt={`First page of ${file.name}`} loading="lazy" draggable={false} />
      <figcaption><FileText />{file.name}</figcaption>
      {remove}
    </figure>;
  }
  return <span className="board-chip board-file-chip" title={caption}>
    <FileIcon />{file.name}<span className="text-muted-foreground">{formatSize(file.size)}</span>
    {remove}
  </span>;
}

type Icon = ComponentType<SVGProps<SVGSVGElement>>;

const REFERENCE_ICONS: Record<ReferenceKind, Icon> = {
  page: FileText,
  issue: CircleDot,
  task: ClipboardCheckGlyph18 as Icon,
  thread: MessagesSquare,
  canvas: PenTool,
  mcp: Plug,
  skill: Boxes,
  session: MessageSquare,
  atom: AtomIcon,
};

export function ReferenceIcon({ kind }: { kind: ReferenceKind }) {
  const Icon = REFERENCE_ICONS[kind];
  return <Icon aria-hidden />;
}

/// A mention of a Carbon thing inside a post's text. A button when something
/// can open it, else the same chip at rest.
export function BoardReferenceChip({ reference, children, onOpen }: {
  reference: ParsedReference;
  children: ReactNode;
  onOpen?: (reference: ParsedReference) => void;
}) {
  const body = <><ReferenceIcon kind={reference.kind} />{children}</>;
  return onOpen
    ? <button type="button" {...(referenceOpensTab(reference.kind) ? OPENS_TAB : {})} className="board-chip board-ref-chip"
      data-kind={reference.kind} onClick={() => onOpen(reference)}>{body}</button>
    : <span className="board-chip board-ref-chip" data-kind={reference.kind}>{body}</span>;
}
