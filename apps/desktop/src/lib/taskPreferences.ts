import { useSyncExternalStore } from "react";
import { readLocalStorage, writeLocalStorage } from "@/hooks/useLocalStorage";
import { channel } from "./channel";

export type MidTurn = "steer" | "queue" | "newline";
export type TaskPreferences = {
  enter: MidTurn;
  queueKey: MidTurn;
  altEnter: MidTurn;
  desktop: boolean;
  inApp: boolean;
  completed: boolean;
  asking: boolean;
  local: boolean;
  remote: boolean;
  preview: boolean;
  sound: boolean;
  hiddenPages: string[];
};

const key = "carbon.taskPreferences";
export const defaults: TaskPreferences = {
  hiddenPages: [], enter: "steer", queueKey: "queue", altEnter: "newline", desktop: true, inApp: true,
  completed: true, asking: true, local: true, remote: true, preview: true, sound: true,
};
let current = { ...defaults, ...readLocalStorage<Partial<TaskPreferences>>(key, {}) };
const changes = channel<void>();
export const taskPreferences = () => current;
export const useTaskPreferences = () => useSyncExternalStore(changes.subscribe, taskPreferences);
export function setTaskPreferences(change: Partial<TaskPreferences>) {
  current = { ...current, ...change };
  writeLocalStorage(key, current);
  changes.emit();
}
