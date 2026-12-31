import { matchesIdentity, type GitHubIdentity, type RunRecord, type Target, type WorkbenchState, type WorkSession } from "../shared/contracts";
import { belongsTo } from "./agent";
import { acceptedKey, saveCursor } from "./cursors";
import { itemKey, updateState } from "./store";

const locks = new Map<string, Promise<void>>();

export async function withItem<Result>(target: Target, task: () => Promise<Result>) {
  const key = itemKey(target.identity, target.repo, target.kind, target.number);
  const result = (locks.get(key) ?? Promise.resolve()).then(task);
  const released = result.then(() => {}, () => {});
  locks.set(key, released);
  try {
    return await result;
  } finally {
    if (locks.get(key) === released) locks.delete(key);
  }
}

export function ownedRun(state: WorkbenchState, id: string, identity: GitHubIdentity) {
  const run = state.runs.find(entry => entry.id === id);
  if (!run || !matchesIdentity(identity, run.identity)) throw new Error("IDENTITY_MISMATCH");
  return { ...run, identity };
}

export function currentSession(state: WorkbenchState, sessionId: string, identity: GitHubIdentity) {
  const session = state.sessions.find(entry => entry.id === sessionId);
  if (!session || !matchesIdentity(identity, session.identity) || session.archived) throw new Error("SESSION_UNAVAILABLE");
  if (state.sessions.findLast(entry => belongsTo(session, entry))?.id !== sessionId) throw new Error("SESSION_STALE");
  return session;
}

export function patchRun(id: string, patch: Partial<RunRecord>) {
  return updateState(state => {
    const run = state.runs.find(entry => entry.id === id);
    if (!run) throw new Error("SESSION_UNAVAILABLE");
    Object.assign(run, patch, { updatedAt: new Date().toISOString() });
  });
}

export function accept(state: WorkbenchState, run: RunRecord, session: WorkSession) {
  const { identity, repo, number, kind, external } = session;
  delete state.seen[`${itemKey(identity, repo, kind, number)}:unverified`];
  if (run.purpose !== "fix") {
    state.seen[acceptedKey(identity, repo, kind, number, run.headSha, external)] = "1";
    if (run.pendingCommentRefs) saveCursor(state, identity, repo, kind, number, run.pendingCommentRefs);
  }
  delete run.pendingCommentRefs;
  run.messageState = "accepted";
  session.archiveBlocked = false;
  run.resultPending = false;
  run.error = "";
  session.updatedAt = run.updatedAt = new Date().toISOString();
}
