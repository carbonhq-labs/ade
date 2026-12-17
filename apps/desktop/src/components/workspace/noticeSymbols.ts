import { ArrowLeftRight, Bot, CirclePause, Cloud, CloudCheck, CloudOff, CloudUpload, Clock3, FolderDown,
  Gauge, Handshake, Laptop, MessagesSquare, MonitorPlay, Moon, Network, RefreshCw, ShieldCheck,
  ShieldOff, TriangleAlert, Unplug, type LucideIcon } from "lucide-react";
import type { Notice } from "@/hooks/useNotices";

export const symbols = {
  cloud: Cloud, ready: CloudCheck, offline: CloudOff, sleep: Moon, reconnect: RefreshCw, unplug: Unplug,
  handoff: ArrowLeftRight, upload: CloudUpload, local: Laptop, agent: Handshake, warning: TriangleAlert,
  preview: MonitorPlay, shared: ShieldCheck, revoked: ShieldOff, limit: Gauge, timeout: Clock3,
  paused: CirclePause, download: FolderDown, threads: Network, message: MessagesSquare, subagent: Bot,
} satisfies Record<string, LucideIcon>;

export type WorkspaceNotice = Notice & { symbol?: keyof typeof symbols; action?: string };
