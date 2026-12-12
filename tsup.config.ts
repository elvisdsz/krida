import { readFileSync } from "node:fs";
import { defineConfig } from "tsup";

// Baked into both bundles so a mismatched `worker.js` is rejected at init.
const { version } = JSON.parse(readFileSync("package.json", "utf8")) as { version: string };
const define = { __KRIDA_VERSION__: JSON.stringify(version) };

export default defineConfig([
  {
    entry: ["src/index.ts"],
    format: ["cjs", "esm"],
    dts: true,
    // Configs build in parallel, and `--watch` rebuilds only the affected one, so keep worker.js.
    clean: ["!worker.js"],
    define,
    // `import.meta.url` (the default worker URL) is empty in CJS, and VisionEngine checks for that.
    esbuildOptions(options, { format }) {
      if (format === "cjs") options.logOverride = { "empty-import-meta": "silent" };
    },
  },
  {
    // Module worker with MediaPipe bundled in, since workers can't use the page's import map.
    // Not a classic worker, because dev servers such as Vite's treat every script they serve as
    // an ES module and may add `import` statements to it. `scripts/check-worker.mjs` checks the
    // output.
    entry: { worker: "src/worker/entry.ts" },
    format: ["esm"],
    platform: "browser",
    define,
    noExternal: ["@mediapipe/tasks-vision"],
    outExtension: () => ({ js: ".js" }),
  },
]);
