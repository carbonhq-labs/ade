import type { ReactNode, SVGProps } from "react";

// Nucleo has the grid of four squares and nothing for the other three flows,
// so these are drawn on its 18px grid from that icon's own squares and stroke.
function Flow({ children, ...props }: SVGProps<SVGSVGElement> & { children: ReactNode }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={18} height={18} viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" {...props}>
      {children}
    </svg>
  );
}

const square = { width: 4.5, height: 4.5, rx: 1, ry: 1 };

export function FlowFreeIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <Flow {...props}>
      <rect x="2.75" y="2.75" {...square} />
      <rect x="10.75" y="5.25" {...square} />
      <rect x="5.75" y="10.75" {...square} />
    </Flow>
  );
}

export function FlowVerticalIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <Flow {...props}>
      <rect x="2.75" y="2.75" {...square} />
      <rect x="2.75" y="10.75" {...square} />
      <line x1="13" y1="3" x2="13" y2="15" />
      <polyline points="10.5 12.5 13 15 15.5 12.5" />
    </Flow>
  );
}

export function FlowHorizontalIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <Flow {...props}>
      <rect x="2.75" y="2.75" {...square} />
      <rect x="10.75" y="2.75" {...square} />
      <line x1="3" y1="13" x2="15" y2="13" />
      <polyline points="12.5 10.5 15 13 12.5 15.5" />
    </Flow>
  );
}
