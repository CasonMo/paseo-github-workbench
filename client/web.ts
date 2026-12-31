import { Platform } from "react-native";
import type { SelectedFile } from "./attachments";

type FilePicker = (options: { multiple: boolean }) => Promise<{ getFile(): Promise<File> }[]>;
type Transfer = { files: ArrayLike<File>; types: readonly string[] };
type FileEvent = {
  clipboardData?: Transfer;
  dataTransfer?: Transfer;
  preventDefault(): void;
  stopPropagation(): void;
};

function webFile(file: File): SelectedFile {
  return {
    name: file.name, mimeType: file.type, size: file.size,
    read: () => new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = reader.onabort = () => reject(new Error("ATTACHMENT_FAILED"));
      reader.onload = () => {
        const url = reader.result;
        if (typeof url !== "string" || !url.includes(",")) reject(new Error("ATTACHMENT_FAILED"));
        else resolve(url.slice(url.indexOf(",") + 1));
      };
      reader.readAsDataURL(file);
    }),
  };
}

export async function pickWebFiles() {
  if (Platform.OS !== "web") return null;
  const browser = globalThis as { showOpenFilePicker?: FilePicker };
  if (!browser.showOpenFilePicker) return null;
  try {
    const handles = await browser.showOpenFilePicker({ multiple: true });
    return await Promise.all(handles.map(async handle => webFile(await handle.getFile())));
  } catch (error) {
    if ((error as Error).name === "AbortError") return [];
    throw error;
  }
}

export function listenForFiles(view: unknown, receive: (files: SelectedFile[]) => void) {
  if (Platform.OS !== "web" || !view) return;
  const node = view as {
    addEventListener(name: string, action: (event: FileEvent) => void): void;
    removeEventListener(name: string, action: (event: FileEvent) => void): void;
  };
  const over = (event: FileEvent) => {
    if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
  };
  const add = (event: FileEvent) => {
    const files = (event.clipboardData ?? event.dataTransfer)?.files;
    if (!files?.length) return;
    event.preventDefault();
    event.stopPropagation();
    receive(Array.from(files, webFile));
  };
  node.addEventListener("dragover", over);
  node.addEventListener("drop", add);
  node.addEventListener("paste", add);
  return () => {
    node.removeEventListener("dragover", over);
    node.removeEventListener("drop", add);
    node.removeEventListener("paste", add);
  };
}
