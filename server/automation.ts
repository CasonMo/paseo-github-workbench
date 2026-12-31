import { ALL_REPOS, matchesIdentity, repoConfigFor, type GitHubIdentity, type RepoConfig, type Target } from "../shared/contracts";
import { acceptedKey, commentSecond, reviewedItems, saveCursor } from "./cursors";
import { type PaseoApi, dispatch, reconcile } from "./engine";
import { currentIdentity, fetchComments, listIssues, listPullRequests, listRepos, readBoard } from "./github";
import { itemKey, policyVersion, readState, updateState } from "./store";

function authorAllowed(authors: string, login: string): boolean {
  if (!login?.trim()) return false;
  return !authors.trim() || authors.split(",").some(name => name.trim().toLowerCase() === login.toLowerCase());
}

function authoredElsewhere(repo: string, author: string, identity: GitHubIdentity): boolean {
  return repo.split("/")[0].toLowerCase() !== identity.viewer && author.toLowerCase() === identity.viewer;
}

async function followUp(
  paseo: PaseoApi, target: Target, version: number, authors: string, observedSha?: string, external = false,
): Promise<number> {
  const { identity, repo, kind, number } = target;
  const comments = await fetchComments(repo, kind, number, identity);
  if (comments.some(entry => !entry.id?.trim() || !entry.author?.trim() || typeof entry.body !== "string" ||
    !Number.isFinite(Date.parse(entry.createdAt)))) return 0;

  const key = `${itemKey(identity, repo, kind, number)}:comments`;
  const state = await readState();
  if (version !== policyVersion()) return 0;
  const cursor = state.seen[key];
  const boundary = cursor === undefined ? 0 : commentSecond(cursor);
  let ids = state.commentIds[key];
  if (cursor === undefined || !ids) {
    const saved = await updateState(current => {
      if (version !== policyVersion() || current.seen[key] !== cursor) return;
      if (cursor === undefined) {
        saveCursor(current, identity, repo, kind, number, comments);
      } else {
        current.commentIds[key] ??= comments.filter(entry => commentSecond(entry.createdAt) === boundary).map(entry => entry.id);
      }
    });
    if (cursor === undefined || saved.seen[key] !== cursor || !saved.commentIds[key]) return 0;
    ids = saved.commentIds[key];
  }

  const covered = new Set(ids);
  const fresh = comments.filter(entry => {
    const second = commentSecond(entry.createdAt);
    return (second > boundary || (second === boundary && !covered.has(entry.id))) &&
      !entry.body.includes("paseo-github-workbench") && authorAllowed(authors, entry.author) &&
      entry.author.toLowerCase() !== identity.viewer;
  });
  if (!fresh.length) return 0;
  if (external) {
    const pr = (await listPullRequests(repo, identity)).find(item => item.number === number);
    if (!pr?.headRefOid || pr.author?.login?.toLowerCase() !== identity.viewer) return 0;
    observedSha = pr.headRefOid;
  }
  if (version !== policyVersion()) return 0;
  const run = await dispatch(paseo, { ...target, automatic: true, policyVersion: version, observedSha, comments: fresh, external });
  return run ? 1 : 0;
}

function active(config: RepoConfig): boolean {
  return config.enabled && (config.prReview.enabled || config.issueHandle.enabled);
}

export async function pollRepo(paseo: PaseoApi, config: RepoConfig, identity: GitHubIdentity): Promise<number> {
  const { repo, prReview, issueHandle } = config;
  if (repo === ALL_REPOS || !active(config)) return 0;
  const version = policyVersion();
  let started = 0;
  for (const kind of ["pr", "issue"] as const) {
    const policy = kind === "pr" ? prReview : issueHandle;
    if (!policy.enabled || version !== policyVersion()) continue;
    const list = kind === "pr" ? listPullRequests : listIssues;
    const items = await list(repo, identity).catch(() => null);
    if (!items || version !== policyVersion()) continue;
    const label = issueHandle.label.trim().toLowerCase();
    const eligible = items.filter(item => {
      const login = item.author?.login;
      if (!login || !authorAllowed(policy.authors, login)) return false;
      if (kind === "pr") {
        return !item.isDraft && item.headRefOid?.trim() && !authoredElsewhere(repo, login, identity) &&
          login.toLowerCase() !== identity.viewer;
      }
      return !label || item.labels.some(entry => entry.name.toLowerCase() === label);
    });

    const state = await readState();
    const baseline = `${itemKey(identity, repo, kind, 0)}:baseline`;
    if (!state.seen[baseline]) {
      await updateState(current => {
        if (current.seen[baseline] || version !== policyVersion()) return;
        for (const item of eligible) {
          current.seen[`${itemKey(identity, repo, kind, item.number)}:initial`] = kind === "pr" ? item.headRefOid! : "";
        }
        current.seen[baseline] = "1";
      });
      continue;
    }

    const reviewed = kind === "pr" ? reviewedItems(state.seen) : undefined;
    for (const item of eligible) {
      if (version !== policyVersion()) return started;
      const target = { repo, kind, number: item.number, identity };
      const sha = kind === "pr" ? item.headRefOid! : "";
      const accepted = acceptedKey(identity, repo, kind, item.number, sha, false);
      if (state.seen[accepted] === "1") {
        started += await followUp(paseo, target, version, policy.authors, sha || undefined).catch(() => 0);
        continue;
      }
      const key = itemKey(identity, repo, kind, item.number);
      if (state.seen[`${key}:initial`] === sha && !reviewed?.has(key)) continue;
      const run = await dispatch(paseo, { ...target, automatic: true, policyVersion: version, observedSha: sha || undefined })
        .catch(() => null);
      if (run) started++;
    }
  }
  return started;
}

const lastPoll = new Map<string, number>();
let ticking = false;

export async function tick(paseo: PaseoApi, force = false, expected?: GitHubIdentity): Promise<string> {
  if (ticking) return "上一轮轮询尚未结束";
  ticking = true;
  try {
    const identity = await currentIdentity(expected);
    const initial = await readState(identity);
    if (!force && !initial.repos.some(active) && !initial.externalPr.enabled &&
        !initial.sessions.some(session => matchesIdentity(identity, session.identity) && !session.archived)) return "idle";
    const board = await readBoard(identity, "all", "all", false).catch(() => null);
    const completionKey = itemKey(identity, ALL_REPOS, "issue", 0);
    const checkOpen = force || Date.now() - (lastPoll.get(completionKey) ?? 0) >= 120_000;
    await reconcile(paseo, identity, board?.filter(item => item.state === "closed" || item.state === "merged") ?? [], checkOpen);
    if (checkOpen) lastPoll.set(completionKey, Date.now());
    const version = policyVersion();
    const { repos, externalPr } = await readState(identity);
    const names = new Set(repos.map(config => config.repo.toLowerCase()));
    names.delete(ALL_REPOS);
    const global = repos.find(config => config.repo === ALL_REPOS);
    if (global && active(global)) {
      for (const repo of await listRepos(identity).catch(() => [])) names.add(repo.toLowerCase());
    }
    const due = (key: string, minutes: number) => {
      const previous = lastPoll.get(key);
      return force || previous === undefined || Date.now() - previous >= minutes * 60_000;
    };
    let started = 0;
    for (const repo of names) {
      const config = repoConfigFor(repos, repo);
      if (!config || !active(config) || version !== policyVersion()) continue;
      const key = itemKey(identity, repo, "pr", 0);
      if (!due(key, config.pollMinutes)) continue;
      started += await pollRepo(paseo, { ...config, repo }, identity);
      if (version === policyVersion()) lastPoll.set(key, Date.now());
    }

    const externalKey = itemKey(identity, ALL_REPOS, "pr", 0);
    if (externalPr.enabled && board && due(externalKey, 5)) {
      for (const { repo, kind, number, author, state } of board) {
        if (kind !== "pr" || state !== "open" || !authoredElsewhere(repo, author, identity)) continue;
        const config = repoConfigFor(repos, repo);
        if (config && config.repo !== ALL_REPOS && !config.enabled) continue;
        if (version !== policyVersion()) break;
        started += await followUp(paseo, { repo, kind, number, identity }, version, "", undefined, true).catch(() => 0);
      }
      if (version === policyVersion()) lastPoll.set(externalKey, Date.now());
    }
    return started ? `新派发 ${started} 个任务` : "没有新任务";
  } finally {
    ticking = false;
  }
}
