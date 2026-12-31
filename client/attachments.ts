import { Platform } from "react-native";
import { attachmentBytes, attachmentCount, attachmentName, type ChatAttachment } from "../shared/contracts";
import { pickWebFiles } from "./web";

export type SelectedFile = {
  name: string;
  size: number;
  mimeType: string;
  read(): Promise<string>;
};

type NativeAsset = { name: string; uri: string; size?: number; mimeType?: string };
type NativeModules = {
  ExpoDocumentPicker?: {
    getDocumentAsync(options: { type: string[]; multiple: boolean; copyToCacheDirectory: boolean }):
      Promise<{ canceled: boolean; assets: NativeAsset[] }>;
  };
  FileSystem?: { FileSystemFile: new (uri: string) => { size: number; base64(): Promise<string> } };
};

export async function pickFiles(): Promise<SelectedFile[] | null> {
  if (Platform.OS === "web") return pickWebFiles();
  const modules = (globalThis as { expo?: { modules?: NativeModules } }).expo?.modules;
  const picker = modules?.ExpoDocumentPicker;
  const LocalFile = modules?.FileSystem?.FileSystemFile;
  if (!picker || !LocalFile) return null;
  const result = await picker.getDocumentAsync({ type: ["*/*"], multiple: true, copyToCacheDirectory: true });
  if (result.canceled) return [];
  return result.assets.map(asset => {
    const file = new LocalFile(asset.uri);
    return {
      name: asset.name, mimeType: asset.mimeType ?? "", size: asset.size ?? file.size,
      read: () => file.base64(),
    };
  });
}

export function fileError(files: SelectedFile[]) {
  if (files.length > attachmentCount || files.reduce((total, file) => total + file.size, 0) > attachmentBytes) {
    return "session.fileLimit";
  }
  if (files.some(file => !attachmentName.safeParse(file.name).success || !Number.isSafeInteger(file.size) || file.size <= 0)) {
    return "session.invalidFile";
  }
}

export async function readAttachments(files: SelectedFile[]): Promise<ChatAttachment[]> {
  try {
    return await Promise.all(files.map(async file => ({
      name: file.name, mimeType: file.mimeType || "application/octet-stream", data: await file.read(),
    })));
  } catch {
    throw new Error("ATTACHMENT_FAILED");
  }
}
