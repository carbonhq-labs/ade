import type { SVGProps } from "react";

export type QuickTimerOutline18Props = SVGProps<SVGSVGElement> & {
  strokeWidth?: number | string;
};

export function QuickTimerOutline18({
  strokeWidth = 1.5,
  ...props
}: QuickTimerOutline18Props) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={18} height={18} viewBox="0 0 18 18" {...props}><polyline points="5.75 11.25 9 9 9 4.75" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth} data-color="color-2"></polyline><path d="m16.0068,7.166c-.8134-3.1143-3.6375-5.416-7.0068-5.416C4.996,1.75,1.75,4.9958,1.75,9s3.246,7.25,7.25,7.25c.6894,0,1.3538-.1023,1.9855-.2822" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth}></path><polygon points="14.9167 13.25 12.25 13.25 14.5 9.75 13.5833 12.75 16.25 12.75 14 16.25 14.9167 13.25" fill="currentColor" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={strokeWidth} data-color="color-2"></polygon></svg>
  );
}
