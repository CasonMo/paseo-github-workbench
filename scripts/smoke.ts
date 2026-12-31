import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { currentIdentity, listPullRequests, readBoard } from "../server/github";
import { readState, updateState } from "../server/store";
import { repoSchema } from "../shared/contracts";

const root = mkdtempSync(join(tmpdir(), "gwb-smoke-"));
process.env.XDG_STATE_HOME = root;

async function main() {
  const testRepo = repoSchema.parse({ repo: "owner/name", prReview: { enabled: true } });
  await updateState((s) => {
    s.repos.push(testRepo);
  });
  const state = await readState();
  const pushed = state.repos.find((r) => r.repo === "owner/name");
  if (!pushed || pushed.prReview.prompt.length === 0) throw new Error("默认 prompt 未填充");
  if (!pushed.prReview.prompt.includes("先致谢")) throw new Error("默认 prompt 缺少致谢步骤");
  console.log("✓ store roundtrip + 默认值");

  if (process.argv.includes("--live")) {
    const identity = await currentIdentity();
    await listPullRequests("octocat/Hello-World", identity);
    await readBoard(identity, "pr", "open", true);
  }
}

main().finally(() => rmSync(root, { recursive: true, force: true })).catch(() => {
  console.error("Smoke check failed");
  process.exitCode = 1;
});
