import { Effect } from "effect"
import { askArchitecture } from "../core/architectures/ask.ts"
import { readArchitecture } from "../core/architectures/read.ts"
import { decideArchitecture } from "../core/architectures/decide.ts"
import { dropArchitecture } from "../core/architectures/drop.ts"
import { moveStage } from "../core/architectures/move.ts"
import { submitArchitecture } from "../core/architectures/submit.ts"
import { program } from "../core/program/contract.ts"
import { architecture } from "../core/program/contracts/architecture.ts"
import { roleOfCall } from "../core/stages/work/caller.ts"
import { layerOf } from "../core/stages/work/layer.ts"
import { layerSystem } from "../platform/layer.ts"

export default program(architecture, {
  ask: {
    run: Effect.fnUntraced(function*(given, call) {
      return yield* askArchitecture(given, yield* roleOfCall(call), call)
    }),
    print: ({ id }) => `${id} has an architect.`
  },
  submit: {
    run: Effect.fnUntraced(function*(given, call) {
      return yield* submitArchitecture(given, yield* roleOfCall(call), call)
    }),
    print: ({ id, rev }) => `${id}, version ${rev}, is proposed.`
  },
  read: {
    run: Effect.fnUntraced(function*(given, call) {
      return yield* readArchitecture(given, yield* roleOfCall(call), call)
    }),
    print: ({ reader }) => `Reading requested from ${reader}.`
  },
  decide: {
    run: Effect.fnUntraced(function*(given, call) {
      return yield* decideArchitecture(given, yield* roleOfCall(call), call)
    }),
    print: ({ id }) => `${id} is decided. A change names it with \`architecture\`.`
  },
  drop: {
    run: Effect.fnUntraced(function*(given, call) {
      return yield* dropArchitecture(given, yield* roleOfCall(call), call)
    }),
    print: ({ id }) => `${id} ended, and nothing takes its place. Nobody owes anything about it.`
  },
  move: {
    run: Effect.fnUntraced(function*(given, call) {
      return yield* moveStage(given, yield* roleOfCall(call), call)
    }),
    print: ({ left, stage }) => `The project is in ${stage}. ${left} is past, and its triggers ask for nothing more.`
  }
}, layerOf(layerSystem))
