import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const MAX_TEXT = 96_000;
export const MAX_FORMULAS = 64;
export const RENDERER_BUSY = "Renderer busy; retry this formula";
export const MAX_TEX = 4096;

// Accept only numeric CSS colors. resvg needs comma-separated functions, so
// convert the space/slash syntax before the value reaches the SVG attributes.
const hexColor = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const component = "[+-]?(?:[0-9]+(?:\\.[0-9]+)?|\\.[0-9]+)";
const channel = new RegExp(`^${component}%?$`);
const hue = new RegExp(`^(${component})(deg|grad|rad|turn)?$`);
const degrees = { deg: 1, grad: 0.9, rad: 180 / Math.PI, turn: 360 };
const proportion = (value: number) => Math.min(1, Math.max(0, value));

function hslToRgb(hue: number, saturation: number, lightness: number): string[] {
  const sector = ((hue % 360) + 360) % 360 / 30;
  const chroma = saturation * Math.min(lightness, 1 - lightness);
  return [0, 8, 4].map(offset => {
    const angle = (offset + sector) % 12;
    return String(Math.round(255 * (lightness - chroma * Math.max(-1, Math.min(angle - 3, 9 - angle, 1)))));
  });
}

function normalizeColor(value: string): string | undefined {
  if (hexColor.test(value)) return value;
  const fn = /^(rgb|hsl)(a?)\(([+\d.% ,/\ta-z-]+)\)$/.exec(value);
  if (!fn) return;
  const [, name, alphaSuffix, body] = fn;
  const legacy = body.includes(",");
  const parts = body.split(legacy ? "," : "/").map(part => part.trim());
  if (legacy ? parts.length !== (alphaSuffix ? 4 : 3) : parts.length > 2) return;
  let channels = legacy ? parts.slice(0, 3) : parts[0].split(/[ \t]+/);
  const alpha = legacy ? parts[3] : parts[1];
  if (channels.length !== 3 || (alpha !== undefined && !channel.test(alpha))) return;
  if (name === "hsl") {
    const angle = hue.exec(channels[0]);
    if (!angle || !channels.slice(1).every(part => part.endsWith("%") && channel.test(part))) return;
    const unit = (angle[2] ?? "deg") as keyof typeof degrees;
    const saturation = proportion(Number(channels[1].slice(0, -1)) / 100);
    const lightness = proportion(Number(channels[2].slice(0, -1)) / 100);
    channels = hslToRgb(Number(angle[1]) * degrees[unit], saturation, lightness);
  } else {
    if (!channels.every(part => channel.test(part))) return;
    channels = channels.map(part => {
      const fraction = part.endsWith("%") ? Number(part.slice(0, -1)) / 100 : Number(part) / 255;
      return String(Math.round(255 * proportion(fraction)));
    });
  }
  if (alpha !== undefined) {
    const opacity = alpha.endsWith("%") ? Number(alpha.slice(0, -1)) / 100 : Number(alpha);
    channels.push(proportion(opacity).toFixed(8));
  }
  return `rgb${alpha !== undefined ? "a" : ""}(${channels.join(", ")})`;
}

const colorInput = z.string().max(100).transform((raw, ctx) => {
  const color = normalizeColor(raw.trim().toLowerCase());
  if (color !== undefined) return color;
  ctx.addIssue({ code: "custom", message: "Unsupported color" });
  return z.NEVER;
});

export const renderInput = z.object({
  tex: z.string().trim().min(1).max(MAX_TEX),
  color: colorInput,
  fontSize: z.number().int().min(12).max(28),
  scale: z.number().int().min(1).max(3),
  display: z.boolean(),
}).strict();
export const renderOutput = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    uri: z.string().max(1_400_000).startsWith("data:image/png;base64,"),
    width: z.number().positive().max(2400),
    height: z.number().positive().max(800),
    // Pixels of the image below the text baseline, for inline alignment.
    depth: z.number().min(0).max(800),
  }),
  z.object({ ok: z.literal(false), reason: z.string().max(200) }),
]);
export type RenderInput = z.output<typeof renderInput>;
export type RenderOutput = z.output<typeof renderOutput>;
export const renderMath = defineRpc({ name: "math.render", input: renderInput, output: renderOutput });
export const messageData = z.object({ text: z.string().max(MAX_TEXT) });
export const MATH_KIND = "block-math-message";
