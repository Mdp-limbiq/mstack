import { Effect } from "effect"
import { tryFirstChange } from "./first-change/trial.ts"
import { runTrial } from "./run.ts"

runTrial(({ minutes = 90, reviewer, ...given }) =>
  reviewer === undefined || reviewer === given.model
    ? Effect.fail("the reviewer needs another model than the writer: --reviewer <model>")
    : tryFirstChange({ ...given, reviewer, minutes }))
