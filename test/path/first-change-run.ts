import { runTrial } from "../live/run.ts"
import { tryFirstChange } from "../live/first-change/trial.ts"

// `test/live/first-change.ts`, with the build and the servers that a test made up.

const { env, mstack } = JSON.parse(process.env["MSTACK_TEST_BUILT"]!) as { readonly env: Readonly<Record<string, string>>; readonly mstack: string }

runTrial(({ minutes = 90, reviewer = "", ...given }) => tryFirstChange({ ...given, reviewer, minutes, mstack, env }))
