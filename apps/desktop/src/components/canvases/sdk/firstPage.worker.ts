import { firstPage } from "./firstPage";

self.onmessage = ({ data }: MessageEvent<{ id: number; raw: string }>) => {
  try {
    self.postMessage({ id: data.id, doc: firstPage(data.raw) });
  } catch (error) {
    self.postMessage({ id: data.id, error: String(error) });
  }
};
