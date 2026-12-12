// Text is walked rather than read off `innerText`, whose line breaks follow layout.
function walkText(node: Node): { text: string; endsOnBreak: boolean } {
  let text = "";
  let endsOnBreak = false;
  const walk = (n: Node) => {
    for (const child of n.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        const data = (child as Text).data;
        text += data;
        if (data) endsOnBreak = false;
      } else if (child.nodeName === "BR") {
        text += "\n";
        endsOnBreak = true;
      } else {
        // A block the browser opened for a new line starts one, unless it opens the text.
        if ((child.nodeName === "DIV" || child.nodeName === "P") && text && !text.endsWith("\n")) text += "\n";
        walk(child);
      }
    }
  };
  walk(node);
  return { text, endsOnBreak };
}

/** The text of a box edited in place, without the trailing `<br>` that only shows an empty last line. */
export function plainText(node: Node): string {
  const { text, endsOnBreak } = walkText(node);
  return endsOnBreak ? text.slice(0, -1) : text;
}

/** The box's text without the extra newline the browser adds to show an empty last line after Enter. */
export function withoutFiller(text: string, prev: string, before: { start: number; end: number } | undefined, e?: InputEvent): string {
  if (!text.endsWith("\n")) return text;
  const at = before ?? { start: prev.length, end: prev.length };
  // Chromium reports a line break typed as text with no data.
  const added =
    e?.inputType === "insertLineBreak" || e?.inputType === "insertParagraph" ? "\n" : e?.inputType === "insertText" ? (e.data ?? "\n") : null;
  if (added !== null) {
    const expected = prev.slice(0, at.start) + added + prev.slice(at.end);
    return text === expected + "\n" ? expected : text;
  }
  if (e?.inputType.startsWith("delete") && text.endsWith("\n\n") && !prev.endsWith("\n\n") && text.length <= prev.length) return text.slice(0, -1);
  return text;
}

/** The selection inside `el` as offsets into `plainText(el)`, or undefined when it lies elsewhere. */
export function selectionIn(el: HTMLElement): { start: number; end: number } | undefined {
  const sel = el.ownerDocument.getSelection();
  if (!sel?.rangeCount) return;
  const range = sel.getRangeAt(0);
  if (!el.contains(range.startContainer) || !el.contains(range.endContainer)) return;
  const offset = (container: Node, at: number) => {
    const before = el.ownerDocument.createRange();
    before.selectNodeContents(el);
    before.setEnd(container, at);
    return walkText(before.cloneContents()).text.length;
  };
  return { start: offset(range.startContainer, range.startOffset), end: offset(range.endContainer, range.endOffset) };
}
