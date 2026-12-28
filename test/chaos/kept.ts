import { Cause, Effect, Exit } from "effect"
import { appendFileSync, constants, cpSync, lstatSync, mkdirSync, renameSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { Processes } from "../../src/core/services/platform.ts"
import type { Result } from "../live/trials.ts"
import { makeWorld, outsideTemporary } from "../support/world.ts"
import type { World } from "../support/world.ts"

// A run that does not end in GOOD leaves its whole computer in a folder of its own, whatever ended it. Only a person
// takes one away: nothing here deletes a folder that was kept, or writes in one that is there.

export interface KeepOptions {
  readonly seed: number
  readonly print: (text: string) => Effect.Effect<void>
  /** Where the computer of a run that is not good is left. Without it, `placeOf`. */
  readonly keep?: string | undefined
  /** Told where it was left, once it is there. */
  readonly kept?: ((folder: string) => void) | undefined
}

/** git ignores it, and it is in the same disk as the worlds. */
export const placeOf = (seed: number, now = new Date()): string =>
  join(import.meta.dirname, "../../build/kept", `${now.toISOString().slice(0, 19).replaceAll(":", "-")}-seed-${seed}`)

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code

/** A new empty folder with that name, or with the first one beside it that nobody has. */
const newFolder = (wanted: string): string => {
  mkdirSync(dirname(wanted), { recursive: true })
  for (let at = 1;; at++) {
    const folder = at === 1 ? wanted : `${wanted}-${at}`
    try {
      mkdirSync(folder, { mode: 0o700 })
      return folder
    } catch (error) {
      if (codeOf(error) !== "EEXIST") throw error
    }
  }
}

/** Moves a folder, or clones it to another disk. Nobody can be writing in it. */
export const moveTo = (root: string, wanted: string): string => {
  const folder = newFolder(resolve(wanted))
  try {
    renameSync(root, folder)
  } catch (error) {
    if (codeOf(error) !== "EXDEV") throw error
    // A socket of a program that ended cannot be copied, and says nothing
    const isCopied = (path: string) => [lstatSync(path)].every((one) => one.isFile() || one.isDirectory() || one.isSymbolicLink())
    cpSync(root, folder, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true, mode: constants.COPYFILE_FICLONE, filter: isCopied })
  }
  return folder
}

/** `run` in a new computer, that stays when `run` is given up, breaks, is interrupted, or gives a result that is not good. */
export const inKeptWorld = <E, R>(
  { keep, kept, print, seed }: KeepOptions,
  run: (world: World, print: KeepOptions["print"]) => Effect.Effect<Result, E, R>
) =>
  Effect.gen(function*() {
    const processes = yield* Processes
    const world = yield* makeWorld({ inside: outsideTemporary, bare: true })
    const note = (text: string) => Effect.sync(() => appendFileSync(join(world.root, "run.log"), `${new Date().toISOString().slice(11, 19)} ${text}\n`))

    const leave = Effect.fnUntraced(function*(exit: Exit.Exit<unknown, unknown>) {
      // What `run` started ended with it. This is for what it left, that would write in the folder while it moves
      yield* Effect.ignore(Effect.flatMap(processes.withMarker("MSTACK_TEST_WORLD", world.env["MSTACK_TEST_WORLD"]!), Effect.forEach((left) => processes.endGroup(left, 0))))
      yield* Effect.ignoreCause(note(Exit.isFailure(exit) ? `it did not get to its end:\n${Cause.pretty(exit.cause)}` : "it is not good"))
      const move = (wanted: string) => Effect.try({ try: () => moveTo(world.root, wanted), catch: String })
      const folder = yield* keep === undefined
        ? move(placeOf(seed))
        : Effect.catch(move(keep), (why) => Effect.andThen(print(`it could not be kept in ${keep}: ${why}`), move(placeOf(seed))))
      kept?.(folder)
    })
    let isGood = false
    yield* Effect.addFinalizer((exit) => isGood ? Effect.void : Effect.catch(leave(exit), (why) => print(`IT COULD NOT BE KEPT, and it is lost: ${why}`)))

    const result = yield* run(world, (text) => Effect.andThen(note(text), print(text)))
    yield* note(result.lines.join("\n"))
    isGood = result.isGood
    return result
  }).pipe(Effect.scoped)
