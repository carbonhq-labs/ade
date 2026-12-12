import type { SVGProps } from "react";

export type SlideshowOutline18Props = SVGProps<SVGSVGElement> & {
  strokeWidth?: number | string;
};

export function SlideshowOutline18({
  strokeWidth = 1.5,
  ...props
}: SlideshowOutline18Props) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={18} height={18} viewBox="0 0 18 18" {...props}><circle cx="5" cy="16" r="1" fill="currentColor" data-color="color-2" data-stroke="none"></circle><circle cx="13" cy="16" r="1" fill="currentColor" data-color="color-2" data-stroke="none"></circle><circle cx="9" cy="16" r="1.25" fill="currentColor" data-color="color-2" data-stroke="none"></circle><rect x="1.75" y="2.75" width={14.5} height={10} rx="2" ry="2" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth}></rect></svg>
  );
}
