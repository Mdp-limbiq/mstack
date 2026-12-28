import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { npmrcOfRoles, userConfig, withoutTokens } from "../../core/infrastructure/npmrc.ts"

// The same copy that the checks get, for a shell of a role: dsh asks for its environment without waiting.

/** One that this process cannot read has nothing for npm either. */
const textOf = (path: string): string | undefined => {
  try {
    return readFileSync(path, "utf8")
  } catch {
    return undefined
  }
}

/** What a shell gets, so that npm reads the copy and not the closed one. It is made again when the one of the user changed. */
export const npmForRoles = (env: Readonly<Record<string, string | undefined>> = process.env): Readonly<Record<string, string>> => {
  const home = env["HOME"] ?? homedir()
  const folder = join(home, ".mstack")
  const copy = join(folder, npmrcOfRoles)
  const own = withoutTokens(textOf(join(home, ".npmrc")) ?? "")
  if (textOf(copy) !== own) {
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    // Two shells may start at once, and npm of a third may be reading it
    const made = `${copy}.${process.pid}`
    writeFileSync(made, own, { mode: 0o644 })
    renameSync(made, copy)
  }
  return { [userConfig]: copy }
}
