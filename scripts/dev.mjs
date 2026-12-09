// Start the FastAPI backend and the Vite dev server together (Ctrl+C stops both).
// Ports: API_PORT (default 8000) and WEB_PORT (default 5173).
import { existsSync } from "node:fs";
import path from "node:path";
import { BACKEND, FRONTEND, IS_WIN, NPM, start, venvPython } from "./common.mjs";
import { spawnSync } from "node:child_process";

const apiPort = process.env.API_PORT ?? "8000";
const webPort = process.env.WEB_PORT ?? "5173";
const apiOnly = process.argv.includes("--api-only");
const webOnly = process.argv.includes("--web-only");
const env = {
  ...process.env,
  API_PORT: apiPort,
  WEB_PORT: webPort,
  PDF_WIZARD_CORS: `http://localhost:${webPort},http://127.0.0.1:${webPort}`,
  PYTHONUNBUFFERED: "1",
};

if (!webOnly) venvPython();
if (!apiOnly && !existsSync(path.join(FRONTEND, "node_modules"))) {
  console.error("\n  Frontend dependencies missing. Run `npm run setup` first.\n");
  process.exit(1);
}

const children = [];
if (!webOnly) {
  children.push(start("api", "36", venvPython(),
    ["-m", "uvicorn", "app.main:app", "--reload", "--reload-dir", "app", "--host", "127.0.0.1", "--port", apiPort],
    { cwd: BACKEND, env }));
}
if (!apiOnly) {
  children.push(start("web", "35", NPM, ["run", "dev"], { cwd: FRONTEND, env }));
}

console.log(`\n  PDF Mapping Wizard\n  ─ App:  http://localhost:${webPort}\n  ─ API:  http://127.0.0.1:${apiPort}/docs\n  Press Ctrl+C to stop.\n`);

let stopping = false;
function stopAll(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const c of children) {
    if (c.exitCode !== null) continue;
    // npm/uvicorn spawn their own children; kill the whole tree on Windows.
    if (IS_WIN) spawnSync("taskkill", ["/pid", String(c.pid), "/T", "/F"], { stdio: "ignore" });
    else c.kill("SIGTERM");
  }
  process.exit(code);
}
for (const c of children) c.on("exit", (code) => !stopping && (console.log(`\n  A server exited (code ${code}); stopping.`), stopAll(code ?? 1)));
process.on("SIGINT", () => stopAll(0));
process.on("SIGTERM", () => stopAll(0));
