import { describe, expect, it } from "vitest";
import { lightness, mix, parseHex } from "./color";
import { presetThemes } from "./presets";
import { exportThemeJson, parseThemeJson } from "./themeJson";
import { resolveTokens, themeTokenKeys } from "./tokens";

describe("color", () => {
  it("mixes in oklab and keeps alpha", () => {
    expect(mix("#000000", "#ffffff", 0)).toBe("#000000");
    expect(mix("#000000", "#ffffff", 1)).toBe("#ffffff");
    expect(mix("#ffffff00", "#ffffff", 0.5)).toBe("#ffffff80");
    expect(parseHex("#abc")).toEqual(parseHex("#aabbcc"));
  });
});

describe("resolveTokens", () => {
  it("lets overrides win over derived colors", () => {
    const tokens = resolveTokens(
      { background: "#000000", accent: "#ff0000", text: "#123456" },
      "dark",
    );
    expect(tokens.text).toBe("#123456");
    expect(tokens.accent).toBe("#ff0000");
  });

  it("derives readable text for every preset and scheme", () => {
    for (const theme of presetThemes) {
      for (const scheme of ["light", "dark"] as const) {
        const tokens = resolveTokens(theme[scheme], scheme);
        expect(themeTokenKeys.every((key) => parseHex(tokens[key]))).toBe(true);
        const contrast = Math.abs(
          lightness(tokens.text) - lightness(tokens.background),
        );
        expect(contrast, `${theme.id} ${scheme}`).toBeGreaterThan(0.6);
      }
    }
  });
});

describe("theme JSON", () => {
  it("round-trips an exported theme", () => {
    const theme = {
      name: "Aurora",
      light: { background: "#ffffff", accent: "#346bf1" },
      dark: { background: "#000000", accent: "#346bf1", card: "#11111180" },
      css: ".x { color: red }",
    };
    expect(parseThemeJson(exportThemeJson(theme))).toEqual(theme);
  });

  it("drops non-hex colors and rejects themes without colors", () => {
    expect(
      parseThemeJson(
        JSON.stringify({ light: { background: "url(x)", accent: "#fff" } }),
      ),
    ).toEqual({
      name: "Imported",
      light: { accent: "#fff" },
      dark: {},
      css: "",
    });
    expect(parseThemeJson(JSON.stringify({ name: "x", light: {} }))).toBeNull();
    expect(parseThemeJson("not json")).toBeNull();
  });
});
