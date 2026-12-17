// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { PendingAsk } from "@/lib/transcript";
import { questions, useQuestionComposer } from "./Decisions";

it("routes a typed answer to the child that asked it and retires stale callbacks", async () => {
  const root = createRoot(document.createElement("div"));
  const send = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const question = { question: "How should I proceed?", freeText: true };
  const ask = { type: "questions_asked", requestId: "r1", questions: [question] } as PendingAsk;
  function Composer({ current }: { current?: PendingAsk }) {
    useQuestionComposer("parent", current, send, "child");
    return null;
  }
  try {
    act(() => root.render(<Composer current={ask}/>));
    const answer = questions.answerFor("parent")!;
    expect(await answer("hold")).toBe(false);
    expect(await answer("review first")).toBe(true);
    expect(send).toHaveBeenLastCalledWith("child", "r1", { "How should I proceed?": "review first" });
    for (const current of [undefined, { type: "permission_requested" },
      { ...ask, questions: [question, question] }, { ...ask, questions: [{ ...question, freeText: false }] }]) {
      act(() => root.render(<Composer current={current as PendingAsk | undefined}/>));
      expect(questions.answerFor("parent")).toBeUndefined();
    }
    expect(await answer("merge")).toBe(false);
    expect(send).toHaveBeenCalledTimes(2);
  } finally {
    act(() => root.unmount());
  }
});
