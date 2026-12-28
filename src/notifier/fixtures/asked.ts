import { Effect, Layer, Stream } from "effect"
import type { Caller } from "../../core/program/caller.ts"
import type { Project } from "../../core/program/place.ts"
import type { ProgramError } from "../../core/program/contract.ts"
import { Refused, Unavailable } from "../../core/schema/errors.ts"
import { Ask } from "../ask.ts"
import type { Asked, RefusedThere } from "../ask.ts"

// The other programs, that are of other pieces: each one gives what the test says, and what was asked is kept.

type Answers = Readonly<Record<string, (given: any, project: Project | undefined) => Stream.Stream<unknown, ProgramError>>>

export const asks = () => {
  const asked: Array<{ readonly name: string; readonly given: unknown; readonly project: string | undefined; readonly caller: Caller }> = []
  const answers: Record<string, Answers[string]> = {}
  let kept: Effect.Effect<ReadonlyArray<RefusedThere>, Unavailable> = Effect.succeed([])
  let opens: Effect.Effect<void, Unavailable> = Effect.void
  const ports: Array<{ readonly project: string; readonly serving: ReadonlyArray<number> }> = []
  return {
    asked,
    ports,
    answers,
    onPorts: (what: typeof opens) => void (opens = what),
    onKept: (what: typeof kept) => void (kept = what),
    names: () => asked.map(({ name }) => name),
    layer: Layer.succeed(Ask, {
      ask: ((its: { name: string }, _word: string, given: unknown, { caller, project }: Asked) => {
        asked.push({ name: its.name, given, project: project?.name, caller })
        return answers[its.name]?.(given, project) ?? Stream.fail(new Unavailable({ needs: `mstack ${its.name}`, says: "it is not there" }))
      }) as unknown as Ask["Service"]["ask"],
      sendKept: () => Effect.suspend(() => kept),
      keepPorts: (project, serving) => Effect.suspend(() => {
        ports.push({ project: project.name, serving })
        return opens
      })
    })
  }
}

export const refusal = new Refused({ rule: "not-the-controller", says: "it is not", satisfy: "make it one" })
