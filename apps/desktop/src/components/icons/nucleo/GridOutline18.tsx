import type { SVGProps } from "react";

export type GridOutline18Props = SVGProps<SVGSVGElement> & {
  strokeWidth?: number | string;
};

export function GridOutline18({
  strokeWidth = 1.5,
  ...props
}: GridOutline18Props) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={18} height={18} viewBox="0 0 18 18" {...props}><rect x="2.75" y="2.75" width={4.5} height={4.5} rx="1" ry="1" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth}></rect><rect x="10.75" y="2.75" width={4.5} height={4.5} rx="1" ry="1" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth} data-color="color-2"></rect><rect x="2.75" y="10.75" width={4.5} height={4.5} rx="1" ry="1" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth} data-color="color-2"></rect><rect x="10.75" y="10.75" width={4.5} height={4.5} rx="1" ry="1" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth}></rect></svg>
  );
}
