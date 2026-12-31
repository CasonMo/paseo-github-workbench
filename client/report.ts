import type { DictKey, Translate } from "./i18n";

type Part = { markdown: string; source?: string };

function* fences(text: string) {
  let open: { start: number; body: number; marker: string; language: string } | undefined;
  for (const match of text.matchAll(/^ {0,3}(`{3,}|~{3,})([^\r\n]*)/gm)) {
    const marker = match[1];
    const language = match[2].trim().toLowerCase();
    const end = match.index + match[0].length;
    if (!open) {
      open = { start: match.index, body: end, marker, language };
    } else if (!language && marker.startsWith(open.marker)) {
      yield { ...open, end, content: text.slice(open.body, match.index) };
      open = undefined;
    }
  }
  if (open) yield { ...open, end: text.length, content: "" };
}

export function displayMarkdown(text: string) {
  if (!/!\[|<img\b/i.test(text)) return text;
  const withoutImages = (paragraph: string) => paragraph.replace(/`[^`\n]*`|!\[|<(?=img\b)/gi,
    match => match === "![" ? " [" : match === "<" ? "&lt;" : match);
  let offset = 0;
  let markdown = "";
  for (const { start, end } of fences(text)) {
    markdown += withoutImages(text.slice(offset, start)) + text.slice(start, end);
    offset = end;
  }
  return markdown + withoutImages(text.slice(offset));
}

const checkLabels = new Map<string, DictKey>([
  ["passed", "status.SUCCESS"], ["failed", "status.FAILURE"], ["blocked", "runs.blockedCheck"],
  ["untested", "runs.untested"], ["claimed", "runs.claimed"],
]);

function staticCard(source: string, translate: Translate): string {
  if (source.length > 65_536) return "";
  const literal = source.replace(/"(?:[^"\\]|\\.)*"|\b\w+\s*(?:\(\s*\)|[:(])|\)|,(?=\s*[\])])/g, token => {
    if (token.startsWith('"')) return token;
    if (token === ")") return "]";
    if (token === ",") return "";
    if (token.endsWith(")")) return "null";
    const name = JSON.stringify(token.slice(0, -1).trim());
    return token.endsWith(":") ? name + ":" : "[" + name + ",";
  });
  let root: unknown;
  try {
    root = JSON.parse(literal);
  } catch {
    return "";
  }
  if (!Array.isArray(root)) return "";
  const card = root[0] === "Card";
  const items = card ? root[2] : [root];
  if (!Array.isArray(items)) return "";
  const lines: string[] = [];
  for (const item of items) {
    if (!Array.isArray(item)) continue;
    const [kind, value, title] = item;
    if (kind === "Text" && typeof value === "string") lines.push(value);
    if (kind === "Draft" && typeof value === "string") {
      const heading = typeof title === "string" ? title : translate("runs.replyDraft");
      lines.push(`**${heading}**\n\n${value.replace(/^/gm, "> ")}`);
    }
    if (kind === "Acceptance" && Array.isArray(value)) {
      const checks: string[] = [];
      for (const check of value) {
        const key = checkLabels.get(check?.status);
        if (key && typeof check.name === "string") checks.push(`- **${translate(key)}** · ${check.name}`);
      }
      if (checks.length) lines.push(checks.join("\n"));
    }
    if (kind === "Changes" && typeof value === "string" && /^[a-f\d]{7,40}$/i.test(value)) {
      lines.push(translate("runs.revision") + " `" + value + "`");
    }
  }
  if (lines.length && card && typeof root[1] === "string") lines.unshift("### " + root[1]);
  return lines.join("\n\n");
}

export function reportParts(text: string, translate: Translate): Part[] {
  const parts: Part[] = [];
  let offset = 0;
  const prose = (end: number) => {
    const markdown = text.slice(offset, end).replace(/^(?:\r?\n)+/, "").trimEnd();
    if (markdown.trim()) parts.push({ markdown });
  };
  for (const { start, end, language, content } of fences(text)) {
    if (language !== "ui" && language !== "app") continue;
    prose(start);
    parts.push({ markdown: language === "ui" ? staticCard(content, translate) : "", source: text.slice(start, end) });
    offset = end;
  }
  prose(text.length);
  return parts;
}
