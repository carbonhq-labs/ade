import { describe, expect, it } from "vitest";
import { formatAtomReply, parseAtomReply } from "./atomReply";

describe("Atom replies", () => {
  it.each(["Can you expand on that?", "", "First line\n\n> my own quote"])("keeps a multiline quote separate from the reply %j", message => {
    const quote = "First paragraph\n\n> nested Markdown\n\nLast paragraph";
    expect(parseAtomReply(formatAtomReply(quote, message))).toEqual({ quote, message });
  });

  it("preserves a reply envelope pasted as plain text", () => {
    const pasted = formatAtomReply("old quote", "old reply");
    expect(parseAtomReply(formatAtomReply(null, pasted))).toEqual({ quote: null, message: pasted });
  });

  it.each(["Ordinary prompt", "Replying to:\n> pasted text\n\nContinue", "> An ordinary blockquote\n\nContinue", "Replying to:\nplain text\n\nContinue"])("preserves ordinary prompt text %j", text => {
    expect(parseAtomReply(text)).toBeNull();
  });
});
