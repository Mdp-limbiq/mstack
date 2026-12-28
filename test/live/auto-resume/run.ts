import { Effect } from "effect"
import { isDeepStrictEqual } from "node:util"
import { layerSystem } from "../../../src/platform/layer.ts"
import type { ModelRequest } from "../../support/model-server/index.ts"
import { cut } from "./cuts.ts"
import type { Step } from "./inside.ts"
import type { Line } from "./lines.ts"
import { mount } from "./mounts.ts"
import { always, asks } from "./rows.ts"
import type { Needed, Rows } from "./rows.ts"
import { cutWhole } from "./whole.ts"

// Whether the auto-resume of dsh works with no web server, and what it does with the sessions of mstack that a crash cut.
// `node test/live/auto-resume/run.ts`, with nothing else: the model is a script, the homes are temporary, and it takes
// some minutes. GOOD: it goes as it was expected to.

let isGood = true
const say = (what: string, seen: unknown, expected: unknown) => {
  const isSo = isDeepStrictEqual(seen, expected)
  isGood &&= isSo
  console.log(`${isSo ? "as written" : "NOT AS WRITTEN"}: ${what}`)
  if (!isSo) console.log(JSON.stringify({ seen, expected }, null, 1))
}

/** What a session did, with no words of it. */
const inShort = (lines: ReadonlyArray<Line>) =>
  lines.flatMap((line) => {
    if (line.what === "agent") return [line.source]
    if (line.what === "turn") return [`turn ${line.turn}`]
    if (line.what === "end") return [`${line.reason}${line.says === null ? "" : ` ${line.says.split(":")[0]}`}`]
    return line.from === "runtime-context" || line.from === "skill-catalog" ? [] : [`message of ${line.from}`]
  })

const web = ["workspaceRegistry", "connection", "fileUploads", "sessionController"]
const base = ["typert", "typertGateway", "remoteAccess", "storageDomain", "sessionQuery"]

const mounting = Effect.gen(function*() {
  const nothing = { sockets: [], asked: [] }
  say("the profile of mstack has five of the services already, and listens on nothing", yield* mount(undefined), { services: base, ...nothing })
  say("with the five rows the package is there, with no web server, and nothing listens", yield* mount({}), { services: [...base, ...web, "sessionAutoResume"], ...nothing })
  const withServer = yield* mount({ withServer: true })
  say("with the web server too, the same look finds its port", [withServer.sockets.length, withServer.asked.includes(`listen [0,"127.0.0.1"]`)], [1, true])
  for (const without of ["workspace", "connection", "file-upload", "session-controller"] satisfies ReadonlyArray<Needed>) {
    say(`without the row ${without} the package is not there`, (yield* mount({ without })).services.includes("sessionAutoResume"), false)
  }
})

const continues = "session-auto-resume: The Harness was restarted while you were"
const noCredential = ["resume", "turn 2", "message of session-auto-resume", "error MISSING_CREDENTIAL"]
const owned = /is already owned by an active write handle$/

const alone = Effect.gen(function*() {
  const run = (where: Parameters<typeof cut>[0], step: Step, config: NonNullable<Rows["config"]>) =>
    Effect.map(cut(where, { rows: { config }, step }), ({ did, seen, ...rest }) => ({ ...rest, did: inShort(did), errors: did.flatMap((line) => line.what === "end" && line.says !== null ? [line.says] : []), seen: seen as Record<string, unknown> }))

  const isLost = ({ knows, resume }: Record<string, unknown>) => [knows, owned.test(String(resume))]
  for (const where of ["in the answer", "in a tool"] as const) {
    const { after, did, seen } = yield* run(where, "after", always)
    say(`cut ${where}: it starts a turn by itself, that has no account and asks no model`, [did, after.length], [noCredential, 0])
    say(`cut ${where}: mstack does not know that the session is there, and cannot resume it`, isLost(seen), [false, true])
  }
  const early = yield* run("before the step", "after", always)
  say(
    "cut before the step: the turn has what mstack had given, and is of the model that dsh brings",
    [early.did, early.after.length, early.errors.map((says) => says.includes(`"deepseek-official"`))],
    [["resume", "turn 2", "message of mstack", "error NO_ADAPTER"], 0, [true]]
  )
  say("cut before the step: mstack does not know that the session is there, and cannot resume it", isLost(early.seen), [false, true])

  const brought = yield* run("in the answer", "waits", {})
  say("with what it brings, after a dsh that lasted less than a minute it waits for a person", brought.seen, { previousRun: "unsettled", items: ["awaiting-decision"], isThere: false })

  const withAccount = yield* run("in a tool", "withAccount", asks)
  const tools = ({ tools }: ModelRequest) => tools.filter((name) => ["bash", "submit", "send", "brief", "check"].includes(name)).sort()
  const isReplaced = (request: ModelRequest) => request.conversation.some(({ text }) => text.includes("From this point onward"))
  const wasGiven = withAccount.before.map((one) => [tools(one), isReplaced(one)])
  const isGiven = withAccount.after.map((one) => [tools(one), isReplaced(one)])
  say("given its account, the role has none of its tools, and another prompt", [wasGiven, isGiven], [[[["bash", "brief", "check", "send", "submit"], false]], [[["bash"], true]]])
  say("it has the same policy for its files and commands, and mstack does not know the session", [withAccount.seen["policy"], withAccount.seen["knows"]], ["workspace-write", false])

  const withPrompt = yield* run("in a tool", "withPrompt", asks)
  say("given its prompt too, it keeps it and has no more tools, and mstack does not know the session", [withPrompt.after.map((one) => [tools(one), isReplaced(one)]), withPrompt.seen["knows"]], [[[["bash"], false]], false])
  say("dsh told it that the tool was cut", withPrompt.after[0]?.conversation.some(({ kind, text }) => kind === "result" && text.startsWith("The tool call was interrupted")), true)

  const first = yield* run("in the answer", "mstackGoesFirst", asks)
  say("when it asks and mstack resumes, it takes the session off its list and says nothing", [first.seen, first.after.length], [{
    before: ["awaiting-decision"],
    after: [],
    heard: ["mstack: THE WORK", "mstack: THE WORK, AGAIN"]
  }, 1])
  const both = yield* run("in the answer", "both", asks)
  say("when mstack resumes and the package goes on, there are two turns for one cut", [both.seen["heard"], both.after.length], [["mstack: THE WORK", continues, "mstack: THE WORK, AGAIN"], 2])
  const three = yield* run("before the step", "both", asks)
  say("and three when the message was not read yet", [three.seen["heard"], three.after.length], [["mstack: THE WORK", continues, "mstack: THE WORK, AGAIN"], 3])
})

const beside = Effect.gen(function*() {
  type Now = Pick<Effect.Success<ReturnType<typeof cutWhole>>, "asked" | "sessions">
  const now = ({ asked, sessions }: Now) => ({
    asked,
    sessions: sessions.map(({ end_reason, isTheOne, state }) => [isTheOne ? "the same" : "another", state, end_reason !== null && owned.test(end_reason) ? "owned" : end_reason])
  })
  const run = (config: NonNullable<Rows["config"]>, when: Parameters<typeof cutWhole>[1]) =>
    Effect.map(cutWhole({ config }, when), (seen) => ({
      // In how many messages mstack says it in one turn is its own affair
      did: inShort(seen.did).filter((one, at, all) => one !== all[at - 1]),
      listed: seen.listed,
      held: seen.held,
      ...now(seen),
      ..."lifted" in seen ? { lifted: now(seen.lifted) } : {}
    }))
  say("the whole mstack with the package that asks: the writer goes on in its conversation, and the package takes it off its list", yield* run(asks, "it goes on"), {
    did: ["resume", "turn 2", "message of mstack"],
    listed: ["awaiting-decision", "not in its list"],
    held: undefined,
    asked: 1,
    sessions: [["the same", "busy", null]]
  })
  const lost = { asked: 1, sessions: [["the same", "ended", "owned"], ["another", "busy", null]] }
  const { listed: _, ...resumed } = yield* run(always, "it goes on")
  say("with the package that resumes: the conversation is lost, and mstack opens another session", resumed, { did: noCredential, held: undefined, ...lost })
  for (const [when, held] of [["the project is paused", "it is paused"], ["the account is spent", "the duty waits for the account"]] as const) {
    const { listed: _, ...seen } = yield* run(always, when)
    say(`${when}: mstack gives nothing, and the package starts a turn. When that ends the conversation is lost too`, seen, {
      did: noCredential,
      held,
      asked: 0,
      sessions: [["the same", "idle", "cut"]],
      lifted: lost
    })
  }
  const { listed: __, ...fell } = yield* run(always, "it fell twice")
  say("the session that must not come back comes back", fell, {
    did: noCredential,
    held: "it passed its duty to general-cto",
    asked: 0,
    sessions: [["the same", "ended", "dsh ended twice in less than a minute after this session came back, so it does not come back again"]]
  })
})

// Nothing of the computer enters: not its settings of git, nor the session of who runs this
process.env["GIT_CONFIG_GLOBAL"] = "/dev/null"
process.env["GIT_CONFIG_NOSYSTEM"] = "1"
delete process.env["MSTACK_SESSION"]

// What it started ends with it, also when somebody stops it
const stopped = new AbortController()
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => stopped.abort())

const work = Effect.andThen(mounting, Effect.andThen(alone, beside)).pipe(Effect.provide(layerSystem))
Effect.runPromise(work, { signal: stopped.signal }).then(() => {
  console.log(isGood ? "GOOD" : "NOT GOOD")
  process.exit(isGood ? 0 : 1)
}, (error: unknown) => {
  console.error(error)
  process.exit(3)
})
