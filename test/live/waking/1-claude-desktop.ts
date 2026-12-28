import { runTrial } from "./run.ts"
import { longWait } from "./trials.ts"

// A chat of the desktop application of Claude is woken after more than an hour, or with the Mac asleep.
runTrial({ mac: ["awake", "asleep"] }, ({ mac }) => longWait("desktop", mac === "asleep"))
