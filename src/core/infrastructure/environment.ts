import { Effect } from "effect"
import { basename } from "node:path"
import { sessionVariable } from "../program/caller.ts"
import { Place } from "../program/place.ts"
import type { Project } from "../program/place.ts"
import { Processes } from "../services/platform.ts"
import { inventoryOf, productionNames } from "./credentials.ts"

// A Mac lets a program of a user read the environment of his other programs, and no sandbox closes that. So a credential of
// production in one of them is a leak, and whoever is outside of the sandbox looks for it.

export interface StartedWith {
  /** The name of the credential. Its value is read by nobody. */
  readonly variable: string
  readonly program: string
  readonly pid: number
}

/** The names of the credentials of production of a project that a program of this user was started with, and which one. */
export const startedWithProduction = Effect.fnUntraced(function*(project: Pick<Project, "path">) {
  const inventory = yield* inventoryOf(project)
  const names = inventory === undefined ? [] : productionNames(inventory)
  if (names.length === 0) return []
  const processes = yield* Processes
  const { env } = yield* Place
  // The product that a role starts reads its test keys by the same names
  const ofRoles = new Set((yield* processes.withMarker(sessionVariable)).map(({ pid }) => pid))
  const found = yield* Effect.forEach(names, (variable) =>
    Effect.map(processes.withMarker(variable), (all) => [
      ...((env[variable] ?? "") === "" ? [] : [{ variable, program: "mstack", pid: process.pid }]),
      ...all.filter(({ pid, value }) => value !== "" && !ofRoles.has(pid)).map(({ command, pid }): StartedWith => ({
        variable,
        // Only its name: its arguments may have the value
        program: basename(command.trim().split(/\s+/)[0] ?? "").replace(/^-/, ""),
        pid
      }))
    ]))
  return found.flat()
})
