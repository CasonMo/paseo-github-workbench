import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { repoName, type GitHubIdentity } from "../shared/contracts";
export { repoName };

const execFileAsync = promisify(execFile);

/** Public comments on viewer-owned repositories are the only plugin-side GitHub write; everything else stays blocked. */
export const writeEnabled: boolean = true;

export class WriteBlocked extends Error {
  constructor(code: "IDENTITY_MISMATCH" | "WRITE_BLOCKED" = "IDENTITY_MISMATCH") {
    super(code);
  }
}

export function ghHost(): string {
  const host = (process.env.GH_HOST || "github.com").toLowerCase();
  if (!/^[a-z0-9][a-z0-9.-]*(?::\d{1,5})?$/.test(host)) throw new WriteBlocked();
  return host;
}

async function gh(args: readonly string[]): Promise<string> {
  const env = Object.assign(Object.create(process.env) as NodeJS.ProcessEnv, {
    GH_HOST: ghHost(), GH_PROMPT_DISABLED: "1", GH_DEBUG: undefined, DEBUG: undefined,
  });
  try {
    const { stdout } = await execFileAsync("gh", [...args], { maxBuffer: 8 * 1024 * 1024, env });
    return stdout;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      throw new Error("GitHub CLI (gh) 未安装或不在 daemon 的 PATH 中。");
    }
    throw new Error("GitHub CLI 请求失败，请检查登录状态、仓库和权限。");
  }
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("无法解析 GitHub 响应。");
  }
}

export async function ghQuery(host: string, selection: string, variables: Record<string, string | number>) {
  if (host !== ghHost()) throw new WriteBlocked();
  const args = ["api", "graphql", "--hostname", host, "-f", `query=query ${selection}`];
  for (const [key, value] of Object.entries(variables)) {
    args.push(typeof value === "number" ? "-F" : "-f", `${key}=${value}`);
  }
  return parseJson(await gh(args));
}

export async function cloneRepo(repo: string, dest: string): Promise<string> {
  if (!repoName.safeParse(repo).success || !dest || dest.startsWith("-")) throw new WriteBlocked();
  return gh(["repo", "clone", `${ghHost()}/${repo}`, dest]);
}

export async function ghWrite(identity: GitHubIdentity, args: readonly string[]): Promise<string> {
  if (identity.host !== ghHost()) throw new WriteBlocked("WRITE_BLOCKED");
  return gh(args);
}
