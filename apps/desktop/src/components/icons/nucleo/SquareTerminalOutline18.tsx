import type { SVGProps } from "react";

export type SquareTerminalOutline18Props = SVGProps<SVGSVGElement> & {
  strokeWidth?: number | string;
};

export function SquareTerminalOutline18({
  strokeWidth = 1.5,
  ...props
}: SquareTerminalOutline18Props) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={18} height={18} viewBox="0 0 18 18" {...props}><rect x="2.75" y="2.75" width={12.5} height={12.5} rx="2" ry="2" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth}></rect><line x1="9.75" y1="12.25" x2="12.25" y2="12.25" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth} data-color="color-2"></line><polyline points="5.75 12.25 8.25 9.75 5.75 7.25" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth} data-color="color-2"></polyline></svg>
  );
}
