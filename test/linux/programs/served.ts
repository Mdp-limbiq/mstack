import { spawn } from "node:child_process"
import { appendFileSync, existsSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"

// What systemd runs in the trial: it writes down each thing that happens to it, and ends as a file says.

const [folder = "", role = "", ...rest] = process.argv.slice(2)
const say = (what: string, more: object = {}) => appendFileSync(join(folder, "said"), `${JSON.stringify({ what, pid: process.pid, ...more })}\n`)

if (role === "child") {
  process.on("SIGTERM", () => say("the child was told"))
  setInterval(() => {}, 1e9)
} else {
  const child = spawn(process.execPath, [import.meta.filename, folder, "child"], { stdio: "ignore", detached: true })
  process.on("SIGTERM", () => {
    say("asked to end")
    process.exit(0)
  })
  say("started", { child: child.pid, args: [role, ...rest], env: process.env["ODD"], cwd: process.cwd() })
  console.log("this goes to the log")
  const how = join(folder, "end-with")
  setInterval(() => {
    if (!existsSync(how)) return
    const code = Number(readFileSync(how, "utf8"))
    rmSync(how)
    process.exit(code)
  }, 50)
}
