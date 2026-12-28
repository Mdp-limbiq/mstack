import { Effect } from "effect"
import type { Form, Handler } from "../../../src/core/program/contract.ts"
import { mstackPlugin } from "../../../src/dsh/supervisor/plugin.ts"
import { loadProgram } from "../../../src/programs/index.ts"
import { cutHere } from "../cut-here.ts"
import { layerParts } from "../layer.ts"

// The CTO has called request_take, but the tool has not written even its intent.
const load = Effect.fnUntraced(function*(name: string) {
  const program = yield* loadProgram(name)
  if (name !== "request") return program
  const take = program.handlers.take as Handler<Form>
  const run: typeof take.run = (given, call) => Effect.andThen(cutHere("before the request is taken"), () => take.run(given, call))
  return { ...program, handlers: { ...program.handlers, take: { ...take, run } } }
})

export const { apply, inject, name } = mstackPlugin({ layer: layerParts, load })
export { accounts, guides, search, shell } from "../../../src/dsh/index.ts"
