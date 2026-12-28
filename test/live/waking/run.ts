import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { createInterface } from "node:readline/promises"
import { parseArgs } from "node:util"
import { homesOf, runLive, undo, writesOf } from "./live.ts"
import type { LiveTrial, Person } from "./live.ts"

/**
 * A trial from a terminal of the owner. Without `--yes` it only shows what it would write. 0: GOOD. 1: NOT GOOD. 2: nothing
 * was done. `choices`: what else can be said, each one with its values, and the first of them when it is not said.
 */
export const runTrial = async <const C extends Readonly<Record<string, ReadonlyArray<string>>>>(
  choices: C,
  its: (given: { readonly [K in keyof C]: C[K][number] }) => LiveTrial
) => {
  const usage = `Usage: node <this file> [--yes] [--undo] [--folder <a folder that does not exist>]${Object.entries(choices).map(([name, all]) => ` [--${name} ${all.join("|")}]`).join("")}`
  const stop = (says: string): never => {
    console.error(says)
    process.exit(2)
  }
  const strings = Object.fromEntries(Object.keys(choices).map((name) => [name, { type: "string" as const }]))
  const read = () => {
    try {
      return parseArgs({ options: { yes: { type: "boolean" }, undo: { type: "boolean" }, folder: { type: "string" }, ...strings } }).values as Record<string, string | boolean | undefined>
    } catch (error) {
      return stop(`${(error as Error).message}\n${usage}`)
    }
  }
  const values = read()
  const chosen = Object.fromEntries(Object.entries(choices).map(([name, all]) => {
    const value = (values[name] ?? all[0]) as string
    return all.includes(value) ? [name, value] : stop(usage)
  })) as { readonly [K in keyof C]: C[K][number] }
  const root = typeof values["folder"] === "string" ? resolve(values["folder"]) : join(homedir(), "mstack-trial")
  const [trial, homes] = [its(chosen), homesOf()]

  if (values["undo"] === true) {
    undo(root)
    console.log(`Todo quedó como estaba. ${root} ${existsSync(root) ? "no es de una prueba, y sigue ahí" : "ya no está"}`)
    return
  }
  if (existsSync(root)) stop(`${root} ya existe. Si es de otra prueba que se cortó, corre esto con --undo`)
  const writes = writesOf(trial, { homes, root })
  console.log(
    [
      `Esta prueba hace la carpeta ${root}, y la borra al terminar. El chat que abras gasta unos turnos cortos de tu cuenta.`,
      ...(writes.length === 0 ? ["No escribe nada más."] : ["También escribe estos archivos, y al terminar los deja como estaban:", ...writes.map(({ content, path }) => `\n${path}\n${content}`)])
    ].join("\n")
  )
  if (values["yes"] !== true) stop("\nNo se hizo nada. Con --yes empieza.")

  // Another ctrl-c while it is undone changes nothing
  const stopped = new Promise<never>((_, fail) => {
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => fail(new Error("La prueba se detuvo antes de terminar")))
  })
  stopped.catch(() => {})
  const input = createInterface({ input: process.stdin })
  const person: Person = { told: (what) => console.log(`\n${what}\n`), did: async () => void (await Promise.race([input.question(""), stopped])) }
  try {
    const { isGood, lines } = await runLive(trial, { homes, home: homedir(), root, person, stopped })
    console.log(["", ...lines, "", isGood ? "GOOD" : "NOT GOOD"].join("\n"))
    process.exitCode = isGood ? 0 : 1
  } catch (error) {
    console.error(`${(error as Error).message}\nNOT GOOD`)
    process.exitCode = 1
  }
  input.close()
  console.log(existsSync(root) ? `Quedó la carpeta ${root}. Corre esto con --undo` : "Archiva el chat de la prueba. Lo demás quedó como estaba.")
  // What the trial left waiting for the person
  process.exit()
}
