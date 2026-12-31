import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import {
  DEFAULT_EXTERNAL_PR_PROMPT, DEFAULT_ISSUE_FOLLOWUP_PROMPT, DEFAULT_ISSUE_PROMPT,
  DEFAULT_PR_FOLLOWUP_PROMPT, DEFAULT_PR_REVIEW_PROMPT,
} from "./prompts";

export * from "./prompts";

export const ALL_REPOS = "*";
export const repoName = z.string().trim().regex(/^\w[\w.-]*\/(?!\.{1,2}$)[\w.][\w.-]*$/).max(256);
const watchName = z.union([z.literal(ALL_REPOS), repoName]);
const authorsSchema = z.string().max(4096).refine(value =>
  value.split(",").every(name => !name.trim() || /^[\w-]+(?:\[bot\])?$/i.test(name.trim()))
).default("");

/** 派发 agent 配置：留空 = Paseo 默认（第一个启用 provider 的默认模型） */
export const agentSettingsSchema = z.object({
  /** provider/model 格式，空 = 默认 */
  provider: z.string().default(""),
  thinkingOptionId: z.string().default(""),
  modeId: z.string().default(""),
  /** 高级配置：JSON 对象，合并进 agent config（options/systemPrompt/toolPolicy/mcpServers 等） */
  advanced: z.string().max(32_768).refine((value) => {
    if (!value.trim()) return true;
    try {
      const parsed: unknown = JSON.parse(value);
      return !!parsed && typeof parsed === "object" && !Array.isArray(parsed);
    } catch {
      return false;
    }
  }).default(""),
});

export type AgentSettings = z.output<typeof agentSettingsSchema>;

export const prReviewSchema = z.object({
  enabled: z.boolean().default(false),
  agent: agentSettingsSchema.default(() => agentSettingsSchema.parse({})),
  prompt: z.string().default(DEFAULT_PR_REVIEW_PROMPT),
  /** 逗号分隔的 author 白名单，空 = 不限 */
  authors: authorsSchema,
  /** 新评论追加给原 agent 的跟进提示词 */
  followUpPrompt: z.string().default(DEFAULT_PR_FOLLOWUP_PROMPT),
});

export const issueHandleSchema = z.object({
  enabled: z.boolean().default(false),
  agent: agentSettingsSchema.default(() => agentSettingsSchema.parse({})),
  prompt: z.string().default(DEFAULT_ISSUE_PROMPT),
  /** 触发 label，空 = 所有新 issue */
  label: z.string().default("agent"),
  authors: authorsSchema,
  followUpPrompt: z.string().default(DEFAULT_ISSUE_FOLLOWUP_PROMPT),
});

export const repoSchema = z.object({
  /** owner/name */
  repo: watchName,
  enabled: z.boolean().default(true),
  pollMinutes: z.number().transform(value => Math.min(1440, Math.max(1, Math.floor(value)))).default(5),
  prReview: prReviewSchema.default(() => prReviewSchema.parse({})),
  issueHandle: issueHandleSchema.default(() => issueHandleSchema.parse({})),
});

const identitySchema = z.object({
  host: z.string().trim().regex(/^[a-z0-9][a-z0-9.-]*(?::\d{1,5})?$/i).toLowerCase(),
  viewer: z.string().trim().regex(/^\w[\w.-]*$/).toLowerCase(),
});
export type GitHubIdentity = z.output<typeof identitySchema>;

export function matchesIdentity(expected: GitHubIdentity, actual?: GitHubIdentity): boolean {
  return expected.host === actual?.host && expected.viewer === actual.viewer;
}

const targetFields = { repo: repoName, kind: z.enum(["pr", "issue"]), number: z.int().positive() };
const target = z.object({ ...targetFields, identity: identitySchema });
export type Target = z.output<typeof target>;

const sessionSchema = target.extend({
  id: z.string().min(1),
  agentId: z.string().min(1),
  workspaceId: z.string().min(1),
  headSha: z.string(),
  archived: z.boolean(),
  external: z.boolean(),
  updatedAt: z.string(),
  configKey: z.string().optional(),
  archiveBlocked: z.boolean().optional(),
  needsPermission: z.boolean().optional(),
  permissionIds: z.array(z.string()).optional(),
});
export type WorkSession = z.output<typeof sessionSchema>;

const commitId = z.string().regex(/^[a-f0-9]{40}$/);

export const runSchema = z.object({
  id: z.string(),
  ...targetFields,
  title: z.string(),
  url: z.string(),
  author: z.string(),
  headSha: z.string().default(""),
  baseSha: z.union([commitId, z.literal("")]).optional(),
  completion: z.enum(["manual", "landed", "closed", "merged"]).optional(),
  landedSha: commitId.optional(),
  /** Legacy values (`awaiting_merge`, `held`, `verdict`, `findings`, `commentPosted`, `merged`, `dismissed`, `writePending`) stay readable for earlier runs; new runs leave them empty. */
  status: z.enum(["running", "awaiting_merge", "held", "blocked", "done", "failed"]),
  verdict: z.string().default(""),
  summary: z.string().default(""),
  findings: z.string().optional(),
  error: z.string().default(""),
  workspaceId: z.string().default(""),
  agentId: z.string().default(""),
  commentPosted: z.boolean().default(false),
  merged: z.boolean().default(false),
  dismissed: z.boolean().default(false),
  /** 外部仓库「我提的 PR」跟进 run：只存分析草稿，不回写不合并 */
  external: z.boolean().default(false),
  identity: identitySchema.optional(),
  sessionId: z.string().optional(),
  purpose: z.enum(["review", "issue", "fix", "draft"]).optional(),
  automatic: z.boolean().optional(),
  messageState: z.enum(["preparing", "creating", "sending", "accepted"]).optional(),
  resultPending: z.boolean().optional(),
  needsPermission: z.boolean().optional(),
  turnId: z.string().optional(),
  pendingTurns: z.array(z.object({
    turnId: z.string().nullable(),
    kind: z.enum(["completed", "failed", "canceled"]),
  })).optional(),
  pendingCommentRefs: z.array(z.object({ id: z.string().min(1), createdAt: z.string() })).optional(),
  writePending: z.boolean().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const inboxGroupSchema = z.enum(["attention", "confirm", "running", "ready", "external", "done"]);
export type InboxGroup = z.output<typeof inboxGroupSchema>;
export const inboxGroups = inboxGroupSchema.options;

export const boardDatePreset = z.enum(["today", "24h", "7d", "30d", "custom", "all"]);
export type BoardDatePreset = z.output<typeof boardDatePreset>;

export const uiPrefsSchema = z.object({
  boardKind: z.enum(["all", "pr", "issue"]).default("all"),
  boardState: z.enum(["open", "closed", "all"]).default("all"),
  boardRepo: z.string().default(""),
  boardDate: boardDatePreset.default("30d"),
  boardSince: z.string().max(10).default(""),
  boardUntil: z.string().max(10).default(""),
  boardCollapsed: z.array(inboxGroupSchema).default((): InboxGroup[] => ["done"]),
  language: z.enum(["auto", "zh", "en"]).default("auto"),
});

/** 外部仓库「我提的 PR」跟进：reviewer 回复时派发 agent 分析意见、起草回复 */
export const externalPrSchema = z.object({
  enabled: z.boolean().default(false),
  prompt: z.string().default(DEFAULT_EXTERNAL_PR_PROMPT),
  agent: agentSettingsSchema.default(() => agentSettingsSchema.parse({})),
});

export const stateSchema = z.object({
  repos: z
    .array(repoSchema)
    .default(() => [
      repoSchema.parse({
        repo: ALL_REPOS,
        enabled: false,
        pollMinutes: 5,
        prReview: { enabled: true },
        issueHandle: { enabled: true },
      }),
    ]),
  runs: z.array(runSchema).default([]),
  sessions: z.array(sessionSchema).default([]),
  commentIds: z.record(z.string(), z.array(z.string())).default({}),
  seen: z.record(z.string(), z.string()).default({}),
  allReposSeeded: z.boolean().default(true),
  /** 看板筛选偏好（记住用户上次的选择） */
  ui: uiPrefsSchema.default(() => uiPrefsSchema.parse({})),
  externalPr: externalPrSchema.default(() => externalPrSchema.parse({})),
});

export type RepoConfig = z.output<typeof repoSchema>;
export type RunRecord = z.output<typeof runSchema>;
export type WorkbenchState = z.output<typeof stateSchema>;

export function repoConfigFor(repos: RepoConfig[], repo: string): RepoConfig | undefined {
  return repos.find(config => config.repo.toLowerCase() === repo.toLowerCase()) ?? repos.find(config => config.repo === ALL_REPOS);
}

export const stateChanged = defineSubscription({
  name: "github-workbench.state.changed",
  input: z.object({}),
  event: z.object({ revision: z.int().nonnegative() }),
});

export const sessionGet = defineRpc({
  name: "github-workbench.session.get",
  input: target,
  output: z.object({ sessions: z.array(sessionSchema) }),
});

const sessionInput = z.object({ sessionId: z.string().min(1), identity: identitySchema });
const body = z.string().trim().min(1).max(65_536);
export const attachmentCount = 8;
export const attachmentBytes = 10 * 1024 * 1024;
export const attachmentName = z.string().trim().min(1).max(255)
  .regex(/^[^/\\:\p{Cc}\u2028\u2029]+$/u).refine(name => name !== "." && name !== "..");
const attachment = z.strictObject({
  name: attachmentName,
  mimeType: z.string().max(128).regex(/^[\w.+-]+\/[\w.+-]+$/).toLowerCase(),
  data: z.base64().min(4).max(Math.ceil(attachmentBytes / 3) * 4),
});
export type ChatAttachment = z.output<typeof attachment>;
const attachments = z.array(attachment).max(attachmentCount).refine(files => files.reduce((size, file) =>
  size + file.data.length / 4 * 3 - (file.data.endsWith("==") ? 2 : file.data.endsWith("=") ? 1 : 0), 0) <= attachmentBytes);

export const sessionSend = defineRpc({
  name: "github-workbench.session.send",
  input: sessionInput.extend({ body: z.string().trim().max(65_536), attachments: attachments.optional() })
    .refine(input => !!input.body || !!input.attachments?.length),
  output: z.object({ ok: z.literal(true) }),
});

export const ghStatusSchema = z.object({
  ok: z.boolean(),
  user: z.string(),
  host: z.string(),
  message: z.string(),
});

export const stateGet = defineRpc({
  name: "github-workbench.state.get",
  input: z.object({}),
  output: z.object({ state: stateSchema, gh: ghStatusSchema, writeEnabled: z.boolean() }),
});

export const repoSave = defineRpc({
  name: "github-workbench.repo.save",
  input: repoSchema.extend({ identity: identitySchema }),
  output: z.object({ state: stateSchema }),
});

export const repoRemove = defineRpc({
  name: "github-workbench.repo.remove",
  input: z.object({ repo: watchName, identity: identitySchema }),
  output: z.object({ state: stateSchema }),
});

export const runAction = defineRpc({
  name: "github-workbench.run.action",
  input: z.object({
    identity: identitySchema,
    runId: z.string(),
    action: z.enum(["skip", "retry", "complete"]),
  }),
  output: z.object({
    state: stateSchema,
    message: z.string(),
    outcome: z.enum(["skipped", "completed", "retried"]),
  }),
});

export const pollNow = defineRpc({
  name: "github-workbench.poll.now",
  input: z.object({ identity: identitySchema }),
  output: z.object({ state: stateSchema, message: z.string() }),
});

export const providerCatalog = defineRpc({
  name: "github-workbench.providers",
  input: z.object({}),
  output: z.object({
    providers: z.array(z.object({
      id: z.string(),
      label: z.string(),
      models: z.array(z.object({
        id: z.string(),
        label: z.string(),
        isDefault: z.boolean().default(false),
        thinkingOptions: z.array(z.object({ id: z.string(), label: z.string() })).default([]),
      })),
      modes: z.array(z.object({ id: z.string(), label: z.string() })).default([]),
      defaultModeId: z.string().default(""),
    })),
  }),
});

export const ghReposList = defineRpc({
  name: "github-workbench.gh.repos",
  input: z.object({ identity: identitySchema }),
  output: z.object({ repos: z.array(z.string()) }),
});

export const ghLabelsList = defineRpc({
  name: "github-workbench.gh.labels",
  input: z.object({ repo: repoName, identity: identitySchema }),
  output: z.object({ labels: z.array(z.string()) }),
});

export const ghCollaboratorsList = defineRpc({
  name: "github-workbench.gh.collaborators",
  input: z.object({ repo: repoName, identity: identitySchema }),
  output: z.object({ users: z.array(z.string()) }),
});

export const boardItemSchema = z.object({
  repo: z.string(),
  kind: z.enum(["pr", "issue"]),
  number: z.number(),
  title: z.string(),
  url: z.string(),
  author: z.string(),
  updatedAt: z.string(),
  state: z.string().default("open"),
  isDraft: z.boolean().default(false),
  labels: z.array(z.string()).default([]),
});

export type BoardItem = z.output<typeof boardItemSchema>;

export const boardList = defineRpc({
  name: "github-workbench.board.list",
  input: z.object({
    identity: identitySchema.optional(),
    kind: z.enum(["all", "pr", "issue"]).default("all"),
    state: z.enum(["open", "closed", "all"]).default("open"),
  }),
  output: z.object({ items: z.array(boardItemSchema), user: z.string(), identity: identitySchema }),
});

export const dispatchItem = defineRpc({
  name: "github-workbench.item.dispatch",
  input: target.extend({
    prompt: z.string().max(65_536).default(""),
    agent: agentSettingsSchema.optional(),
    purpose: z.literal("fix").optional(),
  }).refine(input => !input.purpose || input.kind === "pr"),
  output: z.object({ state: stateSchema, message: z.string() }),
});

export const itemDetailSchema = z.object({
  identity: identitySchema,
  repo: z.string(),
  kind: z.enum(["pr", "issue"]),
  number: z.number(),
  title: z.string(),
  body: z.string(),
  url: z.string(),
  author: z.string(),
  state: z.string(),
  labels: z.array(z.string()),
  comments: z.array(z.object({ author: z.string(), body: z.string(), createdAt: z.string() })),
  /** PR 专有 */
  isDraft: z.boolean().default(false),
  mergeable: z.string().default(""),
  reviewDecision: z.string().default(""),
  checks: z.array(z.object({ name: z.string(), status: z.string(), conclusion: z.string() })).default([]),
});

export const itemDetail = defineRpc({
  name: "github-workbench.item.detail",
  input: target,
  output: itemDetailSchema,
});

/** Disabled write path: `writeEnabled` is false and `ghWrite` always blocks; re-enable only after a separate safety review. */
export const itemComment = defineRpc({
  name: "github-workbench.item.comment",
  input: target.extend({ body }),
  output: z.object({ ok: z.boolean() }),
});

export const attentionBadge = defineRpc({
  name: "github-workbench.attention.badge",
  input: z.object({}),
  output: z.object({ count: z.number() }),
});

export const uiPrefsSave = defineRpc({
  name: "github-workbench.ui.save",
  input: uiPrefsSchema.partial().extend({ identity: identitySchema }),
  output: z.object({ ok: z.boolean() }),
});

export const externalPrSave = defineRpc({
  name: "github-workbench.external.save",
  input: externalPrSchema.extend({ identity: identitySchema }),
  output: z.object({ state: stateSchema }),
});
