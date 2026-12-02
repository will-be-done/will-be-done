export type Rgba = { r: number; g: number; b: number; a: number };
type Oklab = { l: number; a: number; b: number; alpha: number };

const HEX_RE = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

export const isHexColor = (value: string) => HEX_RE.test(value.trim());

export function parseHex(value: string): Rgba | null {
  const match = HEX_RE.exec(value.trim());
  if (!match) return null;
  let hex = match[1];
  if (hex.length <= 4) {
    hex = [...hex].map((ch) => ch + ch).join("");
  }
  const channel = (i: number) => parseInt(hex.slice(i, i + 2), 16) / 255;
  return {
    r: channel(0),
    g: channel(2),
    b: channel(4),
    a: hex.length === 8 ? channel(6) : 1,
  };
}

export function formatHex({ r, g, b, a }: Rgba): string {
  const byte = (v: number) =>
    Math.round(Math.min(1, Math.max(0, v)) * 255)
      .toString(16)
      .padStart(2, "0");
  const alpha = Math.round(a * 255) >= 255 ? "" : byte(a);
  return `#${byte(r)}${byte(g)}${byte(b)}${alpha}`;
}

const toLinear = (v: number) =>
  v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
const fromLinear = (v: number) =>
  v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;

function toOklab({ r, g, b, a }: Rgba): Oklab {
  const lr = toLinear(r);
  const lg = toLinear(g);
  const lb = toLinear(b);
  const l = Math.cbrt(
    0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb,
  );
  const m = Math.cbrt(
    0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb,
  );
  const s = Math.cbrt(
    0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb,
  );
  return {
    l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    alpha: a,
  };
}

function fromOklab({ l, a, b, alpha }: Oklab): Rgba {
  const l_ = Math.pow(l + 0.3963377774 * a + 0.2158037573 * b, 3);
  const m_ = Math.pow(l - 0.1055613458 * a - 0.0638541728 * b, 3);
  const s_ = Math.pow(l - 0.0894841775 * a - 1.291485548 * b, 3);
  return {
    r: fromLinear(4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_),
    g: fromLinear(-1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_),
    b: fromLinear(-0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_),
    a: alpha,
  };
}

/** Converts `oklch(L% C H / A)` components to hex; used to author presets. */
export function oklchToHex(l: number, c: number, h: number, alpha = 1) {
  const rad = (h * Math.PI) / 180;
  return formatHex(
    fromOklab({ l, a: c * Math.cos(rad), b: c * Math.sin(rad), alpha }),
  );
}

/** Like CSS `color-mix(in oklab, from, to amount)`, premultiplied by alpha. */
export function mix(from: string, to: string, amount: number): string {
  const a = parseHex(from);
  const b = parseHex(to);
  if (!a || !b) return from;
  const x = toOklab(a);
  const y = toOklab(b);
  const alpha = x.alpha * (1 - amount) + y.alpha * amount;
  if (alpha === 0) return formatHex({ r: 0, g: 0, b: 0, a: 0 });
  const blend = (p: number, q: number) =>
    (p * x.alpha * (1 - amount) + q * y.alpha * amount) / alpha;
  return formatHex(
    fromOklab({
      l: blend(x.l, y.l),
      a: blend(x.a, y.a),
      b: blend(x.b, y.b),
      alpha,
    }),
  );
}

export function withAlpha(color: string, alpha: number): string {
  const rgba = parseHex(color);
  if (!rgba) return color;
  return formatHex({ ...rgba, a: rgba.a * alpha });
}

export const opaque = (color: string) => {
  const rgba = parseHex(color);
  return rgba ? formatHex({ ...rgba, a: 1 }) : color;
};

/** Perceptual lightness in 0..1. */
export function lightness(color: string): number {
  const rgba = parseHex(color);
  return rgba ? toOklab(rgba).l : 0;
}
