import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

// The `mstack` of the server of a test. It writes down each call that arrives, does once what has the same id, and
// answers what `answers.json` says for its program: { code, out, err, echoes, dies, hangs }. The ones that hang write down their
// pid, for the test to end them.

const folder = process.env.SERVER_FOLDER
const args = process.argv.slice(2)
const its = JSON.parse(readFileSync(join(folder, "answers.json"), "utf8"))
if (args[0] === "--version") {
  process.stdout.write(`mstack ${its.version}\n`)
} else {
  const id = args[args.indexOf("--request-id") + 1]
  const program = args[0]
  const input = readFileSync(0).toString("base64")
  const { MSTACK_CALLER: caller, TZ: zone } = process.env
  appendFileSync(join(folder, "arrived"), `${JSON.stringify({ program, args: args.slice(1), id, input, caller, zone, folder: process.cwd() })}\n`)
  const kept = join(folder, `done-${id}`)
  const answer = its[args.slice(0, 2).join(" ")] ?? its[args.find((one) => its[one] !== undefined)] ?? its[program] ?? {}
  if (!existsSync(kept) && (answer.code ?? 0) === 0 && answer.dies === undefined) {
    writeFileSync(kept, "")
    appendFileSync(join(folder, "done"), `${id} ${program}\n`)
  }
  if (answer.err !== undefined) process.stderr.write(answer.err)
  if (answer.dies !== undefined) {
    process.kill(answer.dies === "shell" ? process.ppid : process.pid, "SIGKILL")
  } else if (answer.hangs === true) {
    appendFileSync(join(folder, "hanging"), `${process.pid}\n`)
    process.stdout.write(answer.out ?? "")
    setInterval(() => {}, 1000)
  } else {
    if (answer.out !== undefined) process.stdout.write(answer.echoes === true ? Buffer.from(input, "base64") : answer.out)
    process.exitCode = answer.code ?? 0
  }
}
