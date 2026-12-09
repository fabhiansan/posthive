// Runs the Canvas browser regressions in order, passing --allow-skip and other flags to both.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
for (const file of ["canvas-clip.test.mjs", "canvas-paint.test.mjs", "canvas-group.test.mjs", "canvas-import.test.mjs", "canvas-f5.test.mjs"]) {
  const result = spawnSync(process.execPath, [join(here, file), ...args], { stdio: "inherit", env: process.env });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
