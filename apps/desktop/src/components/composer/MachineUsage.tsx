import { useEffect, useState } from "react";
import { invoke } from "@/lib/transport";

type Reading = { cores: number; cpu: number; memory: [number, number]; disk: [number, number] };
const refreshMs = 1000;
const gb = (kib: number) => Number((kib / 1048576).toFixed(1));
const amount = ([used, total]: number[]) => `${gb(used)} of ${gb(total)} GB`;

function Chart({ label, detail, points }: { label: string; detail: string; points: number[] }) {
  const y = (value: number) => 31 - Math.round(30 * value);
  return <div>
    <div className="flex justify-between"><span>{label}</span><span>{detail}</span></div>
    <svg aria-hidden="true" className="block h-7 w-full" preserveAspectRatio="none" viewBox="0 0 260 32">
      <polyline fill="none" stroke="var(--conversation-action, #4869f6)" strokeWidth="1"
        points={points.length === 1 ? `0,${y(points[0])} 260,${y(points[0])}`
          : points.map((v, i) => `${260 * i / (points.length - 1)},${y(v)}`).join(" ")} />
    </svg>
  </div>;
}

export default function MachineUsage({ server }: { server: string }) {
  const [samples, setSamples] = useState<Reading[]>([]);
  useEffect(() => {
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function sample() {
      const start = performance.now();
      const reading = await invoke<Reading | null>("machine_usage", {}, server).catch(() => null);
      if (closed || !reading) return;
      setSamples(old => [...old.slice(-52), reading]);
      timer = setTimeout(sample, Math.max(0, refreshMs - (performance.now() - start)));
    }
    void sample();
    return () => { closed = true; clearTimeout(timer); };
  }, [server]);
  const last = samples.at(-1);
  if (!last) return null;
  return <div className="grid gap-1.5 pb-3 text-xs tabular-nums text-muted-foreground [&>*]:px-3">
    <p className="-mt-2 pb-0.5">{last.cores} vCPU · {gb(last.memory[1])} GB · {gb(last.disk[1])} GB disk</p>
    <div className="flex justify-between border-y py-2"><span>Refresh</span><span>{refreshMs / 1000}s</span></div>
    <Chart label="CPU" detail={Math.round(last.cpu * 100) + "%"} points={samples.map(s => s.cpu)} />
    <Chart label="Memory" detail={amount(last.memory)} points={samples.map(s => s.memory[0] / s.memory[1])} />
    <div className="flex justify-between"><span>Disk</span><span>{amount(last.disk)}</span></div>
    <div className="mx-3 h-1.5 overflow-hidden rounded-full bg-foreground/10 px-0!">
      <div className="h-full bg-[#4869f6]" style={{ width: last.disk[0] / last.disk[1] * 100 + "%" }} />
    </div>
  </div>;
}
