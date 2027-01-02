import { defineConfig } from "vitest/config";

export default defineConfig({
  // Injected by tsup at build time; read when `src/worker/protocol.ts` loads.
  define: { __KRIDA_VERSION__: JSON.stringify("test") },
});
