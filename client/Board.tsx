import { useRpc } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { boardList, matchesIdentity, runAction, type WorkbenchState } from "../shared/contracts";
import { canComplete, groupItems, inboxGroups, needsAttention, type InboxGroup } from "../shared/inbox";
import { itemKey, RECHECK_MS, useAccount } from "./account";
import { dateBounds, isValidDay, withinDateRange } from "./date-range";
import { useHotkeys } from "./hotkeys";
import { errorText, statusText, useI18n } from "./i18n";
import { ItemDetail } from "./ItemDetail";
import { RunStatus } from "./RunHistory";
import { Btn, ConfirmBtn, Divider, Empty, ErrorNote, Field, LoadingRow, Select, Tag, type Ui } from "./ui";

type Filters = Pick<WorkbenchState["ui"], "boardKind" | "boardState" | "boardRepo" | "boardDate">;
const DONE_PAGE = 20;

export function Board({ ui, active }: { ui: Ui; active: boolean }) {
  const { t } = useI18n();
  const toast = useToast();
  const { identity, state, scope, refresh, savePrefs } = useAccount();
  const { boardKind: kind, boardState: status, boardRepo, boardDate } = state.ui;
  const [search, setSearch] = useState("");
  const [selection, setSelection] = useState("");
  const [opened, setOpened] = useState(false);
  const [since, setSince] = useState(state.ui.boardSince);
  const [until, setUntil] = useState(state.ui.boardUntil);
  const [doneLimit, setDoneLimit] = useState(DONE_PAGE);
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const listRef = useRef<ScrollView>(null);
  const searchRef = useRef<ComponentRef<typeof TextInput>>(null);
  const filter = (patch: Partial<Filters>) => {
    savePrefs(patch);
    listRef.current?.scrollTo({ y: 0, animated: false });
  };
  const list = useRpc(boardList);
  const query = useQuery({
    queryKey: [...scope, "board"],
    queryFn: async () => {
      try {
        const result = await list({ kind: "all", state: "all", identity });
        if (!matchesIdentity(identity, result.identity) || result.user.toLowerCase() !== identity.viewer) {
          throw new Error("IDENTITY_MISMATCH");
        }
        return result.items;
      } catch (error) {
        refresh();
        throw error;
      }
    },
    refetchInterval: RECHECK_MS, retry: false, gcTime: 0,
  });
  const rows = useMemo(() => groupItems(query.data ?? [], state.runs, identity),
    [query.data, state.runs, identity.viewer, identity.host]);
  const repos = [...new Set(rows.map(row => row.item.repo))].sort();
  const repo = repos.includes(boardRepo) ? boardRepo : "";
  const bounds = dateBounds(boardDate, since, until);
  const applied = bounds.issue ? dateBounds(boardDate, state.ui.boardSince, state.ui.boardUntil) : bounds;
  const range = applied.issue ? {} : applied;
  const needle = search.trim().toLowerCase();
  const visible = rows.filter(({ item }) =>
    (!repo || repo === item.repo) && (kind === "all" || item.kind === kind) &&
    (status === "all" || (item.state.toLowerCase() === "open") === (status === "open")) &&
    withinDateRange(item.updatedAt, range) &&
    (!needle || `${item.repo}#${item.number} ${item.title} ${item.author} ${item.labels.join(" ")}`.toLowerCase().includes(needle)));
  const sections = inboxGroups.map(group => ({ group, items: visible.filter(row => row.group === group) }));
  const collapsed = state.ui.boardCollapsed;
  const toggleGroup = (group: InboxGroup) => savePrefs({
    boardCollapsed: collapsed.includes(group) ? collapsed.filter(entry => entry !== group) : [...collapsed, group],
  });
  const selected = visible.find(row => itemKey(row.item) === selection);
  const current = (selected && (!ui.compact || opened) ? selected : undefined) ??
    (ui.compact || query.isLoading ? undefined : sections.find(section => section.items.length)?.items[0]);
  const currentKey = current && itemKey(current.item);
  const covered = ui.compact && !!current;
  const ordered = sections.filter(section => !collapsed.includes(section.group)).flatMap(section => section.items);
  const sinceBad = !!since.trim() && !isValidDay(since);
  const untilBad = !!until.trim() && !isValidDay(until);
  const orderBad = !sinceBad && !untilBad && bounds.issue === "order";
  const hasQueryFilters = !!search.trim() || kind !== "all" || status !== "all" || !!repo;
  const emptyAction = hasQueryFilters ? (
    <Btn ui={ui} label={t("board.clearFilters")} onPress={() => { setSearch(""); filter({ boardKind: "all", boardState: "all", boardRepo: "" }); }} />
  ) : boardDate !== "all" ? (
    <Btn ui={ui} label={t("board.showAllTime")} onPress={() => filter({ boardDate: "all" })} />
  ) : undefined;
  const emptyDesc = !hasQueryFilters && boardDate !== "all" ? t("board.emptyRangeDesc") : t("board.emptyDesc");
  const act = useRpc(runAction);
  const batch = useMutation({
    gcTime: 0, retry: false,
    mutationFn: async (runIds: string[]) => {
      let done = 0;
      let failed = 0;
      for (const runId of runIds) {
        try { await act({ runId, action: "complete", identity }); done++; } catch { failed++; }
      }
      return { done, failed };
    },
    onSuccess: ({ done, failed }) => {
      if (failed) toast.error(t("board.batchResult", { done, failed }));
      else toast.show(t("board.batchResult", { done, failed }));
      setPicked([]);
      setPicking(false);
      refresh("sessions");
    },
    onError: () => toast.error(t("runs.actionError")),
  });
  const exitPicking = () => { setPicking(false); setPicked([]); };
  const togglePick = (key: string) => setPicked(previous => previous.includes(key) ? previous.filter(entry => entry !== key) : [...previous, key]);
  useEffect(() => {
    if (currentKey) setSelection(currentKey);
  }, [currentKey]);
  useEffect(() => {
    if (boardDate !== "custom" || bounds.issue) return;
    const from = since.trim();
    const to = until.trim();
    if (from === state.ui.boardSince && to === state.ui.boardUntil) return;
    const timer = setTimeout(() => savePrefs({ boardSince: from, boardUntil: to }), 500);
    return () => clearTimeout(timer);
  }, [boardDate, bounds.issue, since, until, state.ui.boardSince, state.ui.boardUntil]);
  useHotkeys(active, event => {
    if (event.key === "Escape") {
      if (picking) { exitPicking(); event.preventDefault(); }
      else if (ui.compact && opened) { setOpened(false); event.preventDefault(); }
      return;
    }
    if (covered) return;
    if (event.key === "/") {
      event.preventDefault();
      searchRef.current?.focus?.();
      return;
    }
    if (event.key === "r" || event.key === "R") {
      event.preventDefault();
      void query.refetch();
      refresh();
      return;
    }
    if (ui.compact && event.key === "Enter" && selected) {
      event.preventDefault();
      setOpened(true);
      return;
    }
    const delta = event.key === "j" ? 1 : event.key === "k" ? -1 : 0;
    if (!delta || !ordered.length) return;
    event.preventDefault();
    const index = ordered.findIndex(row => itemKey(row.item) === selection);
    const nextIndex = index < 0 ? (delta > 0 ? 0 : ordered.length - 1) : Math.min(ordered.length - 1, Math.max(0, index + delta));
    const next = ordered[nextIndex];
    if (next) {
      setSelection(itemKey(next.item));
      if (ui.compact) setOpened(false);
    }
  });
  if (query.isError) return <ErrorNote ui={ui} message={errorText(query.error, "board.readError")} onRetry={() => void query.refetch()} />;
  return (
    <View style={[ui.s.grow, { flexDirection: "row" }]}>
      <View accessibilityElementsHidden={covered} importantForAccessibility={covered ? "no-hide-descendants" : "auto"}
        pointerEvents={covered ? "none" : "auto"}
        style={[ui.compact ? ui.s.grow : { width: "32%", minWidth: 326, maxWidth: 400, borderRightWidth: 1, borderColor: ui.c.border },
          { backgroundColor: ui.c.card }, covered && { opacity: 0 }]}>
        <View style={{ paddingHorizontal: 12, paddingTop: 12, paddingBottom: 8, gap: 8 }}>
          <Field ui={ui} search inputRef={searchRef} value={search} placeholder={t("board.searchPlaceholder")} onChangeText={value => {
            setSearch(value);
            listRef.current?.scrollTo({ y: 0, animated: false });
          }} />
          <View style={[ui.s.row, ui.s.gap8]}>
            <View style={ui.s.grow}>
              <Select ui={ui} inline label={t("filter.repo")} value={repo} onChange={value => filter({ boardRepo: value })} placeholder={t("common.selectRepo")}
                options={[{ value: "", label: t("common.all"), icon: "FolderGit2" }, ...repos.map(value => ({ value, label: value }))]} />
            </View>
            <Select ui={ui} inline label={t("filter.kind")} value={kind} onChange={value => filter({ boardKind: value })} options={[
              { value: "all", label: t("common.all") }, { value: "pr", label: t("board.pr") }, { value: "issue", label: t("board.issue") },
            ]} />
            <Select ui={ui} inline label={t("filter.state")} value={status} onChange={value => filter({ boardState: value })} options={[
              { value: "all", label: t("common.all") }, { value: "open", label: t("common.open") }, { value: "closed", label: t("common.closed") },
            ]} />
          </View>
          <View style={[ui.s.row, ui.s.gap8]}>
            <View style={ui.s.grow}>
              <Select ui={ui} inline label={t("filter.date")} value={boardDate} onChange={value => filter({ boardDate: value })} options={[
                { value: "today", label: t("date.today"), icon: "Calendar", group: t("date.groupRecent") },
                { value: "24h", label: t("date.24h"), icon: "Calendar", group: t("date.groupRecent") },
                { value: "7d", label: t("date.7d"), icon: "Calendar", group: t("date.groupRecent") },
                { value: "30d", label: t("date.30d"), icon: "Calendar", group: t("date.groupRecent") },
                { value: "custom", label: t("date.custom"), icon: "Calendar", group: t("common.other") },
                { value: "all", label: t("date.all"), icon: "Calendar", group: t("common.other") },
              ]} />
            </View>
          </View>
          {boardDate === "custom" ? (
            <View style={ui.s.gap6}>
              <View style={[ui.s.row, ui.s.gap8, { alignItems: "flex-start" }]}>
                <View style={ui.s.grow}>
                  <Field ui={ui} label={t("date.since")} value={since} onChangeText={setSince} placeholder={t("date.placeholder")} maxLength={10} invalid={sinceBad || orderBad} />
                </View>
                <View style={ui.s.grow}>
                  <Field ui={ui} label={t("date.until")} value={until} onChangeText={setUntil} placeholder={t("date.placeholder")} maxLength={10} invalid={untilBad || orderBad} />
                </View>
              </View>
              {bounds.issue ? <Text style={[ui.s.tiny, { color: ui.c.danger }]}>{t(`date.${bounds.issue}`)} {t("date.notApplied")}</Text> : null}
            </View>
          ) : null}
        </View>
        <Divider ui={ui} />
        <ScrollView ref={listRef} keyboardShouldPersistTaps="handled" style={ui.s.grow} contentContainerStyle={{ paddingHorizontal: 9, paddingBottom: 20 }}>
          {query.isLoading ? <LoadingRow ui={ui} /> : !visible.length ? (
            <Empty ui={ui} icon="Inbox" title={t("board.emptyTitle")} description={emptyDesc} action={emptyAction} />
          ) : null}
          {sections.map(({ group, items }) => {
            if (!items.length) return null;
            const folded = collapsed.includes(group);
            const limited = group === "done" && items.length > doneLimit;
            const shownItems = limited ? items.slice(0, doneLimit) : items;
            return (
              <View key={group}>
                <Pressable accessibilityRole="button" accessibilityLabel={t("group.label", { name: t(`group.${group}`), n: items.length })}
                  accessibilityState={{ expanded: !folded }} onPress={() => toggleGroup(group)}
                  style={({ pressed }) => [ui.s.section, pressed && { backgroundColor: ui.c.fill }]}>
                  <Icon name={folded ? "ChevronRight" : "ChevronDown"} size={14} color={ui.c.muted} />
                  <Text style={ui.s.label}>{t(`group.${group}`)}</Text>
                  <View style={ui.s.count}><Text style={ui.s.countText}>{items.length}</Text></View>
                  <Divider ui={ui} style={{ flex: 1 }} />
                </Pressable>
                {folded ? null : shownItems.map(({ item, latest }) => {
                  const key = itemKey(item);
                  const active = key === currentKey;
                  const highlight = active && !picking;
                  const checked = picked.includes(key);
                  const eligible = item.state.toLowerCase() === "open" && !!latest && canComplete(latest);
                  const stateTag = item.state.toLowerCase() !== "open" ? <Tag ui={ui} label={statusText(item.state)} /> : null;
                  const draftTag = item.isDraft ? <Tag ui={ui} label={t("board.draft")} /> : null;
                  const runTag = latest && item.state === "open" ? <RunStatus ui={ui} run={latest} /> : null;
                  const hasTags = !!(stateTag || draftTag || runTag);
                  return (
                    <Pressable key={key} accessibilityRole={picking ? "checkbox" : "button"}
                      accessibilityState={{ selected: highlight, checked: picking ? checked : undefined, disabled: picking && !eligible }}
                      onPress={() => {
                        if (picking) { if (eligible) togglePick(key); return; }
                        setSelection(key);
                        setOpened(true);
                      }}
                      style={({ pressed }) => [{ flexDirection: "row", gap: 10, borderRadius: 12, padding: 12, borderWidth: 1,
                        borderColor: highlight ? ui.c.selectedBorder : "transparent",
                        backgroundColor: (picking && checked) || highlight ? ui.c.selected : pressed ? ui.c.fill : "transparent" }]}>
                      {picking ? (
                        <View style={[{ width: 18, height: 18, marginTop: 2, borderRadius: 4, borderWidth: 1.5, alignItems: "center", justifyContent: "center",
                          borderColor: checked ? ui.c.accent : ui.c.border, backgroundColor: checked ? ui.c.accent : "transparent" }, !eligible && { opacity: 0.4 }]}>
                          {checked ? <Icon name="Check" size={12} color={ui.c.primaryFg} /> : null}
                        </View>
                      ) : (
                        <View style={{ paddingTop: 2 }}>
                          <Icon name={item.kind === "pr" ? "GitPullRequest" : "CircleDot"} size={16} color={active ? ui.c.accent : ui.c.muted} />
                        </View>
                      )}
                      <View style={[ui.s.grow, ui.s.gap6]}>
                        <Text numberOfLines={2} style={[ui.s.h2, !active && { fontWeight: "500" }]}>{item.title}</Text>
                        <View style={[ui.s.row, ui.s.gap6, { minHeight: 22 }]}>
                          <Text numberOfLines={1} style={[ui.s.grow, ui.s.tiny]}>{item.repo} #{item.number} · {item.author}</Text>
                          {!ui.compact && hasTags ? <>{stateTag}{draftTag}{runTag}</> : null}
                        </View>
                        {ui.compact && hasTags ? <View style={[ui.s.row, ui.s.gap6, { flexWrap: "wrap" }]}>{stateTag}{draftTag}{runTag}</View> : null}
                      </View>
                    </Pressable>
                  );
                })}
                {limited && !folded ? <Btn ui={ui} label={t("board.showMore", { n: items.length - doneLimit })} onPress={() => setDoneLimit(value => value + DONE_PAGE)} style={{ marginTop: 4 }} /> : null}
              </View>
            );
          })}
        </ScrollView>
        <Divider ui={ui} />
        {picking && !ui.compact ? (
          <View style={[ui.s.row, ui.s.gap8, { paddingHorizontal: 12, paddingVertical: 8, flexWrap: "wrap" }]}>
            <Text style={[ui.s.tiny, ui.s.grow]}>{t("board.batchSelected", { n: picked.length })}</Text>
            <ConfirmBtn ui={ui} label={t("runs.complete")} icon="Check" tone="primary" disabled={!picked.length || batch.isPending} busy={batch.isPending}
              message={t("confirm.batchComplete", { n: picked.length })}
              onPress={() => batch.mutate(rows.filter(row => picked.includes(itemKey(row.item)) && row.latest).map(row => row.latest!.id))} />
            <Btn ui={ui} label={t("common.cancel")} disabled={batch.isPending} onPress={exitPicking} />
          </View>
        ) : (
          <View style={[ui.s.row, ui.s.gap8, { paddingHorizontal: 16, paddingVertical: 6 }]}>
            <Text numberOfLines={1} style={[ui.s.tiny, ui.s.grow]}>
              {t("board.count", { n: visible.filter(needsAttention).length, total: visible.length })}
            </Text>
            {!ui.compact ? <Btn ui={ui} label={t("board.batch")} disabled={!visible.length} onPress={() => { setPicked([]); setPicking(true); }} /> : null}
          </View>
        )}
      </View>
      {current ? (
        <View style={ui.compact ? { position: "absolute", top: 0, bottom: 0, left: 0, right: 0, backgroundColor: ui.c.canvas } : ui.s.grow}>
          <ItemDetail key={currentKey} ui={ui} hotkeys={active} item={current.item} latest={current.latest} external={current.group === "external"}
            onBack={() => { setSelection(""); setOpened(false); }} />
        </View>
      ) : !ui.compact ? (
        <View style={[ui.s.grow, { justifyContent: "center" }]}>
          <Empty ui={ui} icon={visible.length || query.isLoading ? "PanelLeft" : "Inbox"}
            title={t(visible.length || query.isLoading ? "board.select" : "board.emptyTitle")}
            description={visible.length || query.isLoading ? undefined : emptyDesc}
            action={visible.length || query.isLoading ? undefined : emptyAction} />
        </View>
      ) : null}
    </View>
  );
}
