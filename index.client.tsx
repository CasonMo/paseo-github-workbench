import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { useRpc, useSubscription } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { hostKey, RECHECK_MS } from "./client/account";
import { Pressable, Text } from "react-native";
import { attentionBadge, stateChanged } from "./shared/contracts";
import { translateNow, useI18n } from "./client/i18n";
import { WorkbenchScreen } from "./client/WorkbenchScreen";

function SidebarItem({ host, currentScreen, openScreen, theme }: PluginSidebarItemProps) {
  const { t } = useI18n();
  const fetchBadge = useRpc(attentionBadge);
  const client = useQueryClient();
  const queryKey = [...hostKey(host.id), "badge"];
  const badge = useQuery({ queryKey, queryFn: () => fetchBadge({}), refetchInterval: RECHECK_MS, gcTime: 0 });
  useSubscription(stateChanged, {}, () => void client.invalidateQueries({ queryKey }));
  const count = badge.isError ? 0 : badge.data?.count ?? 0;
  const active = currentScreen?.screenId === "github-workbench";
  const text = count > 99 ? "99+" : String(count);
  const trailing = count > 0 ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("sidebar.badgeLabel", { n: text })}
      onPress={() => openScreen({ screenId: "github-workbench" })}
      style={({ pressed }) => [
        { minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 5, alignItems: "center", justifyContent: "center", backgroundColor: theme.colors.accent },
        pressed && { opacity: 0.7 },
      ]}
    >
      <Text style={{ color: theme.colors.accentForeground, fontSize: 10, fontWeight: "600" }}>{text}</Text>
    </Pressable>
  ) : undefined;
  return (
    <SidebarRow
      icon="GitPullRequest"
      label={count > 0 ? t("sidebar.badgeLabel", { n: text }) : t("app.title")}
      active={active}
      trailing={trailing}
      onPress={() => openScreen({ screenId: "github-workbench" })}
    />
  );
}

export default function contribute(client: PluginClientContext) {
  client.addScreen({ id: "github-workbench", title: translateNow("app.title"), Component: WorkbenchScreen });
  client.addSidebarHeaderItem({ id: "github-workbench", title: translateNow("app.title"), Component: SidebarItem });
  return () => {};
}
