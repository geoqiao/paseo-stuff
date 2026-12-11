import { describe, expect, it, vi } from "vitest";
import { mathjax } from "mathjax-full/js/mathjax.js";
import { createMathRenderer } from "./render";
import { renderInput, type RenderInput } from "../shared/contracts";

const input: RenderInput = { tex: "x^2", color: "#eeeeee", fontSize: 18, scale: 2, display: true };
describe("real MathJax → embedded WASM → PNG", () => {
  it("typesets 25 simultaneous formulas during cold and warm startup", async () => {
    const renderer = createMathRenderer({ maxEntries: 0 });
    const renderBatch = () => Promise.all(Array.from({ length: 25 }, (_, i) =>
      renderer.render({ ...input, tex: `x^${i}` })));
    const stopped = createMathRenderer();
    const stoppedTask = stopped.render(input);
    stopped.dispose();
    try {
      for (const result of await renderBatch()) expect(result).toMatchObject({ ok: true });
      for (const result of await renderBatch()) expect(result).toMatchObject({ ok: true });
      expect(await stoppedTask).toEqual({ ok: false, reason: "Renderer stopped" });
      expect(stopped.stats().bytes).toBe(0);
    } finally { renderer.dispose(); }
  });

  it("reuses one document and isolates labels and tags even after an error", async () => {
    const formulas = [
      String.raw`\ref{local}`,
      String.raw`x\tag{A}\label{local}`,
      String.raw`y\label{local}`,
      String.raw`\tag{C}\label{bad}\badUnknownCommand`,
      String.raw`z\label{bad}`,
      String.raw`\ref{local}+\ref{bad}`,
    ];
    const expected = [];
    const render = (renderer: ReturnType<typeof createMathRenderer>, tex: string) =>
      renderer.render({ ...input, tex });
    for (const tex of formulas) {
      const fresh = createMathRenderer();
      try { expected.push(await render(fresh, tex)); }
      finally { fresh.dispose(); }
    }
    expect(expected.map((result) => result.ok)).toEqual([false, false, true, false, true, false]);
    const document = vi.spyOn(mathjax, "document");
    const renderer = createMathRenderer({ maxEntries: 0 });
    try {
      for (const [index, tex] of formulas.entries()) {
        expect(await render(renderer, tex)).toEqual(expected[index]);
      }
      expect(document).toHaveBeenCalledTimes(1);
    } finally {
      document.mockRestore();
      renderer.dispose();
    }
  });

  it("isolates AMS operator declarations between calls", async () => {
    const renderer = createMathRenderer({ maxEntries: 0 });
    try {
      expect((await renderer.render(input)).ok).toBe(true);
      const tex = String.raw`\paseotest(x)`;
      expect((await renderer.render({ ...input, tex: String.raw`\DeclareMathOperator{\paseotest}{test}` + tex })).ok).toBe(true);
      expect((await renderer.render({ ...input, tex })).ok).toBe(false);
    } finally { renderer.dispose(); }
  });

  it.each([
    ["#f00", "#ff0000"], ["#f008", "#ff000088"],
    ["rgb(255, 0, 0)", "#ff0000"], ["rgba(255, 0, 0, .5)", "#ff00007f"],
    ["hsl(0, 100%, 50%)", "#ff0000"], ["hsla(0, 100%, 50%, .5)", "#ff00007f"],
    ["rgb(255 0 0 / 50%)", "#ff00007f"], ["hsl(1turn 100% 50%)", "#ff0000"],
    ["rgb(50% 0 0)", "#800000"], ["hsl(.5turn 100% 50%)", "#00ffff"],
  ])("renders theme color %s equivalently to %s", async (color, hex) => {
    const renderer = createMathRenderer();
    try {
      const expected = await renderer.render({ ...input, color: hex });
      expect(expected.ok).toBe(true);
      expect(await renderer.render({ ...input, color })).toEqual(expected);
    } finally { renderer.dispose(); }
  });

  it.each(['red;" onclick="alert(1)', 'rgb(1,2,3)" onclick="alert(1)', "rgba(1,2,3)", "hsl(0,1,2)", "url(#fill)", "#12345"])(
    "rejects unsupported or unsafe SVG color %s", color => {
      expect(renderInput.safeParse({ ...input, color }).success).toBe(false);
    },
  );
  it.each([
    String.raw`x = \frac{-b \pm \sqrt{b^2-4ac}}{2a}`,
    String.raw`\begin{pmatrix}a&b\\c&d\end{pmatrix}`,
    String.raw`\int_0^\infty e^{-x^2}\,dx=\frac{\sqrt{\pi}}{2}`,
    String.raw`\begin{aligned}a&=b+c\\&=d\end{aligned}`,
  ])("typesets %s with PNG bounds", async tex => {
    const renderer = createMathRenderer();
    try {
      const result = await renderer.render({ ...input, tex });
      expect(result.ok).toBe(true);
      if (result.ok) {
        const png = Buffer.from(result.uri.split(",")[1], "base64");
        expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
        expect(png.readUInt32BE(16)).toBe(result.width * 2);
        expect(png.readUInt32BE(20)).toBe(result.height * 2);
        expect(result.width).toBeGreaterThan(10);
        expect(result.height).toBeGreaterThan(10);
      }
    } finally { renderer.dispose(); }
  });
  it("typesets inline formulas smaller, with their depth below the baseline", async () => {
    const renderer = createMathRenderer();
    try {
      const tex = String.raw`\frac{a}{b}`;
      const block = await renderer.render({ ...input, tex });
      const inline = await renderer.render({ ...input, tex, display: false });
      const flat = await renderer.render({ ...input, tex: "x^2", display: false });
      expect(block.ok && inline.ok && flat.ok).toBe(true);
      if (block.ok && inline.ok && flat.ok) {
        expect(inline.height).toBeLessThan(block.height);
        expect(inline.depth).toBeGreaterThan(flat.depth);
        expect(flat.depth).toBeGreaterThanOrEqual(2);
        expect(inline.depth).toBeLessThan(inline.height);
      }
    } finally { renderer.dispose(); }
  });
  it("caches by color and density, evicts and disposes", async () => {
    const renderer = createMathRenderer({ maxEntries: 2 });
    const a = await renderer.render(input);
    expect(await renderer.render(input)).toBe(a);
    const light = await renderer.render({ ...input, color: "#111111" });
    expect(light).not.toEqual(a);
    await renderer.render({ ...input, scale: 3 });
    expect(renderer.stats().entries).toBe(2);
    expect(renderer.stats().bytes).toBeGreaterThan(0);
    renderer.dispose(); renderer.dispose();
    expect(renderer.stats()).toMatchObject({ entries: 0, bytes: 0, pending: 0 });
    expect((await renderer.render(input)).ok).toBe(false);
  });
  it.each(["", "x".repeat(4097), String.raw`\badUnknownCommand{1}`,
    String.raw`\frac{a`, String.raw`\require{html}`, String.raw`\href{https://example.com}{x}`,
    String.raw`\def\x{\x}\x`, String.raw`\rule{99999em}{99999em}`,
    "{".repeat(40) + "x" + "}".repeat(40),
  ])("retains source on malformed/unsafe/oversize input %s", async tex => {
    const renderer = createMathRenderer();
    try { expect((await renderer.render({ ...input, tex })).ok).toBe(false); }
    finally { renderer.dispose(); }
  });
  it.each([
    ["escaped closing braces", "\\}".repeat(40) + "{".repeat(70) + "x" + "}".repeat(70)],
    ["unmatched closing braces", "}".repeat(40) + "{".repeat(70) + "x" + "}".repeat(70)],
    ["an opening brace after two backslashes", "\\\\{" + "{".repeat(32) + "x" + "}".repeat(33)],
    ["a closing brace after three backslashes", "{".repeat(32) + "\\\\\\}{" + "x" + "}".repeat(33)],
  ])("enforces the depth limit with %s", async (_name, tex) => {
    const renderer = createMathRenderer();
    const document = vi.spyOn(mathjax, "document");
    try {
      const result = await renderer.render({ ...input, tex });
      expect(document).not.toHaveBeenCalled();
      expect(result.ok).toBe(false);
    } finally {
      document.mockRestore();
      renderer.dispose();
    }
  });
  it.each([
    "\\{".repeat(40) + "{".repeat(32) + "x" + "}".repeat(32),
    "{".repeat(32) + "\\\\}{" + "x" + "}".repeat(32),
  ])("renders the depth boundary with escaped braces in %s", async (tex) => {
    const renderer = createMathRenderer();
    try { expect((await renderer.render({ ...input, tex })).ok).toBe(true); }
    finally { renderer.dispose(); }
  });
});
