import { Cause } from "effect"
import { readFileSync } from "node:fs"
import { SourceMap } from "node:module"
import type { SourceMapPayload } from "node:module"
import { dirname, join, relative, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { failureClassOf, fingerprintOf, Frame, mostFrames } from "../schema/telemetry.ts"
import type { KeptFailure } from "../services/call-log.ts"
import { assetPath } from "./assets.ts"
import { version } from "./version.ts"

// What broke, so that two that broke in the same way are one. It has the name of a class and places in mstack's own files,
// and never the message, an argument or a path of anybody else.

/** `files.json` of `dist`, that `build.mjs` writes: every file of the package with code. From the sources there is none. */
const packageFiles = (from?: string): { readonly folder: string; readonly files: ReadonlyArray<string> } | undefined => {
  try {
    const list = assetPath("files.json", from)
    return { folder: dirname(list), files: JSON.parse(readFileSync(list, "utf8")) as ReadonlyArray<string> }
  } catch {
    return undefined
  }
}

/**
 * Whether a place is of mstack's sources. The files of the package also have Effect inside, and its frames change with how
 * the work got to a place, so one failure would have several fingerprints.
 */
const ownPlaces = (folder: string) => {
  const maps = new Map<string, SourceMap | undefined>()
  const mapOf = (file: string) => {
    if (!maps.has(file)) {
      try {
        maps.set(file, new SourceMap(JSON.parse(readFileSync(join(folder, `${file}.map`), "utf8")) as SourceMapPayload))
      } catch {
        maps.set(file, undefined)
      }
    }
    return maps.get(file)
  }
  return (file: string, row: number, column: number): boolean => {
    const its = mapOf(file)?.findEntry(row - 1, column - 1)
    return its !== undefined && "originalSource" in its && !its.originalSource.split("/").includes("node_modules")
  }
}

const place = /^at (?:.*\()?((?:file:\/\/)?\/.*):(\d+):(\d+)\)?$/

/** `from`: the folder where the list is looked for, and the ones above it. */
export const framesOf = (stack: string, from?: string): ReadonlyArray<Frame> => {
  const its = packageFiles(from)
  if (its === undefined) return []
  const isOwn = ownPlaces(its.folder)
  return stack.split("\n").flatMap((line) => {
    const [, where, row, column] = place.exec(line.trim()) ?? []
    if (where === undefined) return []
    const path = relative(its.folder, where.startsWith("file:") ? fileURLToPath(where) : where).split(sep).join("/")
    return its.files.includes(path) && isOwn(path, Number(row), Number(column)) ? [Frame.make(`dist/${path}:${row}:${column}`)] : []
  }).slice(0, mostFrames)
}

/** What broke may be anything, and even a field of it may break when it is read. */
const read = <A>(from: () => A): A | undefined => {
  try {
    return from()
  } catch {
    return undefined
  }
}

/** What is after the message, that is at the start of the stack: a line of it can look like a frame. */
const withoutMessage = (error: Error): string => {
  const stack: unknown = read(() => error.stack)
  if (typeof stack !== "string") return ""
  const message: unknown = read(() => error.message)
  const rest = typeof message === "string" && stack.includes(message) ? stack.slice(stack.indexOf(message) + message.length) : stack
  // Of a message that changed after the stack was made, the old one is still there: only the last lines, all frames, are taken
  const lines = rest.trimEnd().split("\n")
  return lines.slice(lines.findLastIndex((line) => !/^\s*at /.test(line)) + 1).join("\n")
}

/** Effect makes some errors itself, in no place of mstack, and the one that was thrown is the cause of its own. */
const withCauses = (error: unknown): ReadonlyArray<Error> => {
  const all = new Set<Error>()
  const add = (one: unknown): void => {
    if (!(one instanceof Error) || all.has(one)) return
    all.add(one)
    add(read(() => one.cause))
  }
  add(error)
  return [...all]
}

export const failureOf = (program: string, cause: Cause.Cause<unknown>, from?: string): KeptFailure => {
  const error = Cause.squash(cause)
  const frames = withCauses(error).map((one) => framesOf(withoutMessage(one), from)).find((some) => some.length > 0) ?? []
  const its = { program, version, class: read(() => failureClassOf(error)) ?? "Unknown", frames }
  return { fingerprint: fingerprintOf(its), ...its }
}
