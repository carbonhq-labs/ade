import type { SVGProps } from "react";

export type QrcodeOutline18Props = SVGProps<SVGSVGElement> & {
  strokeWidth?: number | string;
};

export function QrcodeOutline18({
  strokeWidth = 1.5,
  ...props
}: QrcodeOutline18Props) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={18} height={18} viewBox="0 0 18 18" {...props}><rect x="2.75" y="2.75" width={5} height={5} rx="1" ry="1" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth}></rect><rect x="10.25" y="2.75" width={5} height={5} rx="1" ry="1" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth}></rect><rect x="2.75" y="10.25" width={5} height={5} rx="1" ry="1" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth}></rect><rect x="4.5" y="4.5" width={1.5} height={1.5} fill="currentColor" data-stroke="none"></rect><rect x="12" y="4.5" width={1.5} height={1.5} fill="currentColor" data-stroke="none"></rect><rect x="4.5" y="12" width={1.5} height={1.5} fill="currentColor" data-stroke="none"></rect><rect x="14.5" y="14.5" width={1.5} height={1.5} fill="currentColor" data-color="color-2" data-stroke="none"></rect><rect x="13" y="13" width={1.5} height={1.5} fill="currentColor" data-color="color-2" data-stroke="none"></rect><rect x="14.5" y="11.5" width={1.5} height={1.5} fill="currentColor" data-color="color-2" data-stroke="none"></rect><rect x="11" y="14.5" width={2} height={1.5} fill="currentColor" data-color="color-2" data-stroke="none"></rect><rect x="9.5" y="11.5" width={1.5} height={3} fill="currentColor" data-color="color-2" data-stroke="none"></rect><rect x="11" y="10" width={3.5} height={1.5} fill="currentColor" data-color="color-2" data-stroke="none"></rect></svg>
  );
}
