// One-time setup: backend virtualenv + Python deps, frontend npm deps, sample PDF.
import { existsSync } from "node:fs";
import { BACKEND, FRONTEND, NPM, VENV_PY, findSystemPython, run } from "./common.mjs";

if (!existsSync(VENV_PY)) {
  const py = findSystemPython();
  if (!py) {
    console.error("Python 3.10+ is required. Install it from https://www.python.org/downloads/ and re-run.");
    process.exit(1);
  }
  run(py[0], [...py[1], "-m", "venv", ".venv"], { cwd: BACKEND });
}
run(VENV_PY, ["-m", "pip", "install", "--upgrade", "pip"], { cwd: BACKEND });
run(VENV_PY, ["-m", "pip", "install", "-r", "requirements.txt"], { cwd: BACKEND });
run(NPM, ["install"], { cwd: FRONTEND });
run(VENV_PY, ["tools/make_sample_pdf.py"], { cwd: BACKEND });

console.log("\n  Setup complete. Start the app with:  npm run dev\n");
