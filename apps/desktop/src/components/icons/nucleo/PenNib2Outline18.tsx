import type { SVGProps } from "react";

export type PenNib2Outline18Props = SVGProps<SVGSVGElement> & {
  strokeWidth?: number | string;
};

export function PenNib2Outline18({
  strokeWidth = 1.5,
  ...props
}: PenNib2Outline18Props) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={18} height={18} viewBox="0 0 18 18" {...props}><line x1="2.044" y1="15.956" x2="7.442" y2="10.558" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth} data-color="color-2"></line><path d="M13.93,8.43l-1.88,5.309c-.117,.33-.397,.575-.74,.645l-8.583,1.776c-.528,.109-.996-.358-.886-.886L3.616,6.69c.071-.343,.316-.623,.645-.74l5.309-1.88" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth}></path><path d="M9.25,1.75l-.293,.293c-.391,.391-.391,1.024,0,1.414l5.586,5.586c.391,.391,1.024,.391,1.414,0l.293-.293" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth}></path><circle cx="7.973" cy="10.027" r=".75" fill="currentColor" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth} data-color="color-2"></circle></svg>
  );
}
