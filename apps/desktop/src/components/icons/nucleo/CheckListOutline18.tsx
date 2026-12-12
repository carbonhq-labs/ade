import type { SVGProps } from "react";

export type CheckListOutline18Props = SVGProps<SVGSVGElement> & {
  strokeWidth?: number | string;
};

export function CheckListOutline18({
  strokeWidth = 1.5,
  ...props
}: CheckListOutline18Props) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={18} height={18} viewBox="0 0 18 18" {...props}><polyline points="4.318 10.774 7.059 14.247 15.25 3.753" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth}></polyline><line x1="10" y1="3.75" x2="2.75" y2="3.75" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth} data-color="color-2"></line><line x1="7" y1="7.25" x2="2.75" y2="7.25" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth} data-color="color-2"></line></svg>
  );
}
