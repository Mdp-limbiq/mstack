import { runTrial } from "./run.ts"
import { codexResume } from "./trials.ts"

// Codex refuses a second program on a chat that is open.
runTrial({ in: ["desktop", "terminal"] }, ({ in: where }) => codexResume(where))
