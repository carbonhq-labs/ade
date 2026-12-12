import type { SVGProps } from "react";

export type CircleArrowUpOutline18Props = SVGProps<SVGSVGElement> & {
  strokeWidth?: number | string;
};

export function CircleArrowUpOutline18({
  strokeWidth = 1.5,
  ...props
}: CircleArrowUpOutline18Props) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={18} height={18} viewBox="0 0 18 18" {...props}><polyline points="6.5 8.25 9 5.75 11.5 8.25" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth} data-color="color-2"></polyline><line x1="9" y1="5.75" x2="9" y2="12.25" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth} data-color="color-2"></line><circle cx="9" cy="9" r="7.25" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth}></circle></svg>
  );
}
