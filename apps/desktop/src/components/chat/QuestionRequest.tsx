import { Questionnaire as Primitive } from "@shadcn/react/questionnaire";
import { useEffect, useMemo, useRef, useState } from "react";

import {
  Questionnaire,
  QuestionnaireActions,
  QuestionnaireChoice,
  QuestionnaireChoiceDescription,
  QuestionnaireChoices,
  QuestionnaireInput,
  QuestionnaireItem,
  QuestionnaireNext,
  QuestionnairePrevious,
  QuestionnaireProgress,
  QuestionnaireSkip,
  QuestionnaireSubmit,
  QuestionnaireTitle,
} from "@/components/ui/questionnaire";
import { useQuestionComposer } from "@/hooks/useQuestionComposer";
import { questionDrafts, type QuestionDraft } from "@/lib/questionDrafts";
import type { Question } from "@/types/events";

/// The agent asking the reader something, rather than asking to run something.
///
/// Sits where the permission card sits and answers the same way — the harness is
/// blocked on it either way — but it carries no allow or deny. The call is never
/// in question; the filled-in form *is* the answer, and submitting an empty one
/// tells the agent it was ignored.
export default function QuestionRequest({
  requestId,
  composerId,
  questions,
  onAnswer,
  autoFocus = true,
  answered = false,
}: {
  /// What the half-filled form is saved under, so a session switch that
  /// unmounts the card does not take the reader's picks with it.
  requestId: string;
  composerId?: string;
  questions: Question[];
  /// Keyed by each question's verbatim text, because that is the key the
  /// harness matches on. A question the user skipped is absent rather than
  /// empty.
  onAnswer: (answers: Record<string, string>) => void | Promise<boolean>;
  /// Whether the card takes focus on mount. False for a split pane that is
  /// not the focused one — see the effect below.
  autoFocus?: boolean;
  /// Answered from another copy of this card — the task's own, or its Atom's —
  /// and waiting on the decision that retires both.
  answered?: boolean;
}) {
  // One-shot, like the permission card: the reply can only be consumed once, so
  // a second submit during the round trip has nothing to answer.
  const [own, setSent] = useState(false);
  const sent = own || answered;
  const submitting = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  const [draft, setDraft] = useState<QuestionDraft>(() =>
    questionDrafts.get(requestId) ?? { picked: {}, text: {} }
  );
  const index = Math.max(0, questions.findIndex(q => q.question === draft.item));
  const active = questions[index];
  const message = draft.text[active?.question] ?? "";

  function update(next: QuestionDraft) {
    if (sent || submitting.current) return;
    questionDrafts.set(requestId, next);
    setDraft(next);
  }

  function edit(question: Question, value: string) {
    const name = question.question;
    update({
      ...draft,
      text: { ...draft.text, [name]: value },
      picked: question.multiSelect || !value.trim() ? draft.picked : { ...draft.picked, [name]: [] },
    });
  }

  function pick(question: Question, label: string, checked: boolean) {
    const name = question.question;
    const others = question.multiSelect ? (draft.picked[name] ?? []).filter(v => v !== label) : [];
    update({
      ...draft,
      picked: { ...draft.picked, [name]: checked ? [...others, label] : others },
      text: question.multiSelect ? draft.text : { ...draft.text, [name]: "" },
    });
  }

  async function send(value: QuestionDraft) {
    if (sent || submitting.current) return;
    submitting.current = true;
    setSent(true);
    const delivered = await onAnswer(collectAnswers(value, questions));
    if (delivered === false) {
      submitting.current = false;
      setSent(false);
    }
  }

  function advance(value: QuestionDraft) {
    const next = questions[index + 1];
    if (next) update({ ...value, item: next.question });
    else {
      if (value !== draft) update(value);
      void send(value);
    }
  }

  useQuestionComposer(active?.freeText && !sent ? composerId : undefined, {
    key: requestId + "/" + index,
    message,
    focus: autoFocus && !active?.options.length,
    setMessage: value => edit(active, value),
    submit: () => { if (message.trim()) advance(draft); },
  });

  // Nothing is required. Skipping is a real answer here — the harness honours a
  // partial set and only reports "did not answer" for an empty one — and
  // `Skip` renders at all only for an optional question.
  //
  // `choices` is what the shortcut numbers are assigned from, in this order, so
  // it has to be here and not only in the markup below.
  const items = useMemo(
    () =>
      questions.map((question) => ({
        name: question.question,
        required: false,
        choices: question.options.map((option) => ({ value: option.label })),
      })),
    [questions],
  );

  // Focus a choice for the number shortcuts, or the editor for a text-only question.
  const tookFocus = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!autoFocus || !active || tookFocus.current === active.question) return;
    tookFocus.current = active.question;
    // The active item alone: a restored card can open on a later question, and
    // the hidden ones are inert.
    const form = formRef.current?.querySelector("[data-slot=questionnaire-item][data-active]");
    const target =
      form?.querySelector<HTMLInputElement>(
        "[data-slot=questionnaire-choice] input"
      ) ?? form?.querySelector<HTMLTextAreaElement>("[data-slot=questionnaire-input]");

    target?.focus();
  }, [autoFocus, active]);

  return (
    // Narrower than the transcript it sits in. Options are a few words each, so
    // a full-width row leaves most of itself empty and puts the click target a
    // long way from the text naming it. No card chrome: the choices carry their
    // own borders, and a box around boxes reads as a third surface.
    <div className="question-request max-w-md">
      <Questionnaire
        ref={formRef}
        className="gap-3"
        // Numbers rather than letters: an option's label is a word, so a letter
        // badge invites reading it as that word's initial when it isn't.
        shortcuts="numbers"
        items={items}
        item={active?.question}
        onItemChange={item => update({ ...draft, item })}
        onSubmit={event => {
          event.preventDefault();
          void send(draft);
        }}
      >
        {/* One question needs no "1 of 1". */}
        {questions.length > 1 && <QuestionnaireProgress />}

        {questions.map((question, position) => (
          <QuestionnaireItem
            // The harness guarantees question texts are unique within a call,
            // which is what lets the text serve as the form field name — and
            // keying the answer map by it needs no second mapping to drift.
            key={question.question}
            name={question.question}
            // Skipped steps have no form value to validate when the card reopens.
            disabled={position < index && !draft.picked[question.question]?.length && !draft.text[question.question]?.trim()}
            multiple={question.multiSelect}
            className="gap-2"
          >
            {/* `header` is deliberately unrendered. It is a chip-sized label the
                model writes alongside the question — "Indentation" over "Tabs or
                spaces?" — which reads as a heading for a section that isn't
                there, and says nothing the question doesn't. Anything a reader
                must see belongs in the question text; `pi/dialog.rs` puts a
                dialog's title there for exactly that reason.

                `whitespace-pre-line` because that text can be two sentences: a
                pi `confirm` carries a short question and the detail under it,
                and run together on one line the detail reads as part of the
                question. */}
            <QuestionnaireTitle className="text-chat font-medium whitespace-pre-line">
              {question.question}
            </QuestionnaireTitle>

            <QuestionnaireChoices>
              {question.options.map((option) => (
                // The label is the value: the harness has no option ids, and
                // the answer it matches is the label string itself.
                // `min-h-0` drops the component's 44px touch target: this is a
                // desktop app, and an 11-unit floor on a one-word option is most
                // of the row's height doing nothing.
                <QuestionnaireChoice
                  key={option.label}
                  value={option.label}
                  checked={draft.picked[question.question]?.includes(option.label) ?? false}
                  onChange={event => pick(question, option.label, event.target.checked)}
                  disabled={sent}
                  className="min-h-0 py-2"
                >
                  <span className="font-medium">{option.label}</span>
                  {option.description && (
                    <QuestionnaireChoiceDescription>
                      {option.description}
                    </QuestionnaireChoiceDescription>
                  )}
                  {option.preview && (
                    <pre className="mt-1.5 overflow-x-auto rounded-md border border-border px-2.5 py-2 font-mono text-xs">
                      {option.preview}
                    </pre>
                  )}
                </QuestionnaireChoice>
              ))}

              {/* Let the questionnaire validate a composer answer for Next and Enter. */}
              {question.freeText && composerId && draft.text[question.question]?.trim() && (
                <Primitive.Input hidden value={draft.text[question.question]} readOnly />
              )}
              {question.freeText && !composerId && (
                <QuestionnaireInput
                  render={<textarea rows={1} />}
                  aria-label="Another answer"
                  placeholder="Type your answer…"
                  disabled={sent}
                  value={draft.text[question.question] ?? ""}
                  onChange={event => edit(question, event.target.value)}
                  className="field-sizing-content h-auto max-h-40 min-h-10 resize-none py-2 sm:min-h-10"
                  onKeyDown={(event) => {
                    // Enter answers the card — the questionnaire's own handler
                    // sits on the form above and takes it whatever the target —
                    // so a newline needs the other chord, and stopping the
                    // bubble is the only way to leave it to the textarea.
                    if (event.key === "Enter" && event.shiftKey) event.stopPropagation();
                  }}
                />
              )}
            </QuestionnaireChoices>
          </QuestionnaireItem>
        ))}

        {/* A flex row rather than the component's three-column grid. Only ever
            two of these four are visible — Previous and Next hide for a single
            question, Next and Send are mutually exclusive — so the grid is a
            fixed set of tracks holding mostly hidden, `inert` cells, and its
            height comes from the tracks rather than from the buttons in it.
            A row is sized by what is actually in it, which is the property that
            matters here.

            `min-h-0` throughout drops the component's 44px touch targets: those
            are a mobile floor, and on a one-word option or a "Skip" they are
            most of the height doing nothing. */}
        <QuestionnaireActions className="flex min-h-0 items-center justify-end gap-2 sm:min-h-0">
          {answered && !own && <span role="status" className="mr-auto text-ui text-muted-foreground">Answered</span>}
          {/* Pushes the rest right; with it hidden `justify-end` already has. */}
          <QuestionnairePrevious size="sm" disabled={sent} className="mr-auto min-h-0" />
          <QuestionnaireSkip size="sm" disabled={sent} onClick={event => {
            event.preventDefault();
            const name = active.question;
            const cleared = {
              ...draft,
              picked: { ...draft.picked, [name]: [] },
              text: { ...draft.text, [name]: "" },
            };
            advance(cleared);
          }} className="min-h-0" />
          <QuestionnaireNext size="sm" disabled={sent} className="min-h-0" />
          <QuestionnaireSubmit size="sm" disabled={sent} className="min-h-0">
            {composerId && message.trim() ? "Send answer" : "Send"}
          </QuestionnaireSubmit>
        </QuestionnaireActions>
      </Questionnaire>
    </div>
  );
}

// The harness expects multiple selections in option order, with skipped questions absent.
function collectAnswers(draft: QuestionDraft, questions: Question[]): Record<string, string> {
  const answers: Record<string, string> = {};
  for (const { question, options, freeText } of questions) {
    const values = options.map(option => option.label).filter(label => draft.picked[question]?.includes(label));
    const text = freeText && draft.text[question]?.trim();
    if (text) values.push(text);
    if (values.length) answers[question] = values.join(", ");
  }
  return answers;
}
