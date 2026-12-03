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
    // Classic worker with MediaPipe bundled in. Workers can't use the page's import map, and
    // MediaPipe's WASM loader needs `importScripts`, which module workers lack.
    entry: { worker: "src/worker/entry.ts" },
    format: ["iife"],
    platform: "browser",
    define,
    noExternal: ["@mediapipe/tasks-vision"],
    outExtension: () => ({ js: ".js" }),
  },
]);
