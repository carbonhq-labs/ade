export const MESSAGE_REACTIONS = {
  thumbsup: { glyph: "👍", label: "Thumbs up" },
  heart: { glyph: "❤️", label: "Heart" },
  tada: { glyph: "🎉", label: "Party popper" },
  eyes: { glyph: "👀", label: "Eyes" },
  white_check_mark: { glyph: "✅", label: "Check mark" },
  rocket: { glyph: "🚀", label: "Rocket" },
};

export type MessageReaction = keyof typeof MESSAGE_REACTIONS;

export function isMessageReaction(value: string): value is MessageReaction {
  return Object.hasOwn(MESSAGE_REACTIONS, value);
}

export const MESSAGE_REACTION_CHOICES = Object.keys(MESSAGE_REACTIONS).filter(isMessageReaction);
