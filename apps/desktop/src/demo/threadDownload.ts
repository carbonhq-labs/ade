type SavePicker = (options: { suggestedName: string; startIn: "downloads" }) => Promise<{
  name: string;
  createWritable: () => Promise<WritableStream<Blob>>;
}>;

export async function downloadFile(file: File) {
  const browser = window as Window & { showSaveFilePicker?: SavePicker };
  if (!browser.showSaveFilePicker) {
    const link = document.createElement("a");
    link.download = file.name;
    link.href = URL.createObjectURL(file);
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    return { label: "Download started", subject: file.name };
  }
  let handle;
  try {
    handle = await browser.showSaveFilePicker({ suggestedName: file.name, startIn: "downloads" });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") return;
    throw error;
  }
  const writer = (await handle.createWritable()).getWriter();
  try {
    await writer.write(file);
    await writer.close();
  } finally {
    writer.releaseLock();
  }
  return { label: "Downloaded " + handle.name, subject: "Saved to your device" };
}
