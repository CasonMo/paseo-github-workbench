import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, Modal, TextInput as ModalInput } from "@getpaseo/plugin/client/ui";
import type { ReactNode, RefObject } from "react";
import { useMemo, useRef, useState, type ComponentRef } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import type { StyleProp, TextStyle, ViewStyle } from "react-native";
import { translateNow } from "./i18n";
import { workbenchPalette } from "./palette";
import { revealOnFocus } from "./use-keyboard-inset";

export type Tone = "default" | "accent" | "success" | "warning" | "danger" | "muted";

export function relTime(iso: string): string {
  if (!iso) return "";
  const ms = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(ms)) return "";
  const min = Math.floor(ms / 60000);
  if (min < 1) return translateNow("time.justNow");
  if (min < 60) return translateNow("time.minutesAgo", { n: min });
  const hr = Math.floor(min / 60);
  if (hr < 24) return translateNow("time.hoursAgo", { n: hr });
  const day = Math.floor(hr / 24);
  if (day < 30) return translateNow("time.daysAgo", { n: day });
  return new Date(iso).toLocaleDateString();
}

export function useUi(theme: PluginTheme, compact: boolean) {
  return useMemo(() => {
    const palette = workbenchPalette(theme.colors);
    const small = theme.fontSize?.sm ?? 12;
    const base = theme.fontSize?.base ?? 13;
    const content = theme.fontSize?.content ?? 14;
    const title = theme.fontSize?.xl ?? 18;
    const styles = StyleSheet.create({
      card: { backgroundColor: palette.card, borderColor: palette.line, borderWidth: 1, borderRadius: 12 },
      cardPad: { padding: compact ? 12 : 16 },
      row: { flexDirection: "row", alignItems: "center" },
      grow: { flex: 1, minWidth: 0, minHeight: 0 },
      gap4: { gap: 4 },
      gap6: { gap: 6 },
      gap8: { gap: 8 },
      gap12: { gap: 12 },
      section: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 8, marginTop: 4, minHeight: compact ? 44 : 32, borderRadius: 8 },
      count: { minWidth: 20, minHeight: 20, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 10, alignItems: "center", justifyContent: "center", backgroundColor: palette.fill },
      countText: { color: palette.muted, fontSize: small, lineHeight: Math.round(small * 1.25), fontWeight: "600" },
      title: { color: palette.fg, fontSize: title, lineHeight: Math.round(title * 1.35), fontWeight: "600" },
      h2: { color: palette.fg, fontSize: content, lineHeight: Math.round(content * 1.4), fontWeight: "600" },
      h3: { color: palette.fg, fontSize: base, lineHeight: Math.round(base * 1.4), fontWeight: "600" },
      body: { color: palette.fg, fontSize: content, lineHeight: Math.round(content * 1.5) },
      muted: { color: palette.muted, fontSize: base, lineHeight: Math.round(base * 1.45) },
      tiny: { color: palette.muted, fontSize: small, lineHeight: Math.round(small * 1.4) },
      label: { color: palette.muted, fontSize: small, fontWeight: "600" },
      pressed: { opacity: 0.7 },
      divider: { height: StyleSheet.hairlineWidth, backgroundColor: palette.line },
      input: { backgroundColor: palette.canvas, borderColor: palette.border, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, color: palette.fg, fontSize: content, minHeight: compact ? 44 : 36 },
      inputMulti: { minHeight: 110, maxHeight: 260, textAlignVertical: "top", paddingTop: 10 },
      chip: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingHorizontal: 10, paddingVertical: compact ? 8 : 5, minHeight: compact ? 44 : 30, borderRadius: 9, borderWidth: 1, borderColor: "transparent", backgroundColor: palette.fill },
      chipActive: { backgroundColor: palette.selected, borderColor: palette.accent },
      chipText: { color: palette.muted, fontSize: base, fontWeight: "500" },
      chipTextActive: { color: palette.fg, fontWeight: "600" },
      nav: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: compact ? 8 : 10, minHeight: compact ? 44 : 34, borderRadius: 9 },
      tab: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: compact ? 44 : 42, borderBottomWidth: 2, borderBottomColor: "transparent" },
      btn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 9, borderWidth: 1, borderColor: palette.border, backgroundColor: palette.canvas, minHeight: compact ? 44 : 34 },
      btnPrimary: { backgroundColor: palette.primary, borderColor: palette.primary },
      btnDanger: { backgroundColor: "transparent", borderColor: palette.danger },
      btnGhost: { backgroundColor: "transparent", borderColor: "transparent" },
      btnDisabled: { opacity: 0.45 },
      btnText: { flexShrink: 1, color: palette.fg, fontSize: base, fontWeight: "500" },
      btnTextPrimary: { color: palette.primaryFg },
      btnTextDanger: { color: palette.danger },
      iconBtn: { minWidth: compact ? 44 : 34, minHeight: compact ? 44 : 34, padding: 8, alignItems: "center", justifyContent: "center", borderRadius: 9 },
      badge: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 7, paddingVertical: 3, borderRadius: 6 },
      badgeText: { fontSize: small, lineHeight: Math.round(small * 1.3), fontWeight: "500" },
      empty: { alignItems: "center", justifyContent: "center", paddingVertical: 36, paddingHorizontal: 16, gap: 8 },
      emptyIcon: { width: 48, height: 48, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: palette.fill },
      option: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, borderRadius: 8, minHeight: compact ? 44 : 38 },
    });
    return { c: palette, s: styles, compact };
  }, [theme, compact]);
}

export type Ui = ReturnType<typeof useUi>;

export function Card({ ui, children, style, padded = true }: { ui: Ui; children: ReactNode; style?: StyleProp<ViewStyle>; padded?: boolean }) {
  return <View style={[ui.s.card, padded && ui.s.cardPad, style]}>{children}</View>;
}

export function Avatar({ ui, name, size = 24 }: { ui: Ui; name: string; size?: number }) {
  const initial = (name.trim()[0] ?? "?").toUpperCase();
  return (
    <View accessibilityElementsHidden importantForAccessibility="no" style={{ width: size, height: size, borderRadius: size / 2, alignItems: "center", justifyContent: "center", backgroundColor: ui.c.badge.accent }}>
      <Text style={{ color: ui.c.accent, fontSize: Math.round(size * 0.46), lineHeight: Math.round(size * 0.62), fontWeight: "700" }}>{initial}</Text>
    </View>
  );
}

export function Divider({ ui, style, color }: { ui: Ui; style?: StyleProp<ViewStyle>; color?: string }) {
  return <View style={[ui.s.divider, color ? { backgroundColor: color } : null, style]} />;
}

export function Btn({ ui, label, icon, onPress, tone = "ghost", disabled, busy, style }: {
  ui: Ui; label: string; icon?: string; onPress(): void; tone?: "ghost" | "primary" | "danger"; disabled?: boolean; busy?: boolean; style?: StyleProp<ViewStyle>;
}) {
  const textStyle: TextStyle[] = [ui.s.btnText];
  if (tone === "primary") textStyle.push(ui.s.btnTextPrimary);
  if (tone === "danger") textStyle.push(ui.s.btnTextDanger);
  const ink = tone === "primary" ? ui.c.primaryFg : tone === "danger" ? ui.c.danger : ui.c.fg;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: disabled || busy, busy }}
      disabled={disabled || busy}
      onPress={onPress}
      style={({ pressed }) => [ui.s.btn, tone === "primary" && ui.s.btnPrimary, tone === "danger" && ui.s.btnDanger, tone === "ghost" && ui.s.btnGhost,
        (disabled || busy) && ui.s.btnDisabled, pressed && (tone === "ghost" ? { backgroundColor: ui.c.fill } : ui.s.pressed), style]}
    >
      {busy ? <Icon name="Loader" size={15} color={ink} /> : icon ? <Icon name={icon} size={15} color={ink} /> : null}
      {label ? <Text style={textStyle}>{label}</Text> : null}
    </Pressable>
  );
}

export function IconBtn({ ui, icon, onPress, label, color, size = 16, busy }: { ui: Ui; icon: string; onPress(): void; label: string; color?: string; size?: number; busy?: boolean }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: busy, busy }} disabled={busy} onPress={onPress}
      style={({ pressed }) => [ui.s.iconBtn, busy && ui.s.btnDisabled, pressed && { backgroundColor: ui.c.fill }]}>
      {busy ? <Icon name="Loader" size={15} color={color ?? ui.c.muted} /> : <Icon name={icon} size={size} color={color ?? ui.c.muted} />}
    </Pressable>
  );
}

export function ConfirmBtn({ message, ...props }: Parameters<typeof Btn>[0] & { message: string }) {
  const [open, setOpen] = useState(false);
  const { ui, label, busy, disabled, tone, onPress } = props;
  return (
    <>
      <Btn {...props} onPress={() => setOpen(true)} />
      {open ? <Modal title={label} open={open} onOpenChange={setOpen}>
        <Modal.Content>
          <Text selectable style={ui.s.body}>{message}</Text>
          <View style={[ui.s.row, ui.s.gap8, { justifyContent: "flex-end", flexWrap: "wrap" }]}>
            <Btn ui={ui} label={translateNow("common.cancel")} onPress={() => setOpen(false)} />
            <Btn ui={ui} label={label || translateNow("common.confirm")} tone={tone === "danger" ? tone : "primary"} busy={busy} disabled={disabled}
              onPress={() => { setOpen(false); onPress(); }} />
          </View>
        </Modal.Content>
      </Modal> : null}
    </>
  );
}

export function Tag({ ui, label, tone = "muted", icon }: { ui: Ui; label: string; tone?: Tone; icon?: string }) {
  const ink = tone === "default" ? ui.c.fg : ui.c[tone];
  return (
    <View style={[ui.s.badge, { backgroundColor: ui.c.badge[tone], flexShrink: 1 }]}>
      {icon ? <Icon name={icon} size={12} color={ink} /> : null}
      <Text numberOfLines={1} style={[ui.s.badgeText, { color: ink, flexShrink: 1 }]}>{label}</Text>
    </View>
  );
}

export function Select<const Value extends string>({ ui, value, options, onChange, placeholder, disabled, searchable = true, inline, label }: {
  ui: Ui; value: Value; options: readonly { value: Value; label: string; icon?: string; group?: string }[]; onChange(value: Value): void; placeholder?: string; disabled?: boolean; searchable?: boolean; inline?: boolean; label?: string;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const current = options.find(option => option.value === value);
  const title = placeholder ?? current?.label ?? translateNow("common.search");
  const modalTitle = label ?? title;
  const ariaLabel = label ? translateNow("common.filterLabel", { label, value: current?.label ?? title }) : current?.label ?? title;
  const needle = search.trim().toLowerCase();
  const list = open ? options.filter(option => option.label.toLowerCase().includes(needle)) : [];
  const emphasized = inline && !!value && options[0]?.value !== value;
  return (
    <View>
      <Pressable accessibilityRole="button" accessibilityLabel={ariaLabel} accessibilityState={{ expanded: open, disabled }}
        disabled={disabled} onPress={() => { setOpen(true); setSearch(""); }}
        style={({ pressed }) => [ui.s.btn, inline && ui.s.btnGhost,
          inline && { paddingHorizontal: 8, gap: 4, justifyContent: "flex-start", minHeight: ui.compact ? 44 : 30, backgroundColor: ui.c.fill, borderRadius: 8 },
          disabled && ui.s.btnDisabled, pressed && { backgroundColor: ui.c.selected }]}>
        {label ? <Text numberOfLines={1} style={[ui.s.tiny, { flexShrink: 0 }]}>{label}</Text> : null}
        {current?.icon ? <Icon name={current.icon} size={14} color={ui.c.muted} /> : null}
        <Text numberOfLines={1} style={inline ? [ui.s.muted, emphasized && { color: ui.c.fg, fontWeight: "600" }, { flexShrink: 1 }] : [ui.s.grow, ui.s.btnText]}>{current?.label ?? (value || title)}</Text>
        <Icon name="ChevronDown" size={13} color={ui.c.muted} />
      </Pressable>
      {open ? <Modal title={modalTitle} open={open} onOpenChange={setOpen}>
        <Modal.Content contentContainerStyle={{ padding: 14, gap: 4 }}>
          {searchable && options.length > 8 ? (
            <ModalInput value={search} onChangeText={setSearch} autoCapitalize="none" autoCorrect={false}
              accessibilityLabel={label ?? translateNow("common.search")} placeholderTextColor={ui.c.muted} style={ui.s.input}
              placeholder={label ? translateNow("common.searchIn", { label }) : translateNow("common.search")} />
          ) : null}
          {!list.length ? <Text style={ui.s.muted}>{translateNow("common.noOptions")}</Text> : null}
          {list.map((option, index) => (
            <View key={option.value}>
              {option.group && option.group !== list[index - 1]?.group ? (
                <Text style={[ui.s.label, { paddingHorizontal: 8, paddingTop: index ? 10 : 2, paddingBottom: 2 }]}>{option.group}</Text>
              ) : null}
              <Pressable accessibilityRole="button" accessibilityState={{ selected: option.value === value }}
                onPress={() => { setOpen(false); onChange(option.value); }}
                style={({ pressed }) => [ui.s.option, option.value === value && { backgroundColor: ui.c.fill }, pressed && ui.s.pressed]}>
                <Text style={[ui.s.body, ui.s.grow]}>{option.label}</Text>
                {option.value === value ? <Icon name="Check" size={15} color={ui.c.accent} /> : null}
              </Pressable>
            </View>
          ))}
        </Modal.Content>
      </Modal> : null}
    </View>
  );
}

export function Field({ ui, label, value, onChangeText, placeholder, multiline, hint, maxLength, search, invalid, inputRef }: {
  ui: Ui; label?: string; value: string; onChangeText(value: string): void; placeholder?: string; multiline?: boolean; maxLength?: number; hint?: string; search?: boolean; invalid?: boolean; inputRef?: RefObject<ComponentRef<typeof TextInput> | null>;
}) {
  const fieldRef = useRef<ComponentRef<typeof View>>(null);
  const [focused, setFocused] = useState(false);
  return (
    <View ref={fieldRef} style={ui.s.gap6}>
      {label ? <Text style={ui.s.label}>{label}</Text> : null}
      <View style={{ justifyContent: "center" }}>
        <TextInput ref={inputRef} maxLength={maxLength} accessibilityLabel={label ?? placeholder} value={value} onChangeText={onChangeText}
          onFocus={() => { setFocused(true); revealOnFocus(fieldRef); }} onBlur={() => setFocused(false)}
          placeholder={placeholder} placeholderTextColor={ui.c.muted} multiline={multiline} autoCapitalize="none" autoCorrect={false}
          style={[ui.s.input, { outlineWidth: 0 }, multiline && ui.s.inputMulti, search && { paddingLeft: 34, paddingRight: 38 },
            invalid && !focused && { borderColor: ui.c.danger },
            focused && { borderColor: ui.c.accent, backgroundColor: ui.c.card, outlineWidth: 2, outlineColor: ui.c.accent, outlineOffset: 1, outlineStyle: "solid" }]} />
        {search ? <View pointerEvents="none" style={{ position: "absolute", left: 11 }}>
          <Icon name="Search" size={15} color={ui.c.muted} />
        </View> : null}
        {search && value ? <View style={{ position: "absolute", right: 2 }}>
          <IconBtn ui={ui} icon="X" label={translateNow("board.clearSearch")} onPress={() => onChangeText("")} />
        </View> : null}
      </View>
      {hint ? <Text style={ui.s.tiny}>{hint}</Text> : null}
    </View>
  );
}

export function Chips<const T extends string>({ ui, options, value, onChange, variant = "chip" }: {
  ui: Ui; options: readonly { value: T; label: string; icon?: string }[]; value: T; onChange(value: NoInfer<T>): void;
  variant?: "chip" | "nav" | "tab";
}) {
  const selected = variant === "tab" ? { borderBottomColor: ui.c.accent }
    : variant === "nav" ? { backgroundColor: ui.c.fill } : ui.s.chipActive;
  return (
    <View style={[ui.s.row, variant === "tab"
      ? { gap: ui.compact ? 14 : 24, flexGrow: 1, justifyContent: ui.compact ? "space-between" : "flex-start" }
      : { flexWrap: "wrap", gap: 8 }]}>
      {options.map((option) => {
        const active = option.value === value;
        return (
          <Pressable accessibilityRole={variant === "chip" ? "button" : "tab"} key={option.value} accessibilityLabel={option.label}
            accessibilityState={{ selected: active }} onPress={() => onChange(option.value)}
            style={({ pressed }) => [ui.s[variant], active && selected, pressed && (variant === "chip" ? { backgroundColor: ui.c.selected } : ui.s.pressed)]}>
            {option.icon && !(ui.compact && variant === "tab") ? (
              <Icon name={option.icon} size={15} color={active ? ui.c.accent : ui.c.muted} />
            ) : null}
            <Text style={[ui.s.chipText, active && ui.s.chipTextActive]}>{option.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function Toggle({ ui, label, value, onChange }: { ui: Ui; label: string; value: boolean; onChange(v: boolean): void }) {
  return (
    <Pressable accessibilityRole="switch" accessibilityLabel={label} accessibilityState={{ checked: value }} onPress={() => onChange(!value)}
      style={({ pressed }) => [ui.s.row, ui.s.gap8, { alignSelf: "flex-start", minHeight: ui.compact ? 44 : 32, paddingVertical: 2 }, pressed && ui.s.pressed]}>
      <View style={{ width: 38, height: 22, borderRadius: 999, backgroundColor: value ? ui.c.accent : ui.c.border, justifyContent: "center", paddingHorizontal: 2, alignItems: value ? "flex-end" : "flex-start" }}>
        <View style={{ width: 18, height: 18, borderRadius: 999, backgroundColor: value ? ui.c.canvas : ui.c.muted }} />
      </View>
      <Text style={ui.s.h3}>{label}</Text>
    </Pressable>
  );
}

export function Empty({ ui, icon, title, description, action }: { ui: Ui; icon: string; title: string; description?: string; action?: ReactNode }) {
  return (
    <View style={ui.s.empty}>
      <View style={ui.s.emptyIcon}>
        <Icon name={icon} size={22} color={ui.c.muted} />
      </View>
      <Text style={[ui.s.h2, { textAlign: "center" }]}>{title}</Text>
      {description ? <Text style={[ui.s.muted, { textAlign: "center", maxWidth: 380 }]}>{description}</Text> : null}
      {action ? <View style={{ marginTop: 6 }}>{action}</View> : null}
    </View>
  );
}

export function LoadingRow({ ui, label = translateNow("common.loading") }: { ui: Ui; label?: string }) {
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel={label} style={[ui.s.row, ui.s.gap8, { paddingVertical: 24, justifyContent: "center" }]}>
      <Icon name="Loader" size={15} color={ui.c.muted} />
      <Text style={ui.s.muted}>{label}</Text>
    </View>
  );
}

export function ErrorNote({ ui, message, onRetry }: { ui: Ui; message: string; onRetry?: () => void }) {
  return (
    <View accessibilityRole="alert" style={{ flexDirection: "row", alignItems: "center", gap: 8, borderColor: ui.c.border, borderWidth: 1, backgroundColor: ui.c.badge.danger, borderRadius: 10, padding: 10 }}>
      <Icon name="AlertCircle" size={16} color={ui.c.danger} />
      <Text style={[ui.s.muted, { color: ui.c.danger, flex: 1 }]}>{message}</Text>
      {onRetry ? <Btn ui={ui} label={translateNow("common.retry")} onPress={onRetry} /> : null}
    </View>
  );
}
