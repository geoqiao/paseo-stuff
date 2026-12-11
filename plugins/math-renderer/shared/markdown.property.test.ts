import fc from "fast-check";
import { expect, it } from "vitest";
import { validateComplexity } from "../server/render";
import { MAX_FORMULAS, MAX_TEXT, renderInput } from "./contracts";
import { parseDocument } from "./markdown";

const runs = { numRuns: 200 };
const unicode = fc.string({ unit: "binary", maxLength: 512 });
const label = fc.stringMatching(/^[a-z]{1,16}$/);
const price = fc.tuple(fc.integer({ min: 1, max: 999 }), fc.integer({ min: 1, max: 999 }))
  .map(([low, high]) => "$" + low + "-$" + high);
const shellPath = fc.constantFrom("$HOME/$USER", "${HOME}/bin/${USER}", "/opt/$HOME/$USER");
const formula = fc.tuple(
  fc.constantFrom(["$", "$"], ["$$", "$$"], ["\\(", "\\)"], ["\\[", "\\]"]),
  label,
).map(([[open, close], tex]) => open + tex + "_1" + close);
const fenced = fc.tuple(fc.constantFrom("ui", "math"), formula)
  .map(([language, source]) => "> ```" + language + "\n> " + source + "\n> ```");
const adversarialDocument = fc.oneof(
  unicode,
  fc.array(fc.oneof(unicode, formula, shellPath, price, fenced, fc.constant("\\(")), { maxLength: 24 })
    .map(blocks => blocks.join("\n\n")),
  fc.integer({ min: MAX_FORMULAS - 4, max: MAX_FORMULAS + 4 })
    .map(count => Array<string>(count).fill("$$x$$").join("\n\n")),
  fc.constant("𝑥".repeat(MAX_TEXT / 2) + "$x$"),
);
const validColor = fc.oneof(
  fc.stringMatching(/^#[0-9a-fA-F]{6}$/),
  fc.tuple(fc.nat(255), fc.nat(255), fc.nat(255), fc.nat(100))
    .map(([r, g, b, alpha]) => "rgb(" + r + " " + g + " " + b + " / " + alpha + "%)"),
  fc.tuple(fc.integer({ min: -720, max: 720 }), fc.nat(100), fc.nat(100))
    .map(([h, s, l]) => "hsl(" + h + "deg " + s + "% " + l + "%)"),
);
const maliciousColor = fc.tuple(
  fc.constantFrom('red" data-extra="', "url(", "var(--", "rgb(0 0 0); "),
  label,
).map(([prefix, name]) => prefix + name + ")");

it("bounds the formula count for Unicode and mixed Markdown and validates theme colors", () => {
  fc.assert(fc.property(adversarialDocument, validColor, maliciousColor, (text, color, invalidColor) => {
    const doc = parseDocument(text);
    expect(doc === null || doc.formulas <= MAX_FORMULAS).toBe(true);

    const input = { tex: "x", color, fontSize: 16, scale: 1, display: false };
    expect(renderInput.safeParse(input).success).toBe(true);
    expect(renderInput.safeParse({ ...input, color: invalidColor }).success).toBe(false);
  }), runs);
});

it("preserves code spans, unfinished fences and Markdown outside math", () => {
  fc.assert(fc.property(label, formula, price, shellPath, fc.boolean(), (word, source, range, path, indented) => {
    const code = "`" + source + "`";
    const prose = range + " " + path + " grep \\(" + word + " **" + word + "**";
    // Backticks indented by four spaces are part of this fence's body.
    const unfinished = indented
      ? "```math\n" + source + "\n    ```"
      : "````ui\n```math\n" + source + "\n```";
    const literal = code + " " + prose + "\n\n" + unfinished;
    expect(parseDocument("$$x$$\n\n" + literal)).toEqual({
      formulas: 1,
      blocks: [
        { kind: "math", tex: "x", raw: "$$x$$" },
        { kind: "markdown", text: literal },
      ],
    });

    const doc = parseDocument("$x$ " + code + " " + prose);
    expect(doc?.formulas).toBe(1);
    const block = doc?.blocks[0];
    expect(block?.kind === "paragraph" && block.inline.filter(item => item.kind !== "text" || item.text)).toEqual([
      { kind: "math", tex: "x", raw: "$x$" },
      { kind: "text", text: " " },
      { kind: "code", text: source },
      { kind: "text", text: " " + range + " " + path + " grep \\(" + word + " " },
      { kind: "strong", children: [{ kind: "text", text: word }] },
    ]);
  }), runs);
});

const texWithBraces = fc.tuple(
  fc.integer({ min: 0, max: 48 }),
  fc.array(fc.constantFrom("\\{", "\\}", "x", "\\\\{y}"), { maxLength: 8 }),
).map(([depth, pieces]) => "{".repeat(depth) + pieces.join("") + "x" + "}".repeat(depth));

it("accepts precisely the generated TeX with real brace depth at most 32", () => {
  fc.assert(fc.property(texWithBraces, (tex) => {
    // TeX control symbols consume a slash and the next character, even when
    // the next character is itself a slash. Count only bare braces.
    let depth = 0;
    let peak = 0;
    for (const [token] of tex.matchAll(/\\[\s\S]|[{}]/g)) {
      if (token === "{") peak = Math.max(peak, ++depth);
      if (token === "}") depth--;
    }
    if (peak <= 32) expect(() => validateComplexity(tex)).not.toThrow();
    else expect(() => validateComplexity(tex)).toThrow("Formula complexity limit");
  }), runs);
});
