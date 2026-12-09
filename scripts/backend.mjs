// Run the backend's Python with arguments, e.g. `node scripts/backend.mjs -m pytest`.
import { BACKEND, run, venvPython } from "./common.mjs";

run(venvPython(), process.argv.slice(2), { cwd: BACKEND });
