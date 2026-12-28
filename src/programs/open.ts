import { Effect } from "effect"
import { open } from "../core/program/contracts/open.ts"
import { program } from "../core/program/contract.ts"
import { Misused } from "../core/schema/errors.ts"
import { amend } from "../core/stages/work/amend.ts"
import { roleOfCall } from "../core/stages/work/caller.ts"
import { layerOf } from "../core/stages/work/layer.ts"
import { startOpening } from "../core/stages/work/start.ts"
import { layerSystem } from "../platform/layer.ts"

export default program(open, {
  only: {
    run: Effect.fnUntraced(function*(given, call) {
      const by = call.caller._tag === "Supervisor" ? null : (yield* roleOfCall(call)).address
      if (given.amend !== true) return yield* startOpening(given, by, call)
      return by === null ? yield* new Misused({ says: "the supervisor corrects no change" }) : yield* amend(given, by, call)
    }),
    print: ({ change, lines, overlaps, workspace, writer }) =>
      [
        `${change} is open. ${writer} writes it in ${workspace}`,
        ...overlaps.map((one) =>
          `${one.change} touches ${one.files.join(", ")} too. ${one.after_helps ? `It was handed over already, so waiting for it with --after ${one.change} helps` : "Most such pairs meet in no line: --after is not worth it"}`),
        ...lines
      ].join("\n")
  }
}, layerOf(layerSystem))
