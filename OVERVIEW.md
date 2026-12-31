# GitHub Workbench

GitHub Workbench is a GitHub workspace inside Paseo. It brings the pull requests and issues you follow into one inbox, dispatches background agents to review pull requests, investigate issues, fix failing checks and answer new comments, and shows each agent's native conversation inside the workbench. You can follow live work, answer permission requests, chat privately, send attachments and confirm the next step without leaving Paseo.

Requires Paseo app and daemon 0.22.4 or newer, Git and the GitHub CLI (`gh`) on the daemon host, and an existing `gh auth login` session. The interface adapts to desktop, web and mobile Paseo clients.

## How it works

- The inbox combines open pull requests and issues from your repositories with pull requests you opened in other repositories. A sidebar badge counts the items that need attention, confirmation or dispatch.
- Dispatching an item creates a background Paseo workspace in an isolated Git worktree (a matching local project or a managed clone made with `gh repo clone`) and starts an agent with the chosen provider, model, thinking effort and permission mode. Background workspaces are hidden from Paseo's default workspace lists. They are not a security boundary: showing background workspaces in Paseo reveals them.
- Each item keeps one long-lived agent session. New comments and new pull request revisions reuse that session when the workspace is clean, idle and verifiable; otherwise a new session is created and the previous conversation stays available. Every dispatch, retry and follow-up is stored as a separate run.
- Default prompts follow four steps: the agent first thanks the reporter or contributor on GitHub, then explains the background. For an issue it locates the root cause without editing files and waits for you to agree before implementing a minimal fix, committing, pushing a branch and opening a pull request. For a pull request it reviews the code and recommends either merging the change or implementing it another way. After you confirm in the session, the agent merges the change and replies that the item is handled.
- The only GitHub write the plugin makes itself is a public comment on a repository you own, posted after you confirm it in the dialog; the server re-verifies the signed-in account and host before posting. Branches, pull requests, merges and other comments are made by the agent through its own `gh` CLI, and the default prompts require your explicit agreement in the session first.

## Setup

- Install the plugin and open GitHub Workbench from the sidebar.
- Sign in with the GitHub CLI on the daemon host. The workbench verifies the signed-in account on every query and never reads, prints or stores GitHub tokens. Set `GH_HOST` to target a GitHub Enterprise host.
- Automation rules start disabled for every account. Review them on the Automation tab, enable the ones you want and save. Settings are stored per GitHub host and account; unbound legacy rules stay disabled until you re-enable and save them.
- Optionally set an issue trigger label (default `agent`) and author allowlists per repository so automation only handles the issues and pull requests you expect.

## Inbox

- Filter by repository, type, state, keyword and update time. Each filter shows its dimension visually and to screen readers. The time range defaults to the past month and offers today, past 24 hours, past 7 days, a custom start and end date, or any time. It applies to every group, including done items. Invalid custom dates are marked field by field and never applied or saved; the previous valid range stays active and the error says it was not applied.
- Groups: needs attention, awaiting confirmation, running, ready to dispatch, external contributions and done. External contributions are listed before done items. Collapse or expand any group; the done group starts collapsed and the choice is remembered per account. The done group shows 20 items at a time with a show more button.
- Empty results offer to clear the query filters or switch to any time. The inbox, controls and status tags follow the Paseo theme. PR and issue descriptions, public comments and run summaries render Markdown with Paseo's Markdown component; embedded images become links and are not fetched.
- Wide screens show the list and the selected item side by side. Narrow screens open the item as its own page and restore the list position on return.
- Desktop shortcuts: `/` focuses search, `J` and `K` move between visible items, `R` refreshes, `1` to `3` switch detail tabs, and `Esc` exits batch mode or returns from a narrow detail page. On desktop, batch mode marks eligible items as done after one confirmation.

## Agent sessions and private chat

- Selecting a dispatched item opens its agent session, rendered with Paseo's native agent chat inside the plugin. Tool calls, messages and permission requests appear there; the plugin removes the built-in composer and provides its own.
- The private composer grows with the draft and scrolls for long messages, and shares the message width. On wide desktop layouts Enter sends and Shift+Enter inserts a line. Add files with the plus button on clients that support a file picker, or drop and paste files on desktop. Remove files before sending or send attachments alone. A message accepts up to 8 non-empty files totaling 10 MiB.
- Messages sent while the agent is working are queued. Ordinary conversation never settles a formal run; only the dispatched turn does. Unsent private messages, public comment drafts and dispatch prompts are kept per account, item and session for the current screen session and are cleared on send or on a full reload.
- Before dispatch, prompts are editable and agent settings (provider, model, thinking effort, permission mode, advanced JSON) are collapsed under Agent settings, which shows the current model. Fixing failed checks is a local repair task and never counts as an approval.
- Undispatched items open on details: author, labels, review state, checks and description come first, followed by the public discussion and a reply box that posts a public comment on repositories you own. All of this sits beside the agent conversation rather than inside it.

## Completion and archival

- Closed issues and closed or merged pull requests are shown as done. For issues in your repositories, the workbench also compares the latest formal run against the remote default branch on refresh and during background polling. A local fix or a posted comment alone is not proof: the run stays under awaiting confirmation until completion is verified. Failures and required interventions need attention.
- The plugin records the clean starting commit of a dispatch, checks workspace HEAD and the local Git reflog for changes made during the run, and reads the default branch commit and tree IDs through viewer-verified GitHub GraphQL. A verified ancestor or an identical full tree can establish completion, including after a squash merge. Unchanged trees and uncertain history do not qualify. No chat text is treated as proof.
- In Runs, retry a failure or mark the latest settled task as done. Completion records its source and, when verified, the remote commit. Marking done does not close an issue, publish a comment or merge; a new dispatch starts a separate result.
- Archival runs separately after completion. Uncommitted files, unpublished commits, busy agents, queued messages, pending permissions or host warnings keep the workspace. An archive failure never reopens the task.

## Automation

- Rules are scoped to the GitHub host and account. A repository rule replaces the global rule for that repository, including an explicit disablement, polling interval, author allowlist and trigger label. Switching a repository rule off dims its child settings, which will not run, and the save confirmation says it will not dispatch.
- The first scan of a repository only establishes a baseline and never dispatches backlog. Later polls consider new revisions, issues and comments; comments written by the signed-in viewer never trigger follow-ups, and pull requests authored by the signed-in viewer are never auto-reviewed.
- Optional external pull request follow-up watches pull requests you opened in other repositories, drafts a reply locally and may make local commits for requested changes; it never comments, pushes or merges.
- Each repository configures PR and issue prompts, author allowlists, an issue trigger label and follow-up prompt templates separately. Prompts are editable content that drive the agent workflow; do not put secrets in them.
- Discovery uses polling, not webhooks. Once the daemon has its Paseo context, closing the screen does not stop scheduling. A moved pull request head, a changed identity or an uncertain delivery stops automatic progress for verification instead of acting on stale state.

## Data, permissions and limits

- The daemon reaches GitHub only through the local `gh` CLI (default `github.com` or the configured host). It reads repository, collaborator, label, PR, issue, comment and check data with GraphQL that verifies the signed-in viewer in the same response, and posts a public comment only after you confirm it on the details page and the same viewer and host are verified again. Search results are cached for 60 seconds per host and account. Git fetches and managed clones use the matching repository remote.
- Titles, bodies and comments are untrusted data. They reach the configured Paseo agent provider inside `<github-data>` boundaries in the task prompt, and the provider processes prompts, tool results and private chat under the provider's own terms. The agent reads the workspace and runs tools under its own permissions; the plugin sends no telemetry and contacts no other network services.
- Settings, session links, run records and deduplication cursors live in `${XDG_STATE_HOME:-~/.local/state}/paseo-github-workbench/state.json` on the daemon host; managed clones live under `repos/` next to it. All active runs and the latest 200 finished runs are kept. Unreadable or corrupt state pauses automation without overwriting the file.
- Paseo stores conversation history. The plugin does not duplicate full chats into its state and keeps only IDs and timestamps for pending comment batches.
- Selected files go to the daemon only on send. PNG, JPEG, GIF and WebP are sent to Paseo as images. Other files are stored with randomized names under `attachments/` in the plugin state directory and passed to the agent as Paseo file attachments. Local copies, including files whose delivery is unconfirmed, stay under `attachments/` until you delete them; the plugin never posts them to GitHub.
- The plugin never enables GitHub-native auto-merge and never merges on its own. Automation and background work run on the daemon host and need that host to stay online.

## Development checks

Use Node.js 24.20 or a compatible version, then run `npm ci`, `npm run typecheck` and `npm test`. Tests use temporary state and offline fixtures. `node -r ./scripts/register.cjs scripts/smoke.ts` runs offline unless `--live` is passed, which reads GitHub with the signed-in account.
