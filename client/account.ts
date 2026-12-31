import { useQueryClient } from "@tanstack/react-query";
import { createContext, useContext } from "react";
import type { BoardItem, GitHubIdentity, WorkbenchState } from "../shared/contracts";

export const RECHECK_MS = 90_000;
export const hostKey = (hostId: string) => ["paseo-github-workbench", hostId];
export const itemKey = (item: Pick<BoardItem, "repo" | "kind" | "number">) =>
  `${item.repo.toLowerCase()}:${item.kind}:${item.number}`;

export type AccountData = {
  hostId: string;
  identity: GitHubIdentity;
  state: WorkbenchState;
  writeEnabled: boolean;
};

export const Account = createContext<(AccountData & {
  savePrefs(patch: Partial<WorkbenchState["ui"]>): void;
}) | null>(null);

export function useAccount() {
  const account = useContext(Account);
  const client = useQueryClient();
  if (!account) throw new Error("Missing Account provider");
  const root = hostKey(account.hostId);
  const scope = [...root, "account", account.identity];
  const refresh = (...queries: ("board" | "detail" | "sessions")[]) => {
    void client.invalidateQueries({ queryKey: [...root, "state"] });
    for (const query of queries) void client.invalidateQueries({ queryKey: [...scope, query] });
  };
  return { ...account, scope, refresh };
}
