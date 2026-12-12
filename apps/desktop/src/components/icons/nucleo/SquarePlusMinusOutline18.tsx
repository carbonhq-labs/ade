import type { SVGProps } from "react";

export type SquarePlusMinusOutline18Props = SVGProps<SVGSVGElement> & {
  strokeWidth?: number | string;
};

export function SquarePlusMinusOutline18({
  strokeWidth = 1.5,
  ...props
}: SquarePlusMinusOutline18Props) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={18} height={18} viewBox="0 0 18 18" {...props}><path d="M13.25 2.75H4.75C3.6454 2.75 2.75 3.645 2.75 4.75V13.25C2.75 14.355 3.6454 15.25 4.75 15.25H13.25C14.3546 15.25 15.25 14.355 15.25 13.25V4.75C15.25 3.645 14.3546 2.75 13.25 2.75Z" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" fill="none"></path> <path d="M9 5.25V9.25" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" data-color="color-2" fill="none"></path> <path d="M11 7.25H7" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" data-color="color-2" fill="none"></path> <path d="M11 12.25H7" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" data-color="color-2" fill="none"></path></svg>
  );
}
