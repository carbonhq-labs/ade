import { ClosingCards } from "@/components/home/ClosingCards";
import { Title } from "@/components/home/Section";
import { Stripes } from "@/components/home/Stripes";

export function Closing() {
  return (
    <section data-scheme="dark" className="relative flex flex-col overflow-clip bg-[#141414] px-5 pt-[120px] pb-[120px] sm:px-8">
      <Stripes />
      <div data-page-part="intro" className="relative mx-auto w-full max-w-[960px]">
        <Title lead="Your subscription, your favourite harness.">
          <span className="text-white sm:block">Mix and switch freely.</span>
        </Title>

        <div className="mt-10"><ClosingCards /></div>
      </div>
    </section>
  );
}
