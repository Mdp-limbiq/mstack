import { Effect } from "effect"
import { askRun } from "../core/operators/ask-run.ts"
import { reportRun } from "../core/operators/report.ts"
import { program } from "../core/program/contract.ts"
import { runbook } from "../core/program/contracts/runbook.ts"
import { roleOfCall } from "../core/stages/work/caller.ts"
import { layerOf } from "../core/stages/work/layer.ts"
import { layerSystem } from "../platform/layer.ts"

export default program(runbook, {
  report: {
    run: Effect.fnUntraced(function*(given, call) {
      return yield* reportRun(given, yield* roleOfCall(call), call)
    }),
    print: ({ id, to }) => `${to} has the report, ${id}. If no other run is due, end your turn.`
  },
  run: {
    run: Effect.fnUntraced(function*(given, call) {
      return yield* askRun(given, yield* roleOfCall(call), call)
    }),
    print: ({ due_at, name, operator }) => `${operator} owes the run of \`${name}\` of ${due_at}. Its report comes to the CTO of the runbook.`
  }
}, layerOf(layerSystem))
