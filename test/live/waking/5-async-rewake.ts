import { runTrial } from "./run.ts"
import { asyncRewake } from "./trials.ts"

// Whether the desktop application lets a hook wait for longer than it lets a chat rest.
runTrial({}, () => asyncRewake())
