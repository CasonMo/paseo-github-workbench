import { matchesIdentity, type BoardItem, type GitHubIdentity, type RunRecord, type Target, type WorkSession } from "../shared/contracts";
import { canComplete } from "../shared/inbox";
import { archiveSession, belongsTo, landedRevision, type PaseoApi } from "./agent";
import { currentIdentity, fetchDefaultBranch, fetchItem } from "./github";
import { itemKey, readState, updateState } from "./store";
import { withItem } from "./tasks";

function verifiable(run: RunRecord, session: WorkSession) {
  return run.kind === "issue" && run.purpose === "issue" && !run.external && !session.external &&
    run.repo.split("/")[0].toLowerCase() === session.identity.viewer &&
    run.messageState === "accepted" && !!run.turnId && !!run.summary && run.status !== "failed" &&
    run.sessionId === session.id && run.agentId === session.agentId && run.workspaceId === session.workspaceId &&
    canComplete(run);
}

export async function completeRun(target: Target, id: string, source: NonNullable<RunRecord["completion"]>, landedSha?: string) {
  await currentIdentity(target.identity);
  await updateState(state => {
    const run = state.runs.findLast(entry => belongsTo(target, entry));
    if (!run || run.id !== id || run.completion || run.status === "running" || run.writePending || run.resultPending) {
      throw new Error("REVIEW_REQUIRED");
    }
    const session = state.sessions.findLast(entry => belongsTo(target, entry));
    if (source === "manual" && (!canComplete(run) || session?.needsPermission || session?.permissionIds?.length)) throw new Error("REVIEW_REQUIRED");
    if (source === "landed" && (!session || session.archived || session.needsPermission || !landedSha || !verifiable(run, session))) {
      throw new Error("SESSION_STALE");
    }
    run.status = "done";
    run.completion = source;
    run.landedSha = landedSha;
    run.updatedAt = new Date().toISOString();
  });
}

async function archive(paseo: PaseoApi, session: WorkSession) {
  const current = await readState();
  const live = current.sessions.find(entry => entry.id === session.id && belongsTo(session, entry));
  if (!live || live.archived || current.runs.some(entry => entry.sessionId === session.id &&
    (entry.status === "running" || entry.resultPending || entry.writePending))) return;
  const archived = await archiveSession(paseo, live);
  if (!archived && session.archiveBlocked) return;
  await updateState(state => {
    const entry = state.sessions.find(record => record.id === session.id);
    if (!entry || entry.archived) return;
    entry.archived = archived;
    entry.archiveBlocked = !archived;
  });
}

export async function reconcileCompletions(paseo: PaseoApi, identity: GitHubIdentity, closed: BoardItem[], checkOpen = true) {
  const state = await readState();
  const key = (entry: BoardItem | RunRecord | WorkSession) => itemKey(identity, entry.repo, entry.kind, entry.number);
  const closing = new Set(closed.filter(item => item.state === "closed" || item.state === "merged").map(key));
  const latest = new Map(state.runs.filter(run => matchesIdentity(identity, run.identity)).map(run => [key(run), run]));
  const branches = new Map<string, ReturnType<typeof fetchDefaultBranch>>();
  for (const session of state.sessions) {
    if (session.archived || !matchesIdentity(identity, session.identity)) continue;
    const run = latest.get(key(session));
    const closedItem = closing.has(key(session));
    if (!closedItem && (!checkOpen || !run || run.sessionId !== session.id || (!run.completion && !verifiable(run, session)))) continue;
    await withItem(session, async () => {
      const current = await readState();
      const live = current.sessions.find(entry => entry.id === session.id && belongsTo(session, entry));
      const record = current.runs.findLast(entry => belongsTo(session, entry));
      if (!live || live.archived || record?.id !== run?.id || record?.status === "running" || record?.writePending || record?.resultPending) return;
      if (record?.completion && record.sessionId === live.id) return archive(paseo, live);
      const { repo, kind, number } = live;
      if (closedItem) {
        const item = await fetchItem(repo, kind, number, identity);
        const status = item.state?.toLowerCase();
        if (status !== "closed" && status !== "merged") return;
        if (record && !record.completion && (!record.sessionId || record.sessionId === live.id)) {
          await completeRun(live, record.id, status);
        }
      } else {
        if (!record || !verifiable(record, live) || current.sessions.findLast(entry => belongsTo(live, entry))?.id !== live.id) return;
        const sha = await landedRevision(paseo, live, record, () => {
          const name = repo.toLowerCase();
          const branch = branches.get(name) ?? fetchDefaultBranch(repo, identity);
          branches.set(name, branch);
          return branch;
        });
        if (!sha) return;
        await completeRun(live, record.id, "landed", sha);
      }
      await archive(paseo, live);
    }).catch(() => {});
  }
}
