import { useEffect, useRef } from "react";
import { Platform } from "react-native";

export type KeyEvent = {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  target?: unknown;
  preventDefault(): void;
};

type WebGlobal = {
  addEventListener(type: string, fn: (event: KeyEvent) => void): void;
  removeEventListener(type: string, fn: (event: KeyEvent) => void): void;
  document?: { querySelector(selector: string): unknown };
};

function isTyping(target: unknown) {
  if (!target || typeof target !== "object") return false;
  const node = target as { tagName?: string; isContentEditable?: boolean };
  return node.tagName === "INPUT" || node.tagName === "TEXTAREA" || !!node.isContentEditable;
}

export function useHotkeys(enabled: boolean, onKey: (event: KeyEvent) => void) {
  const callback = useRef(onKey);
  callback.current = onKey;
  useEffect(() => {
    if (!enabled || Platform.OS !== "web") return;
    const web = globalThis as unknown as WebGlobal;
    if (typeof web.addEventListener !== "function") return;
    const listener = (event: KeyEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || isTyping(event.target)) return;
      if (web.document?.querySelector('[role="dialog"], [aria-modal="true"]')) return;
      callback.current(event);
    };
    web.addEventListener("keydown", listener);
    return () => web.removeEventListener("keydown", listener);
  }, [enabled]);
}
