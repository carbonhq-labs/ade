import type { SVGProps } from "react";

export type ExternalLinkOutline18Props = SVGProps<SVGSVGElement> & {
  strokeWidth?: number | string;
};

export function ExternalLinkOutline18({
  strokeWidth = 1.5,
  ...props
}: ExternalLinkOutline18Props) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={18} height={18} viewBox="0 0 18 18" {...props}><path d="M4.25,9.25V3.75c0-1.105,.895-2,2-2h6c1.105,0,2,.895,2,2V13.25c0,1.105-.895,2-2,2H7.25" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth}></path><polyline points="7.24 6.75 11.25 6.75 11.25 10.76" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth} data-color="color-2"></polyline><line x1="11.25" y1="6.75" x2="1.75" y2="16.25" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth} data-color="color-2"></line></svg>
  );
}
