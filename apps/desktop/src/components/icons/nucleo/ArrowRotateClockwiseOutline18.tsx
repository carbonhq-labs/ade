import type { SVGProps } from "react";

export type ArrowRotateClockwiseOutline18Props = SVGProps<SVGSVGElement> & {
  strokeWidth?: number | string;
};

export function ArrowRotateClockwiseOutline18({
  strokeWidth = 1.5,
  ...props
}: ArrowRotateClockwiseOutline18Props) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={18} height={18} viewBox="0 0 18 18" {...props}><path d="M15,13.071c-1.304,1.919-3.505,3.179-6,3.179-4.004,0-7.25-3.246-7.25-7.25S4.996,1.75,9,1.75c3.031,0,5.627,1.86,6.71,4.5" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth} data-color="color-2"></path><polyline points="16.12 3.305 15.712 6.25 12.768 5.843" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth}></polyline></svg>
  );
}
