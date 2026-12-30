import { expect, it } from "vitest";
import { buildShellManifest } from "./shellManifest";

const file = (path: string, content = path) => ({
  path,
  content: Buffer.from(content),
});

it("lists the app's files and leaves out what the shell fetches on demand", () => {
  const manifest = buildShellManifest([
    file("index.html"),
    file("assets/index-abc.js"),
    file("sw.js"),
    file("workbox-123.js"),
    file("emoji/1f600.webp"),
    file("backgrounds/a.webp"),
    file("ios/180.png"),
    file("logo.svg"),
    file("shell-manifest.json"),
  ]);
  expect(manifest.files.map((entry) => entry.path)).toEqual([
    "assets/index-abc.js",
    "index.html",
    "logo.svg",
  ]);
  expect(manifest.files[1]).toEqual({
    path: "index.html",
    sha256: "0eb547304658805aad788d320f10bf1f292797b5e6d745a3bf617584da017051",
    size: 10,
  });
});

it("changes the build id only when a file changes", () => {
  const a = buildShellManifest([file("index.html"), file("assets/a.js")]);
  const reordered = buildShellManifest([
    file("assets/a.js"),
    file("index.html"),
  ]);
  const changed = buildShellManifest([
    file("index.html"),
    file("assets/a.js", "changed"),
  ]);
  expect(reordered.buildId).toBe(a.buildId);
  expect(changed.buildId).not.toBe(a.buildId);
});
