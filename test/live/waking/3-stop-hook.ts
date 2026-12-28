import { runTrial } from "./run.ts"
import { stopHook } from "./trials.ts"

// The hook of the end asks for the wait once, and a chat that was interrupted is woken too.
runTrial({ in: ["desktop", "terminal"] }, ({ in: where }) => stopHook(where))
