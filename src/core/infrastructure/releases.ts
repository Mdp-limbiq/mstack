import { Effect, Schema } from "effect"
import { Commit, DatedId, Text } from "../schema/ids.ts"
import type { Time } from "../schema/ids.ts"
import { isByPage } from "../releases/by-page.ts"
import { Address } from "../schema/address.ts"
import { releasing } from "../schema/records/decision.ts"
import type { Decision } from "../schema/records/decision.ts"
import { hasEnded } from "../schema/records/release.ts"
import type { Release } from "../schema/records/release.ts"
import { Records } from "../services/records.ts"
import type { KeptRecord, NewRecord } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { eventId } from "./events.ts"
import type { InfraEvent } from "./events.ts"
import { Moment } from "./evidence.ts"
import type { EvidenceFile } from "./evidence.ts"
import { MaybeLink, MaybeWords, quote, Word, Words } from "./outside.ts"
import { infrastructureCto } from "./route.ts"

// How each release ended, as the job that ran it said.

const outcome = /^(running|finished|failed|refused)(?=$|:)/

const Line = Schema.Struct({
  at: Moment,
  release: DatedId.pipe(Schema.check(Schema.isMaxLength(100))),
  environment: Word,
  commit: Commit,
  result: Words.pipe(Schema.check(Schema.isPattern(outcome, { expected: "`running`, `finished`, `failed` or `refused`, alone or with `: ` and why" }))),
  health: MaybeWords,
  log: MaybeLink
})

interface Ran {
  readonly at: Time
  readonly release: DatedId
  readonly environment: string
  readonly commit: Commit
  readonly state: "running" | "finished" | "failed" | "refused"
  readonly result: string
  readonly health: string | null
  readonly log: string | null
}

export const releasesFile: EvidenceFile<typeof Line.Type, Ran> = {
  name: "releases.ndjson",
  one: "a release",
  form: `{"at": "<time with its zone>", "release": "2027-01-31-<name>", "environment": "<one word>", "commit": "<commit>", "result": "finished", "health": "<what the health check said>", "log": "https://…"}`,
  line: Line,
  keep: ({ at, commit, environment, health, log, release, result }) => ({
    at,
    release,
    environment,
    commit,
    state: outcome.exec(result)![1] as Ran["state"],
    result: quote(result),
    health: health === null || health === undefined ? null : quote(health),
    log: log ?? null
  }),
  written: ({ at, commit, environment, health, log, release, result }) => [release, environment, commit, `ended_at: ${at}`, `result: ${result}`, `health: ${health}`, `log: ${log}`].join("\n")
}

/** What counts of the lines of a release: the last time that it ended, or that it runs. */
const lastOf = (its: ReadonlyArray<Ran>): Ran | undefined => {
  const inOrder = its.toSorted((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
  return inOrder.findLast(({ state }) => state !== "running") ?? inOrder.at(-1)
}

/** Whether the line says more than the record has. */
const isNews = ({ ended_at, state }: Release, ran: Ran) =>
  ran.state === "running" ? ["pending", "approved", "expired"].includes(state) : ended_at === undefined || ran.at > ended_at

/** Of one that nobody proposed here only this is known. */
const notProposed = "It came from production, and nobody proposed it here. Nobody looked whether it deletes data, or changes identities or permissions.\n"

/** `asked`: his question, when he approves it in the page of the provider. That it went out is his yes. */
const nextOf = (had: KeptRecord<"release"> | undefined, ran: Ran, asked: KeptRecord<"decision"> | undefined): NewRecord => {
  const before = had?.value.header
  const { state } = ran
  const approved_at = before?.approved_at ?? (asked !== undefined && state !== "refused" ? ran.at : null)
  const { unapproved: _, ...kept } = before ?? { format: "2.0" as const, rev: 1, destructive: false, shown: ran.commit }
  return {
    kind: "release",
    id: ran.release,
    rev: before?.rev ?? 0,
    value: {
      ...(had?.value ?? { before: notProposed, sections: [] }),
      header: {
        ...kept,
        state,
        environment: ran.environment,
        head: ran.commit,
        approved_at,
        ...(approved_at === null && state !== "refused" ? { unapproved: true as const } : {}),
        result: ran.result,
        health: ran.health,
        log: ran.log,
        ...(state === "running" ? {} : { ended_at: ran.at })
      }
    }
  }
}

const answeredByPage = ({ id, value }: KeptRecord<"decision">, { at }: Ran): NewRecord => ({
  kind: "decision",
  id,
  rev: value.header.rev,
  value: { ...value, header: { ...value.header, state: "answered", answer: { key: releasing, at, words: Text.make("Approved in the page of the provider") } } satisfies Decision }
})

/** Writes in each record how its release goes, and makes the one that nobody proposed here. Gives the ones that cannot be. */
export const writeReleases = Effect.fnUntraced(function*(all: ReadonlyArray<Ran>) {
  const records = yield* Records
  let elsewhere: ReadonlyArray<{ readonly release: DatedId; readonly environment: string; readonly other: string }> = []
  let added = 0
  if (all.length > 0) {
    // Read and written while nobody else can: `release approve` may write the same one
    yield* records.writeFrom(Effect.gen(function*() {
      const each = yield* Effect.forEach(Map.groupBy(all, ({ release }) => release), ([id, its]) =>
        Effect.map(records.find("release", id), (had) => {
          const environment = had?.value.header.environment ?? lastOf(its)!.environment
          const others = Map.groupBy(its.filter((ran) => ran.environment !== environment), (ran) => ran.environment)
          return { had, id, environment, ran: lastOf(its.filter((ran) => ran.environment === environment)), others: [...others.keys()] }
        }))
      elsewhere = each.flatMap(({ environment, id, others }) => others.map((other) => ({ release: id, environment, other })))
      const news = each.flatMap(({ had, ran }) => ran !== undefined && (had === undefined || isNews(had.value.header, ran)) ? [{ had, ran }] : [])
      added = news.length
      const open = (yield* records.list("decision")).filter(({ value }) => value.header.state === "asked" && isByPage(value))
      const askedOf = ({ release, state }: Ran) => state === "refused" ? undefined : open.find(({ value }) => value.header.release === release)
      return added === 0 ? undefined : {
        records: news.flatMap(({ had, ran }) => {
          const asked = askedOf(ran)
          return [nextOf(had, ran, asked), ...(asked === undefined ? [] : [answeredByPage(asked, ran)])]
        }),
        message: `Say how ${added === 1 ? "a release" : `${added} releases`} went`,
        by: "infrastructure"
      }
    }))
    const over = (yield* records.list("decision")).flatMap(({ id, value: { header } }) => header.release !== undefined && header.state !== "asked" ? [id] : [])
    if (over.length > 0) {
      yield* (yield* Store).transaction((tx) => tx.update("inbox", { address: Address.make("controller"), subject: { in: over }, state: { in: ["waiting", "given"] } }, { state: "done" }))
    }
  }
  const flags = elsewhere.map(({ environment, other, release }) => ({
    facts: ["infrastructure", "release", release, other],
    subject: releasesFile.name,
    to: infrastructureCto,
    text: `\`${release}\` is a release to \`${environment}\`, and a line of \`${releasesFile.name}\` says that it ran in \`${other}\`. That line changed nothing in its record. Look at which of the two is right, at the page of the provider.`
  }))
  return { added, flags }
})

/** One that ran again is another event. One that the other side refused did not go out, and who proposed it has to know. */
export const eventsOfReleases = Effect.map(Effect.flatMap(Records, (records) => records.list("release")), (all) =>
  all.flatMap(({ id: subject, value: { header } }): ReadonlyArray<InfraEvent> => {
    // A no of the owner is `refused` too, and it did not come from the other side
    const isRefused = header.state === "refused" && header.ended_at !== undefined
    if (!hasEnded(header) && !isRefused) return []
    const kind = header.state === "finished" ? "deploy.finished" as const : "deploy.failed" as const
    const { ended_at, environment, health, log, unapproved } = header
    const result = `${quote(header.result ?? header.state)}${unapproved === true ? ". Nobody approved it here" : ""}`
    return [{ kind, id: eventId(kind, subject, ended_at === undefined ? {} : { ended_at }), subject, facts: { environment, result, health: health === null ? null : quote(health), log } }]
  }))
