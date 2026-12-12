import type { SVGProps } from "react";

export type BullseyeOutline18Props = SVGProps<SVGSVGElement> & {
  strokeWidth?: number | string;
};

export function BullseyeOutline18({
  strokeWidth = 1.5,
  ...props
}: BullseyeOutline18Props) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={18} height={18} viewBox="0 0 18 18" {...props}><circle cx="9" cy="9" r="7.25" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth}></circle><circle cx="9" cy="9" r="4.25" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth}></circle><circle cx="9" cy="9" r="1.25" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth} data-color="color-2"></circle></svg>
  );
}
