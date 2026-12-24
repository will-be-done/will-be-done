import { createHash } from "crypto";
import fs from "fs";
import path from "path";
import type { Plugin } from "vite";

// The iOS app downloads every file listed here and serves the web app from the
// device (apps/ios/WillBeDone/Web/AssetStore.swift). Emoji and background
// photos are fetched on demand instead, as the service worker does.
export const SHELL_MANIFEST_FILE = "shell-manifest.json";

const included = /\.(js|css|html|woff2|json|svg|wasm|webmanifest|png)$/;
const excluded = [
  /^sw\.js$/,
  /^workbox-[^/]+\.js$/,
  /^emoji\//,
  /^backgrounds\//,
  /^(android|ios|windows11)\//,
  new RegExp(`^${SHELL_MANIFEST_FILE.replace(".", "\\.")}$`),
];

export type ShellManifest = {
  buildId: string;
  files: { path: string; sha256: string; size: number }[];
};

export function buildShellManifest(
  files: { path: string; content: Buffer }[],
): ShellManifest {
  const entries = files
    .filter(
      (file) =>
        included.test(file.path) &&
        !excluded.some((pattern) => pattern.test(file.path)),
    )
    .map((file) => ({
      path: file.path,
      sha256: createHash("sha256").update(file.content).digest("hex"),
      size: file.content.length,
    }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const buildId = createHash("sha256")
    .update(entries.map((entry) => `${entry.path}\0${entry.sha256}`).join("\n"))
    .digest("hex")
    .slice(0, 20);
  return { buildId, files: entries };
}

function listFiles(root: string, dir = ""): string[] {
  return fs
    .readdirSync(path.join(root, dir), { withFileTypes: true })
    .flatMap((entry) => {
      const relative = dir ? `${dir}/${entry.name}` : entry.name;
      return entry.isDirectory() ? listFiles(root, relative) : [relative];
    });
}

export function shellManifestPlugin(): Plugin {
  let outDir = "";
  return {
    name: "will-be-done-shell-manifest",
    apply: "build",
    enforce: "post",
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle: {
      order: "post",
      handler() {
        const manifest = buildShellManifest(
          listFiles(outDir).map((file) => ({
            path: file,
            content: fs.readFileSync(path.join(outDir, file)),
          })),
        );
        fs.writeFileSync(
          path.join(outDir, SHELL_MANIFEST_FILE),
          JSON.stringify(manifest),
        );
      },
    },
  };
}
