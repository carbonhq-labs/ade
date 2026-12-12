import type { SVGProps } from "react";

export type StarOutline18Props = SVGProps<SVGSVGElement> & {
  strokeWidth?: number | string;
};

export function StarOutline18({
  strokeWidth = 1.5,
  ...props
}: StarOutline18Props) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={18} height={18} viewBox="0 0 18 18" {...props}><polygon points="9 1.75 11.24 6.289 16.25 7.017 12.625 10.551 13.481 15.54 9 13.185 4.519 15.54 5.375 10.551 1.75 7.017 6.76 6.289 9 1.75" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth}></polygon></svg>
  );
}
