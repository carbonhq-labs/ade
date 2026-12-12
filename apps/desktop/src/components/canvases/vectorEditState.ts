import { createContext, useContext, useSyncExternalStore } from "react";

/** The tools of point editing, as Figma's vector edit bar names them. */
export type EditTool = "move" | "lasso" | "paint" | "bend" | "cut" | "erase";

/** What point editing has picked: vertices and segments by index into the layer's network. */
export type VectorEditState = { tool: EditTool; vertices: number[]; segments: number[] };

export type VectorEditStore = {
  get(): VectorEditState;
  set(patch: Partial<VectorEditState>): void;
  subscribe(listener: () => void): () => void;
};

/**
 * One per editor, shared by the board, the edit bar and the inspector, so a point picked on the
 * board shows its position in the inspector and a mirroring picked there reshapes it on the board.
 */
export function createVectorEdit(): VectorEditStore {
  let state: VectorEditState = { tool: "move", vertices: [], segments: [] };
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set(patch) {
      state = { ...state, ...patch };
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export const VectorEdit = createContext<VectorEditStore | null>(null);

/** The editor's point-editing store and its current state. */
export function useVectorEdit(): [VectorEditState, VectorEditStore] {
  const store = useContext(VectorEdit);
  if (!store) throw Error("Point editing renders inside EditorRoot.");
  return [useSyncExternalStore(store.subscribe, store.get), store];
}
