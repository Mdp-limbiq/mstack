import { runTrial } from "./run.ts"
import { hooks } from "./trials.ts"

// Whether each hook runs, before the trials of the waking of the controller.
runTrial({ tool: ["claude", "codex"], in: ["desktop", "terminal"] }, ({ in: where, tool }) => hooks(tool, where))
