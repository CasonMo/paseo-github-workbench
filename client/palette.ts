import type { PluginTheme } from "@getpaseo/plugin";

const hex = /^#[\da-f]{6}$/i;
const channel = (color: string, index: number) => Number.parseInt(color.slice(index, index + 2), 16);

function mix(base: string, ink: string, amount: number) {
  if (!hex.test(base) || !hex.test(ink)) return base;
  return "#" + [1, 3, 5].map(index =>
    Math.round(channel(base, index) * (1 - amount) + channel(ink, index) * amount).toString(16).padStart(2, "0")
  ).join("");
}

function luminance(color: string) {
  if (!hex.test(color)) return NaN;
  const [red, green, blue] = [1, 3, 5].map(index => {
    const value = channel(color, index) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

export function contrast(first: string, second: string) {
  const left = luminance(first);
  const right = luminance(second);
  return (Math.max(left, right) + 0.05) / (Math.min(left, right) + 0.05);
}

export function workbenchPalette(colors: PluginTheme["colors"]) {
  const { surface0: canvas, surface1: card, surface2: fill, foreground: fg, accent: primary } = colors;
  const dark = luminance(canvas) < luminance(fg);
  const readable = (ink: string, backgrounds: string[], minimum = 4.5) => {
    for (let step = 0; step < 10; step++) {
      const candidate = mix(ink, fg, step / 10);
      if (!backgrounds.some(background => contrast(candidate, background) < minimum)) return candidate;
    }
    return fg;
  };
  const tint = (color: string) => mix(card, color, dark ? 0.11 : 0.07);
  const accent = readable(primary, [canvas, card, fill, tint(primary)], dark ? 5.5 : 4.5);
  const selected = mix(card, fg, dark ? 0.08 : 0.05);
  const muted = readable(colors.foregroundMuted, [canvas, card, fill, selected]);
  const status = (color: string) => readable(color, [canvas, card, tint(color)]);
  const primaryFg = contrast(primary, colors.accentForeground) < 4.5
    ? (contrast(primary, fg) > contrast(primary, canvas) ? fg : canvas) : colors.accentForeground;
  return {
    canvas, card, fill, fg, muted, accent, primary, primaryFg, selected,
    selectedBorder: mix(card, accent, dark ? 0.42 : 0.36),
    line: mix(colors.border, fg, dark ? 0.08 : 0.04),
    border: mix(colors.border, fg, dark ? 0.18 : 0.14),
    success: status(colors.statusSuccess), danger: status(colors.statusDanger), warning: status(colors.statusWarning),
    badge: {
      muted: fill, default: fill, accent: tint(primary),
      success: tint(colors.statusSuccess), danger: tint(colors.statusDanger), warning: tint(colors.statusWarning),
    },
  };
}
