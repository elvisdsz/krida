// Checks that dist/worker.js is a self-contained module worker script. Workers can't use the
// page's import map, so a static `import` (e.g. of `@mediapipe/tasks-vision`) would fail to resolve.
// Dynamic `import()` is allowed because MediaPipe uses it to load its WASM loader at runtime.
// Uses es-module-lexer, the same parser Vite uses to analyze the scripts it serves.
import { readFileSync } from "node:fs";
import { init, parse } from "es-module-lexer";

const file = "dist/worker.js";
const source = readFileSync(file, "utf8");
await init();
const [imports, exports] = parse(source, file);

const problems = [
  ...imports
    .filter((entry) => entry.type === "static" || entry.type === "reexport-star")
    .map((entry) => `static import of "${entry.specifier}"`),
  ...exports.map((entry) => `export "${"name" in entry ? entry.name : "*"}"`),
];

if (problems.length > 0) {
  console.error(`${file} must be self-contained, but it has:\n  ${problems.join("\n  ")}`);
  process.exit(1);
}
console.log(`${file}: self-contained module worker script`);
