import { useLayoutEffect, useRef } from "react";
import { channel } from "@/lib/channel";

export type ComposerAnswer = {
  key: string;
  message: string;
  focus: boolean;
  setMessage: (value: string) => void;
  submit: () => void;
};

const answers = new Map<string, ComposerAnswer>();
const changed = channel<void>();
export const questions = {
  subscribe: changed.subscribe,
  answerFor: (id: string) => answers.get(id),
};

// A child request uses its parent's composer, but the mounted card owns the reply.
export function useQuestionComposer(id: string | undefined, binding: ComposerAnswer) {
  const latest = useRef(binding);
  useLayoutEffect(() => { latest.current = binding; });
  const { key, message, focus } = binding;
  useLayoutEffect(() => {
    if (!id) return;
    const answer: ComposerAnswer = {
      key, message, focus,
      setMessage(value) {
        if (answers.get(id) === answer) latest.current.setMessage(value);
      },
      submit() {
        if (answers.get(id) === answer) latest.current.submit();
      },
    };
    answers.set(id, answer);
    changed.emit();
    return () => {
      if (answers.get(id) === answer) {
        answers.delete(id);
        changed.emit();
      }
    };
  }, [id, key, message, focus]);
}
