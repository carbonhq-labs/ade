import type { SVGProps } from "react";

export type PageOutline18Props = SVGProps<SVGSVGElement> & {
  strokeWidth?: number | string;
};

export function PageOutline18({
  strokeWidth = 1.5,
  ...props
}: PageOutline18Props) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={18} height={18} viewBox="0 0 18 18" {...props}><line x1="10.25" y1="6.25" x2="12.25" y2="6.25" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth} data-color="color-2"></line><line x1="5.75" y1="9.25" x2="12.25" y2="9.25" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth} data-color="color-2"></line><line x1="5.75" y1="12.25" x2="12.25" y2="12.25" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth} data-color="color-2"></line><rect x="1.75" y="2.75" width={14.5} height={12.5} rx="2" ry="2" transform="translate(18 0) rotate(90)" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth}></rect><rect x="5.75" y="4.75" width={1.5} height={1.5} fill="currentColor" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth} data-color="color-2"></rect></svg>
  );
}
