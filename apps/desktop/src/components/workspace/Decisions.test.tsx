// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import QuestionRequest from "../chat/QuestionRequest";
import { questions } from "@/hooks/useQuestionComposer";
import { questionDrafts } from "@/lib/questionDrafts";
import type { Question } from "@/types/events";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

const first: Question = {
  question: "How should I proceed?", header: null, freeText: true, multiSelect: false,
  options: ["Review first", "Hold"].map(label => ({ label, description: null, preview: null })),
};
const second = { ...first, question: "Which branch?", options: [] };
const composer = () => questions.answerFor("parent")!;
const type = (text: string) => act(() => composer().setMessage(text));
const submit = () => act(async () => composer().submit());
const container = document.createElement("div");
let root: ReturnType<typeof createRoot>;
const click = (slot: string) => act(() => container.querySelector<HTMLElement>(`[data-slot=questionnaire-${slot}]`)!.click());

function render(items: Question[], composerId: string | undefined = "parent") {
  root = createRoot(container);
  const send = vi.fn().mockResolvedValue(true);
  act(() => root.render(<QuestionRequest requestId="request" composerId={composerId || undefined}
    questions={items} onAnswer={send} autoFocus={false} />));
  return send;
}

afterEach(() => {
  act(() => root.unmount());
  questionDrafts.clear();
});

it("advances from the composer and preserves answers through Previous, Next and minimize", async () => {
  const send = render([first, second]);
  expect(container.querySelector("textarea")).toBeNull();
  click("choice-input");
  type("Check the tests");
  expect(container.querySelector("input:checked")).toBeNull();
  await submit();
  expect(send).not.toHaveBeenCalled();
  expect(composer().message).toBe("");
  type("main");
  click("previous");
  expect(composer().message).toBe("Check the tests");
  click("next");
  expect(composer().message).toBe("main");
  const stale = composer();
  act(() => root.unmount());
  expect(composer()).toBeUndefined();
  const reopened = render([first, second]);
  stale.submit();
  expect(send).not.toHaveBeenCalled();
  expect(composer().message).toBe("main");
  await submit();
  expect(reopened).toHaveBeenCalledWith({ [first.question]: "Check the tests", [second.question]: "main" });
  expect(composer()).toBeUndefined();
});

it("uses the selected option in place of a custom radio answer and skips the next answer", async () => {
  const send = render([first, second]);
  type("Custom");
  click("choice-input");
  expect(composer().message).toBe("");
  click("next");
  type("staging");
  await act(async () => { container.querySelector<HTMLElement>("[data-slot=questionnaire-skip]")!.click(); });
  expect(send).toHaveBeenCalledWith({ [first.question]: "Review first" });
});

it("keeps selections and custom text together on multi-select and allows retry", async () => {
  const send = render([{ ...first, multiSelect: true }]);
  send.mockResolvedValueOnce(false);
  click("choice-input");
  type("  Check logs  ");
  await submit();
  expect(composer().message).toBe("  Check logs  ");
  await submit();
  expect(send).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenLastCalledWith({ [first.question]: "Review first, Check logs" });
});

it("leaves the composer alone on fixed choices", () => {
  render([{ ...first, freeText: false }]);
  expect(composer()).toBeUndefined();
  expect(container.querySelector("textarea")).toBeNull();
});

it("retains an editor for standalone cards without a composer", () => {
  render([first], "");
  expect(composer()).toBeUndefined();
  expect(container.querySelector("textarea")).not.toBeNull();
});

it("omits a skipped step when the next choice is submitted from the card", async () => {
  const send = render([second, first]);
  type("unused");
  click("skip");
  click("choice-input");
  await act(async () => { container.querySelector("form")!.requestSubmit(); });
  expect(send).toHaveBeenCalledWith({ [first.question]: "Review first" });
});

it("never submits twice when Enter and the card button race", async () => {
  const send = render([second]);
  type("main");
  await act(async () => {
    composer().submit();
    composer().submit();
  });
  expect(send).toHaveBeenCalledTimes(1);
});
