import { spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { isTool, trialAt } from "./folder.ts"
import { changesOf, install, uninstall } from "./install.ts"
import type { Where } from "./install.ts"
import { log, make, post, rewake, say } from "./steps.ts"

// The trials of the waking in the real applications.

const usage = `node src/notifier/trial/trial.ts <folder> <what>
  make                               Makes the folder: a home, two controllers and the \`mstack\` of the trial
  hooks <claude|codex> [--in-folder] Shows the files with the hooks. With --yes, writes them
  unhook <claude|codex> [--in-folder] Brings back what was there
  notifier                           Runs the notifier until ctrl-c
  say <claude|codex> [--quiet]       Something arrives. With --quiet, something that wakes nobody
  log                                What happened, with the time between one thing and the next
  rewake <seconds>                   Puts in the Claude folder a hook that wakes by itself after that time
  post                               Writes in the socket that \`mstack socket\` saved`

const main = async ([folder, what, ...rest]: ReadonlyArray<string>): Promise<string> => {
  if (folder === undefined || what === undefined) return usage
  const trial = trialAt(resolve(folder))
  if (what === "make") return make(trial)
  if (!existsSync(trial.mstack)) throw new Error(`${trial.root} is not the folder of a trial. \`make\` makes it`)

  const [tool] = rest
  const where: Where = rest.includes("--in-folder") ? "folder" : "home"
  const homes = { claude: process.env["CLAUDE_CONFIG_DIR"] ?? join(homedir(), ".claude"), codex: process.env["CODEX_HOME"] ?? join(homedir(), ".codex") }
  if (what === "hooks" && isTool(tool)) {
    if (!rest.includes("--yes")) {
      return `${changesOf(trial, homes, tool, where).map(({ content, path }) => `${path}\n${content}`).join("\n")}\nNothing was written. With --yes it is`
    }
    install(trial, homes, tool, where)
    return "Written"
  }
  if (what === "unhook" && isTool(tool)) {
    uninstall(trial, tool, where)
    return "As it was"
  }
  if (what === "say" && isTool(tool)) return say(trial, tool, rest.includes("--quiet"))
  if (what === "log") return log(trial)
  if (what === "rewake") return rewake(trial, Number(tool))
  if (what === "post") return post(trial)
  if (what === "notifier") {
    // ctrl-c is for the notifier, that ends by itself
    process.on("SIGINT", () => {})
    const { status } = spawnSync(trial.mstack, ["notifier"], { cwd: trial.root, stdio: "inherit" })
    return `The notifier ended with ${status}`
  }
  return usage
}

try {
  process.stdout.write(`${await main(process.argv.slice(2))}\n`)
} catch (error) {
  process.stderr.write(`${(error as Error).message}\n`)
  process.exitCode = 1
}
