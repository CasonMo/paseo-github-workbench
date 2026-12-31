import type { GitHubIdentity } from "../shared/contracts";

// shortcut: drafts only live for the client session and are lost on reload; persist to prefs if they must survive restarts.
const cache = new Map<string, unknown>();

export function draftKey(identity: GitHubIdentity, ...parts: (string | number)[]) {
  return [identity.host, identity.viewer, ...parts].join(":");
}

export function readDraft<T>(key: string): T | undefined {
  return cache.get(key) as T | undefined;
}

export function writeDraft(key: string, value: unknown) {
  cache.set(key, value);
}

export function clearDraft(key: string) {
  cache.delete(key);
}
