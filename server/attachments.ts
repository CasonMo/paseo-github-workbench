import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ChatAttachment } from "../shared/contracts";
import { stateDirectory } from "./store";

export async function prepareAttachments(files: ChatAttachment[], messageId: string) {
  const directory = join(stateDirectory(), "attachments", messageId);
  const images: { mimeType: string; data: string }[] = [];
  const attachments = [];
  const discard = () => rm(directory, { recursive: true, force: true }).catch(() => {});
  try {
    for (const { name, mimeType, data } of files) {
      if (["image/png", "image/jpeg", "image/webp", "image/gif"].includes(mimeType)) {
        images.push({ mimeType, data });
        continue;
      }
      if (!attachments.length) await mkdir(directory, { recursive: true, mode: 0o700 });
      const id = randomUUID();
      const extension = name.match(/\.[a-z0-9]{1,12}$/i)?.[0] ?? "";
      const path = join(directory, id + extension);
      const bytes = Buffer.from(data, "base64");
      await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
      attachments.push({ type: "uploaded_file" as const, id, fileName: name, path, mimeType, size: bytes.length });
    }
    return { options: { images, attachments }, discard };
  } catch {
    await discard();
    throw new Error("ATTACHMENT_FAILED");
  }
}
