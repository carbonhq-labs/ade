import { IS_WINDOWS } from "./platform";

export const microphonePermission = IS_WINDOWS
  ? "In Windows Settings › Privacy & security › Microphone, turn on microphone access and allow desktop apps to use it."
  : "Carbon needs microphone access. Turn it on in System Settings › Privacy & Security › Microphone.";

export const noMicrophoneAudio = IS_WINDOWS
  ? "No sound was recorded. Check your input device and desktop app access in Windows Settings › Privacy & security › Microphone."
  : "No sound was recorded. Check microphone access in System Settings › Privacy & Security › Microphone.";
