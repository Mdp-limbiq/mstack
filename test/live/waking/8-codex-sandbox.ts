import { runTrial } from "./run.ts"
import { codexSandbox } from "./trials.ts"

// mstack opens its stores from the sandbox of Codex with what `controller here` asks for, and not without it.
runTrial({ in: ["desktop", "terminal"] }, ({ in: where }) => codexSandbox(where))
