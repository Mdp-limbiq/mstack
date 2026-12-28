import { Cause, Effect, Scope } from "effect"
import { execFileSync } from "node:child_process"
import { appendFileSync, existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { callerVariable } from "../../src/core/program/caller.ts"
import { askFile, sheetFile } from "../../src/core/product/fixtures/files.ts"
import { AccountId } from "../../src/core/schema/ids.ts"
import { recordsRef } from "../../src/core/records/places.ts"
import { Git, Processes } from "../../src/core/services/platform.ts"
import { MachineStore } from "../../src/core/services/store.ts"
import { makeComputer } from "../live/first-change/computer.ts"
import type { Result } from "../live/trials.ts"
import { buildWith } from "../path/built.ts"
import { layerStoresOf } from "../path/layer.ts"
import { account, alreadySignedInto, redirect } from "../path/signed-in.ts"
import { gate, makeModelServer } from "../support/model-server/index.ts"
import type { ScriptedSession } from "../support/model-server/index.ts"
import type { World } from "../support/world.ts"
import { makeChance } from "./chance.ts"
import { inKeptWorld } from "./kept.ts"
import type { KeepOptions } from "./kept.ts"
import { makeKills } from "./kills.ts"
import type { Kills } from "./kills.ts"
import { query, readRecords } from "./now.ts"
import type { RecordsNow } from "./now.ts"
import { anIdea, makeOwner } from "./owner.ts"
import { habitsOf, mostDirections, teamOf, wantedOf } from "./team.ts"
import type { Wanted } from "./team.ts"

// Many changes, from what the owner asks to what they accept, while something is killed every few seconds: programs of
// mstack, dsh, the server of the bus and the supervisor. The real ones, as they were built; only the model is a script.

export interface ChaosOptions extends KeepOptions {
  readonly changes: number
  /** The short one: only dsh and the supervisor die, also while they start. No session takes dsh down and the bus is not damaged. */
  readonly onlyDsh?: boolean
  /** What may pass with nothing done before it is given up. */
  readonly minutesOfNothing: number
}

/** The project is new, and nothing opens in it before its owner closes the sheet. That talk is tried in test/path. */
const closeSheet = Effect.fnUntraced(function*(project: string) {
  const git = yield* Git
  const before = (yield* git.resolve(project, recordsRef))!
  const ask = askFile("2026-12-20-cenas", "La ficha", { for: "sheet", state: "closed", closed: { at: "2026-12-20T15:00:00.000Z", words: "Sí, así" } })
  const files = Object.entries({ ...sheetFile(), ...ask }).map(([path, content]) => ({ path, content }))
  const commit = yield* git.commitTree(project, {
    tree: yield* git.editTree(project, before, files), parents: [before], message: "Close the sheet", author: { name: "the trial", email: "trial@localhost" }
  })
  yield* git.updateRef(project, recordsRef, commit, before)
})

const inGroups = (all: ReadonlyArray<Wanted>, size: number) =>
  Array.from({ length: Math.ceil(all.length / size) }, (_, at) => all.slice(at * size, (at + 1) * size))
/** How many requests are in hand at once. */
const atOnce = 3
const lastLines = (file: string, count: number) => existsSync(file) ? readFileSync(file, "utf8").trimEnd().split("\n").slice(-count).join("\n") : "nothing"

const ofTeam = "address <> 'controller' and address <> 'owner'"

const statesOf = ({ items, milestones, requests }: RecordsNow) => [
  ...[...items, ...requests].filter(([, { text }]) => !text.includes(anIdea)).map(([id, { state }]) => `${id} ${state}`),
  ...milestones.milestones.map(({ state }) => state)
]

export const tryChaos = (options: ChaosOptions) => inKeptWorld(options, (world, print) => tryIn(world, { ...options, print }))

const tryIn = Effect.fnUntraced(function*(world: World, { changes, minutesOfNothing, onlyDsh = false, print, seed }: ChaosOptions) {
  const processes = yield* Processes
  yield* alreadySignedInto(world.mstackHome)
  const wanted = wantedOf(changes)
  const groups = inGroups(wanted, changes < 8 ? 2 : 4)

  // The session of one change takes dsh down each time that it has a turn, until mstack takes it out of its way
  const fatal = wanted[Math.floor(wanted.length / 2)]!.change
  let deaths = 0
  let isFatal = !onlyDsh
  let project = ""
  let kills: Kills
  /** Only what a killed program left half made is not over, so the owner has no more ideas. */
  let isEnding = false
  const again: Array<string> = []
  const habits = habitsOf(wanted, makeChance(seed + 1))
  const team = teamOf(() => project, wanted, habits, {
    repeated: (who, id) => void again.push(`${who}: ${id}`),
    refused: (who, text) => Effect.runSync(print(`${who} was refused: ${text.slice(0, 500)}`)),
    answered: (who, text) => appendFileSync(join(world.root, "model.log"), `${new Date().toISOString().slice(11, 23)} ${who}: ${text}\n`)
  }).map((one): ScriptedSession => one.name !== "writer" ? one : {
    ...one,
    turns: (request) => {
      const step = typeof one.turns === "function" ? one.turns(request) : undefined
      if (!isFatal || !request.system.includes(`- Name: \`${fatal}\``)) return step!
      if (query(project, "select message from outbox where kind = 'duty.escalated' and subject = ?", fatal).length > 0) {
        isFatal = false
        return step!
      }
      // A new supervisor counts from nothing, so the times that it fell before are not of this session
      const name = deaths++ === 0 ? "supervisor" : kills.hostToEnd()
      const pid = name === "dsh"
        ? query(project, "select pid from service where name = 'dsh'")[0]?.["pid"]
        : Number(query(project, "select holder from lease where name = 'supervisor'")[0]?.["holder"].split("/")[0])
      Effect.runSync(print(`the session of ${fatal} took ${name} ${pid} down`))
      try {
        process.kill(pid, "SIGKILL")
        kills.ended(name)
      } catch {}
      return { _tag: "Answer", hold: gate() }
    }
  })
  const model = yield* makeModelServer({ sessions: team })
  const { HOME: _, ...ofWorld } = world.env
  const servers = { NODE_OPTIONS: `--import=${redirect}`, MSTACK_TEST_MODELS: model.url, MSTACK_TEST_WORLD: ofWorld["MSTACK_TEST_WORLD"]! }
  const mstack = yield* buildWith(join(world.root, "mstack"), servers)
  const env = { ...ofWorld, ...servers }
  const its = yield* makeComputer({ folder: join(world.root, "work"), home: world.home, mstack, env, print })
  project = its.project
  const row = (which: string) => ({ model: which, effort: "medium" as const, pool: "main" })
  yield* its.begin({
    name: "Facturas",
    goal: "Que un estudio contable tenga sus pedidos.",
    reality_test: "Cada archivo que se pidió está en el producto.",
    level: "pilot",
    owner_language: "es",
    roles: { "general-cto": row("gpt-5.6-sol"), "line-cto": row("gpt-5.6-sol"), "infrastructure-cto": row("gpt-5.6-sol"), writer: row("gpt-5.6-sol"), reviewer: row("gpt-5.6-terra"), product: row("gpt-5.6-sol") }
  })
  yield* closeSheet(project)
  const log = join(world.root, "supervise.log")
  yield* print(`seed ${seed}, ${changes} changes in ${groups.length} requests, in ${project}`)

  const problems: Array<string> = []
  const owner = makeOwner(its, (text) => problems.push(text))
  const work = () => Number(query(project, "select count(*) as n from event where kind = 'session.turn-started' or kind like 'change.%'")[0]?.["n"] ?? 0)
  /** What a death does not take back, for the short one. Each life of dsh begins turns, and that is nothing done. */
  const lasting = () =>
    Number(query(project, "select count(*) as n from event where kind like 'change.%' or kind in ('check.ended', 'batch.published', 'request.accepted')")[0]?.["n"] ?? 0) +
    Number(execFileSync("git", ["-C", project, "rev-list", "--count", "mstack/records"], { encoding: "utf8" }))
  kills = yield* makeKills({ world: servers.MSTACK_TEST_WORLD, project, chance: makeChance(seed), print, spares: () => isFatal && deaths > 0, onlyDsh, work: onlyDsh ? lasting : work, another: Effect.suspend(() => isEnding ? Effect.void : Effect.ignore(owner.think)) })
  yield* Effect.addFinalizer(() => Effect.ignore(Effect.flatMap(kills.running, Effect.forEach((one) => processes.endGroup(one, 0)))))

  let isStopping = false
  const scope = yield* Effect.scope
  /** The service of the computer: it starts again what ends. */
  const service = Effect.gen(function*() {
    while (!isStopping) {
      const one = yield* processes.start(process.execPath, [mstack, "supervise"], {
        cwd: project,
        cleanEnv: true,
        env: { ...env, HOME: world.home, [callerVariable]: "service" },
        logTo: log,
        endAfter: "30 seconds"
      }).pipe(Effect.provideService(Scope.Scope, scope))
      const code = yield* one.exitCode
      if (!isStopping && code !== 137) problems.push(`the supervisor ended by itself with ${code}`)
      yield* Effect.sleep("1 second")
    }
  })

  const asked = new Set<number>()
  const accepted = new Set<number>()
  const attend = Effect.gen(function*() {
    while (accepted.size < groups.length) {
      const next = groups.findIndex((_, at) => !asked.has(at))
      if (next !== -1 && asked.size - accepted.size < atOnce) {
        yield* owner.ask(groups[next]!)
        asked.add(next)
        yield* print(`the owner asked for ${groups[next]!.map(({ change }) => change).join(", ")}`)
      }
      for (const at of asked) if (!accepted.has(at) && (yield* owner.accept(groups[at]!))) accepted.add(at)
      yield* owner.help
      yield* Effect.sleep("1 second")
    }
  })

  const count = (sql: string) => Number(query(project, sql)[0]!["n"])
  const merged = () => count("select count(*) as n from change where state = 'merged'")
  /** What is still to be done when everything that was asked for is there. */
  const left = () => [
    ...accepted.size === groups.length ? [] : [`${groups.length - accepted.size} requests that the owner did not accept`],
    ...readRecords(project).milestones.milestones[0]?.state === "done" ? [] : ["the milestone"],
    ...query(project, `select address, kind, subject, state from inbox where (state = 'given' or (state = 'waiting' and wakes = 'yes')) and ${ofTeam}`).map((one) => `a message: ${JSON.stringify(one)}`),
    ...query(project, "select message, kind from outbox where bus_id is null").map((one) => `not in the bus: ${JSON.stringify(one)}`),
    ...query(project, "select address, state from session where state in ('starting', 'busy', 'waiting')").map((one) => `at work: ${JSON.stringify(one)}`),
    ...query(project, "select id, kind, subject from intent where done_at is null").map((one) => `half made: ${JSON.stringify(one)}`)
  ]

  const isHalfMade = (one: string) => one.startsWith("half made")

  /** Ends when all is done, or when nothing of it goes on for a long time. */
  const watch = Effect.gen(function*() {
    let known = ""
    let since = Date.now()
    let most = 0
    let damaged = onlyDsh
    let started = 0
    while (left().length > 0) {
      yield* Effect.sleep("1 second")
      if (asked.size === groups.length && left().every(isHalfMade)) {
        isEnding = true
        // Again after a while, for a program that was on its way and was killed after the start
        if (left().length > 0 && Date.now() - started > 60_000) {
          started = Date.now()
          yield* print(`only this is left, and a start finishes it: ${left().join(", ")}`)
          yield* kills.oneMoreStart
        }
      }
      const now = [
        merged(), accepted.size, asked.size, ...["submission", "review", "approval", "change"].map((table) => count(`select count(*) as n from "${table}"`)),
        // What the owner thinks and takes back is not something that goes on
        ...statesOf(readRecords(project))
      ].join(" ")
      if (now !== known) {
        known = now
        since = Date.now()
      }
      if (merged() > most) {
        most = merged()
        yield* print(`${most} of ${changes} are in the base`)
      }
      if (!damaged && most >= Math.max(1, Math.floor(changes / 3))) {
        damaged = true
        yield* kills.damageBus
      }
      if (Date.now() - since > minutesOfNothing * 60_000) return false
    }
    return true
  })

  yield* Effect.provide(
    Effect.flatMap(MachineStore, (machine) => machine.transaction((tx) =>
      tx.put("account_state", { account: AccountId.make(account.id), state: "open", places: 9, resets_at: null, next_try_at: null, seen_at: null, ask_at: null }))),
    layerStoresOf({ mstackHome: world.mstackHome, project })
  )
  const begun = Date.now()
  const isOver = yield* Effect.gen(function*() {
    yield* Effect.forkScoped(service)
    // The owner may ask before anybody is there
    const works = Effect.catchCause(Effect.andThen(attend, Effect.forever(Effect.andThen(owner.help, Effect.sleep("1 second")))), (cause) => Effect.die(new Error(`the owner could not go on: ${Cause.pretty(cause)}`)))
    const over = yield* Effect.raceFirst(watch, Effect.raceFirst(works, Effect.andThen(Effect.sleep("5 seconds"), kills.atRandom)))
    isStopping = true
    return over
  }).pipe(Effect.scoped)
  const minutes = Math.round((Date.now() - begun) / 60_000)

  const says: Array<readonly [boolean, string]> = []
  const found = (holds: boolean, what: string, ...seen: ReadonlyArray<string>) => void says.push([holds, holds || seen.length === 0 ? what : `${what}:\n${seen.slice(0, 20).join("\n")}`])
  const total = Object.values(kills.counts).reduce((all, one) => all + one, 0)
  found(isOver, `all of it ended, in ${minutes} minutes`, `nothing went on for ${minutesOfNothing} minutes`, ...left())
  if (!isOver) {
    yield* print(`status:\n${(yield* its.say(["status"])).out}`)
    yield* print(`supervise.log:\n${lastLines(log, 40)}`)
    yield* print(`the model:\n${lastLines(join(world.root, "model.log"), 40)}`)
    yield* print(`dsh.log:\n${lastLines(join(project, ".mstack", "logs", "dsh.log"), 60)}`)
  }
  // Nothing is killed from here
  yield* owner.forget
  const stop = yield* its.say(["supervise", "--stop"])
  const running = yield* kills.running
  found(stop.code === 0 && running.length === 0, "nothing of the project is running after `supervise --stop`", stop.err, ...running.map(({ command }) => command))
  // What passed up as all ended: the owner looks once more, and nothing else can come
  yield* owner.help

  const git = (...args: ReadonlyArray<string>) => execFileSync("git", ["-C", project, ...args], { encoding: "utf8" })
  const entered = [...git("log", "--first-parent", "--format=%B", "main").matchAll(/^Mstack-Change: (.+)$/gm)].map(([, name]) => name!)
  const records = readRecords(project)
  const drafts = [...records.requests.values()].filter(({ state }) => state === "draft")
  const wrongs = wanted.flatMap(({ change, file, item }) => {
    const times = entered.filter((one) => one === change).length
    const rows = query(project, "select state from change where item = ?", item).map((one) => one["state"])
    return [
      ...times === 1 ? [] : [`${change} entered the base ${times} times`],
      ...rows.length === 1 && rows[0] === "merged" ? [] : [`${item} has the changes ${rows.join(", ") || "none"}`],
      ...records.items.get(item)?.state === "done" ? [] : [`${item} is ${records.items.get(item)?.state ?? "not there"}`],
      ...records.changes.get(change)?.["outcome"] === "merged" ? [] : [`the record of ${change} is ${records.changes.get(change)?.["outcome"] ?? "not there"}`],
      ...existsSync(join(project, file)) && readFileSync(join(project, file), "utf8") === "ok\n" ? [] : [`${file} is not in the folder of the project`]
    ]
  })
  found(wrongs.length === 0 && entered.length === changes, `the ${changes} changes are in the base, once each, and none is lost`, ...wrongs)
  const requests = [...records.requests.values()].filter(({ text }) => wanted.some(({ file }) => text.includes(file)))
  found(requests.length === groups.length && requests.every(({ state }) => state === "accepted"), `the ${groups.length} requests were asked for once, and the owner accepted them`, ...requests.map(({ state, text }) => `${state}: ${text.slice(-200)}`))
  found(drafts.length === 0, "what the owner took back is taken back", ...drafts.map(({ text }) => text.slice(0, 300)))
  const twice = query(project, "select kind, subject, count(*) as n from outbox where kind in ('request.done', 'request.confirmed', 'change.merged') group by kind, subject, address having n > 1")
  found(twice.length === 0, "nobody was told twice that something is done", ...twice.map((one) => JSON.stringify(one)))
  found(again.length === 0, "no request that a model received has the body of the same message twice", ...again)
  // Each time that the limit is reached again and goes on, one more is told
  const unsaid = query(project, `select change, "to", count(*) as n from direction group by change, "to" having n > ${mostDirections}`).filter(({ change, n }) =>
    count(`select count(*) as n from outbox where kind in ('notice', 'flag') and (subject like '%-rounds-${change}-%' or (kind = 'flag' and subject = '${change}'))`) < Math.floor((n - 1) / mostDirections))
  found(unsaid.length === 0, `no change was directed more than ${mostDirections} times with nobody above who knows it`, ...unsaid.map((one) => JSON.stringify(one)))
  // It was directed, or it went on, after the message: or whoever got it did nothing
  const unanswered = query(project, `select o.address, o.kind, o.subject, t.at from outbox o
    join event t on t.kind = o.kind and json_extract(t.data, '$.message') = o.message
    left join inbox i on i.message = o.message and i.address = o.address
    where o.kind = 'duty.escalated' and (i.state in ('waiting', 'given')
      or (exists (select 1 from change c where c.name = o.subject)
        and not exists (select 1 from event e where e.subject = o.subject and e.kind like 'change.%' and e.seq > t.seq)))`)
  found(unanswered.length === 0, "every duty that passed up was answered", ...unanswered.map((one) => JSON.stringify(one)))
  found(problems.length === 0, "nobody was refused, and nothing ended by itself", ...problems)
  found(model.unexpected.length === 0, "nobody asked the model for something that is not of a role", ...model.unexpected.map(({ system }) => system.slice(0, 200)))
  if (!onlyDsh) {
    found(deaths > 1 && !isFatal, `the session that took dsh down was taken out of the way after ${deaths} times, and its change went on`)
    found(existsSync(join(project, ".mstack", "bus-old")), "the damaged file of the bus was moved aside")
  }
  const check = yield* its.say(["record", "check"])
  found(check.code === 0, "the records are right", check.out, check.err)
  found(git("status", "--porcelain") === "", "the folder of the project has nothing that nobody committed", git("status", "--porcelain"))
  const broken = git("fsck", "--no-dangling", "--no-progress")
  found(broken === "", "git finds nothing wrong", broken)
  const figures = [
    `flags by subject: ${query(project, "select subject, count(*) as n from flag group by subject").map(({ n, subject }) => `${subject} ${n}`).join(", ") || "none"}`,
    `directions: ${query(project, "select change, count(*) as n from direction group by change").map(({ change, n }) => `${change} ${n}`).join(", ") || "none"}. The CTO directs with no need ${[...habits.needless].join(", ") || "none"}, and again when a message comes again ${[...habits.twice].join(", ") || "none"}`,
    `duties that passed up: ${count("select count(*) as n from event where kind = 'duty.escalated'")}, sessions that were cut: ${count("select count(*) as n from event where kind = 'session.cut'")}`
  ]
  // What the records and the branches are enough for
  const before = query(project, "select name, item, state from change order by name")
  const rebuilt = yield* its.say(["rebuild"])
  const after = query(project, "select name, item, state from change order by name")
  found(rebuilt.code === 0 && JSON.stringify(before) === JSON.stringify(after), "`rebuild` finds the same changes in the records", rebuilt.err)

  const isGood = says.every(([holds]) => holds)
  return {
    isGood,
    lines: [
      "",
      ...says.map(([holds, what]) => `${holds ? "yes" : "NO "}  ${what}`),
      `${total} were killed: ${Object.entries(kills.counts).map(([whom, times]) => `${whom} ${times}`).join(", ")}, and ${deaths} by the session of ${fatal}`,
      kills.figures(),
      ...figures,
      `seed ${seed}`
    ]
  } satisfies Result
})
