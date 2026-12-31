import { useRpc, useSubscription, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ComponentRef, type ReactNode } from "react";
import { Text, View } from "react-native";
import { stateChanged, stateGet, uiPrefsSave } from "../shared/contracts";
import { Account, hostKey, RECHECK_MS, type AccountData } from "./account";
import { Board } from "./Board";
import { errorText, setLanguageMode, useI18n } from "./i18n";
import { RepoSettings } from "./RepoSettings";
import { useKeyboardInset } from "./use-keyboard-inset";
import { Avatar, Chips, ErrorNote, IconBtn, LoadingRow, useUi } from "./ui";

export function WorkbenchScreen(props: PluginScreenProps) {
  return <HostScreen key={props.host.id} {...props} />;
}

function HostScreen({ theme, layout, host }: PluginScreenProps) {
  const [width, setWidth] = useState(0);
  const ui = useUi(theme, layout.compact || width < 820);
  const { t } = useI18n();
  const [tab, setTab] = useState<"board" | "automation">("board");
  const rootRef = useRef<ComponentRef<typeof View>>(null);
  const keyboardInset = useKeyboardInset(rootRef);
  const client = useQueryClient();
  const getState = useRpc(stateGet);
  const root = hostKey(host.id);
  const query = useQuery({
    queryKey: [...root, "state"], queryFn: () => getState({}),
    refetchInterval: RECHECK_MS, refetchOnMount: "always", gcTime: 0, retry: false,
  });
  const data = query.isFetchedAfterMount && !query.isError ? query.data : undefined;
  const gh = data?.gh;
  const identity = gh?.ok && gh.host.trim() && gh.user.trim()
    ? { host: gh.host.trim().toLowerCase(), viewer: gh.user.trim().toLowerCase() }
    : null;
  const subscription = useSubscription(stateChanged, {}, () => {
    void client.invalidateQueries({ queryKey: [...root, "state"] });
    if (identity) void client.invalidateQueries({ queryKey: [...root, "account", identity, "sessions"] });
  });

  return (
    <View ref={rootRef} onLayout={event => setWidth(event.nativeEvent.layout.width)}
      style={[ui.s.grow, { backgroundColor: ui.c.canvas, marginBottom: keyboardInset }]}>
      <View style={[ui.s.row, ui.s.gap8, { paddingHorizontal: ui.compact ? 8 : 16, paddingVertical: ui.compact ? 4 : 8, borderBottomColor: ui.c.border, borderBottomWidth: 1 }]}>
        <View style={ui.s.grow}>
          <Chips ui={ui} value={tab} variant="nav" onChange={setTab} options={[
            { value: "board", label: t("tab.board"), icon: "Inbox" },
            { value: "automation", label: t("tab.automation"), icon: "Zap" },
          ]} />
        </View>
        {identity && !data?.writeEnabled ? (
          <View style={[ui.s.row, ui.s.gap4, { flexShrink: 1, maxWidth: ui.compact ? "44%" : "46%", paddingHorizontal: 8, paddingVertical: 4, borderRadius: 7, backgroundColor: ui.c.badge.warning }]}
            accessible accessibilityLabel={t("app.writeBlocked")}>
            <Icon name="Lock" size={12} color={ui.c.warning} />
            <Text numberOfLines={1} style={[ui.s.tiny, { flexShrink: 1, color: ui.c.warning }]}>{t("app.readOnly")}</Text>
          </View>
        ) : null}
        {!ui.compact && identity ? (
          <View style={[ui.s.row, ui.s.gap8, { maxWidth: "28%", paddingLeft: 12, marginLeft: 4, borderLeftWidth: 1, borderColor: ui.c.border }]}>
            <Avatar ui={ui} name={identity.viewer} size={22} />
            <Text numberOfLines={1} style={[ui.s.muted, { flexShrink: 1 }]}>{identity.viewer} · {identity.host}</Text>
          </View>
        ) : null}
        <IconBtn ui={ui} icon="RefreshCw" label={t("common.refresh")} busy={query.isFetching}
          onPress={() => void client.invalidateQueries({ queryKey: root })} />
      </View>
      {query.isError ? <View style={{ padding: ui.compact ? 12 : 16 }}><ErrorNote ui={ui} message={errorText(query.error, "app.stateError")} onRetry={() => void query.refetch()} /></View>
        : !data ? <LoadingRow ui={ui} />
        : !identity ? <View style={{ padding: ui.compact ? 12 : 16 }}><ErrorNote ui={ui} message={errorText(gh?.message, "app.ghUnauth")} onRetry={() => void query.refetch()} /></View>
        : (
          <AccountProvider key={JSON.stringify(identity)} value={{ hostId: host.id, identity, state: data.state, writeEnabled: data.writeEnabled }}>
            {subscription.status === "closed" || subscription.status === "error" ? (
              <View style={[ui.s.row, ui.s.gap8, { paddingHorizontal: ui.compact ? 12 : 16, paddingVertical: 7, backgroundColor: ui.c.badge.warning }]}>
                <Icon name="Info" size={13} color={ui.c.warning} />
                <Text style={[ui.s.tiny, { flex: 1, color: ui.c.warning }]}>{t("app.offline")}</Text>
              </View>
            ) : null}
            <View style={[ui.s.grow, tab !== "board" && { display: "none" }]}>
              <Board ui={ui} active={tab === "board"} />
            </View>
            {tab === "automation" ? <RepoSettings ui={ui} /> : null}
          </AccountProvider>
        )}
    </View>
  );
}

function AccountProvider({ value, children }: { value: AccountData; children: ReactNode }) {
  const [prefs, setPrefs] = useState(value.state.ui);
  const prefsRef = useRef(prefs);
  const toast = useToast();
  const save = useRpc(uiPrefsSave);
  const mutation = useMutation({
    scope: { id: JSON.stringify([...hostKey(value.hostId), "preferences"]) },
    mutationFn: save,
    onError: error => toast.error(errorText(error, "board.saveError")),
  });
  useEffect(() => setLanguageMode(prefs.language), [prefs.language]);
  const savePrefs = (patch: Partial<typeof prefs>) => {
    const next = { ...prefsRef.current, ...patch };
    prefsRef.current = next;
    setPrefs(next);
    mutation.mutate({ ...next, identity: value.identity });
  };
  return (
    <Account.Provider value={{ ...value, state: { ...value.state, ui: prefs }, savePrefs }}>
      {children}
    </Account.Provider>
  );
}
