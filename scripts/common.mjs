import { existsSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const BACKEND = path.join(ROOT, "backend");
export const FRONTEND = path.join(ROOT, "frontend");
export const IS_WIN = process.platform === "win32";
export const VENV_PY = IS_WIN
  ? path.join(BACKEND, ".venv", "Scripts", "python.exe")
  : path.join(BACKEND, ".venv", "bin", "python");
export const NPM = IS_WIN ? "npm.cmd" : "npm";

/** First system Python >= 3.10 found on PATH (used only to create the venv). */
export function findSystemPython() {
  const candidates = IS_WIN
    ? [["py", ["-3"]], ["python", []], ["python3", []]]
    : [["python3", []], ["python", []]];
  for (const [cmd, pre] of candidates) {
    const r = spawnSync(cmd, [...pre, "-c", "import sys; print(sys.version_info >= (3, 10))"], { encoding: "utf8" });
    if (r.status === 0 && r.stdout.trim() === "True") return [cmd, pre];
  }
  return null;
}

export function venvPython() {
  if (!existsSync(VENV_PY)) {
    console.error("\n  Backend virtualenv not found. Run `npm run setup` first.\n");
    process.exit(1);
  }
  return VENV_PY;
}

/** .cmd files need a shell on Windows; pass them as one string (our args never contain spaces). */
function cmdline(cmd, args) {
  if (IS_WIN && cmd.endsWith(".cmd")) return [`${cmd} ${args.join(" ")}`, [], { shell: true }];
  return [cmd, args, {}];
}

export function run(cmd, args, opts = {}) {
  console.log(`\n> ${cmd} ${args.join(" ")}`);
  const [c, a, o] = cmdline(cmd, args);
  const r = spawnSync(c, a, { stdio: "inherit", ...o, ...opts });
  if (r.status !== 0) {
    console.error(`\n  Command failed (${r.status ?? r.error?.message}): ${cmd} ${args.join(" ")}\n`);
    process.exit(r.status ?? 1);
  }
}

export function start(name, color, cmd, args, opts = {}) {
  const [c, a, o] = cmdline(cmd, args);
  const child = spawn(c, a, { ...o, ...opts, stdio: ["ignore", "pipe", "pipe"] });
  const tag = `\x1b[${color}m[${name}]\x1b[0m `;
  const pipe = (stream, out) => {
    let buf = "";
    stream.on("data", (d) => {
      buf += d.toString();
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? "";
      for (const l of lines) out.write(tag + l + "\n");
    });
  };
  pipe(child.stdout, process.stdout);
  pipe(child.stderr, process.stderr);
  return child;
}
