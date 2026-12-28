import { runTrial } from "./run.ts"
import { longWait } from "./trials.ts"

// The same, in a terminal.
runTrial({ mac: ["awake", "asleep"] }, ({ mac }) => longWait("terminal", mac === "asleep"))
