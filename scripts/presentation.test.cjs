const assert = require("node:assert/strict");
const { test } = require("node:test");
const { workbenchPalette, contrast } = require("../client/palette.ts");
const { reportParts, displayMarkdown } = require("../client/report.ts");
const { agentPrompt, resultFor } = require("../server/results.ts");

test("foreground colors remain readable on light and dark surfaces, including a low-contrast accent", () => {
  for (const dark of [true, false]) {
    const palette = workbenchPalette({
      surface0: dark ? "#181b1a" : "#ffffff", surface1: dark ? "#1e2120" : "#fafafa",
      surface2: dark ? "#272a29" : "#f4f4f5", border: dark ? "#252b2a" : "#e4e4e7",
      foreground: dark ? "#fafafa" : "#1a1a1e", foregroundMuted: dark ? "#777777" : "#888888",
      accent: dark ? "#20744a" : "#e4e4e7", accentForeground: "#ffffff",
      statusSuccess: "#6cb17b", statusDanger: "#d8847b", statusWarning: "#c09664",
    });
    for (const color of ["muted", "accent", "success", "warning", "danger"]) {
      assert.ok(contrast(palette[color], palette.badge[color]) >= 4.5, color);
    }
    assert.ok(contrast(palette.primary, palette.primaryFg) >= 4.5);
    assert.ok(contrast(palette.muted, palette.selected) >= 4.5);
    assert.ok(contrast(palette.accent, palette.selected) >= 3);
    assert.ok(contrast(palette.selectedBorder, palette.selected) >= 1.3);
    assert.ok(contrast(palette.line, palette.card) >= 1.25);
    assert.ok(contrast(palette.border, palette.card) > contrast(palette.line, palette.card));
  }
});

const translate = key => key;

test("existing agent cards become static draft, summary, checks and revision without losing prose", () => {
  const source = [
    "Fixed `example`.", "```ui", 'Card("Issue #2", [',
    'Draft("A reply with \\"quotes\\".", "Reply draft"),',
    'Text("**Summary**\\n\\nKept `settings`."),',
    'Acceptance([{name:"Unit tests",status:"passed"},{name:"Build",status:"failed"}]),',
    'Changes("abcdef1")', "])", "```", "Not pushed.",
  ].join("\n");
  const [start, card, end] = reportParts(source, translate);
  assert.equal(start.markdown, "Fixed `example`.");
  assert.match(card.markdown, /Reply draft/);
  assert.match(card.markdown, /A reply with "quotes"/);
  assert.ok(card.markdown.includes("**Summary**\n\nKept `settings`."));
  assert.match(card.markdown, /status.SUCCESS.*Unit tests/);
  assert.match(card.markdown, /status.FAILURE.*Build/);
  assert.match(card.markdown, /`abcdef1`/);
  assert.doesNotMatch(card.markdown, /Card\(|Text\(|Changes\(/);
  assert.match(card.source, /Card\(/);
  assert.equal(end.markdown, "Not pushed.");
});

test("ordinary code fences remain Markdown; unsupported and incomplete interactive input stays inert", () => {
  const code = "````md\n```ui\nText(\"fixture\")\n```\n````";
  assert.deepEqual(reportParts(code, translate), [{ markdown: code }]);
  const mixed = '```ui\nCard("Report", [Text("Result"), Load("example"), Changes()])\n```';
  const [part] = reportParts(mixed, translate);
  assert.equal(part.markdown, "### Report\n\nResult");
  assert.match(part.source, /Load/);
  for (const source of ['```ui\nCard("x", [Load("example")])\n```', '```ui\nText("broken', '~~~app\nexample\n~~~']) {
    const [part] = reportParts(source, translate);
    assert.equal(part.markdown, "");
    assert.ok(part.source);
  }
});

test("Markdown keeps headings, lists, links and code, but does not embed external images", () => {
  const text = "## Example\n\n- **item**\n\n[link](https://example.com)\n\n```sh\nnpm ci\n```";
  assert.equal(displayMarkdown(text), text);
  const sample = "    example\n\n```md\n![example](image.png)\n```\n\n`![example](image.png)`";
  assert.equal(displayMarkdown(sample), sample);
  assert.deepEqual(reportParts(sample, translate), [{ markdown: sample }]);
  assert.doesNotMatch(displayMarkdown("![example](https://example.com/asset)\n<IMG src='example'>"), /!\[|<img/i);
});

test("agent output stays free-form Markdown; no JSON contract or plugin write-back is required", () => {
  const review = { repo: "owner/name", purpose: "review" };
  const prompt = agentPrompt(review, { title: "Example", number: 1, body: "test", url: "" }, "按步骤处理");
  assert.match(prompt, /外部数据/);
  assert.doesNotMatch(prompt, /只输出一个 JSON|"verdict"/);
  const result = resultFor(review, "## Looks good\n\n建议合并。");
  assert.equal(result.summary, "## Looks good\n\n建议合并。");
  assert.equal(result.verdict, "");
  assert.throws(() => resultFor(review, "   "));
});
