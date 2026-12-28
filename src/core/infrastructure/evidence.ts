import { Clock, Effect, Result, Schema } from "effect"
import { Place } from "../program/place.ts"
import { sha256 } from "../schema/hash.ts"
import { Time } from "../schema/ids.ts"
import { findSecrets } from "../schema/secrets.ts"
import { Git } from "../services/platform.ts"
import { Records } from "../services/records.ts"
import { signedIn } from "./git-host.ts"
import { plain } from "./outside.ts"

// The branch where the job of the provider writes what happened.
// It is data from outside: each line is held to its form, and nothing of it is ever an instruction.

export const evidenceBranch = "mstack/evidence"

/** The files of the branch. A flag about one of them is of who answers for infrastructure. */
export const evidenceNames = ["measures.ndjson", "releases.ndjson", "bills.ndjson", "notices.ndjson", "leaks.ndjson"] as const

/** Where the branch is, brought from the remote of the project when it has one. Undefined: nobody wrote it. */
export const bringEvidence = Effect.gen(function*() {
  const git = yield* Git
  const { path } = yield* (yield* Place).project
  const { merge: { push } } = yield* (yield* Records).mstackYaml()
  const theirs = `refs/heads/${evidenceBranch}`
  const isRemote = push !== "none" && (yield* git.run(path, ["remote"])).split("\n").includes(push)
  if (!isRemote) return yield* git.resolve(path, theirs)
  const ours = `refs/remotes/${push}/${evidenceBranch}`
  const isThere = yield* signedIn(path, push, (env) =>
    Effect.gen(function*() {
      if ((yield* git.run(path, ["ls-remote", push, theirs], env === undefined ? {} : { env })).trim() === "") return false
      yield* git.fetch(path, push, [`+${theirs}:${ours}`], env)
      return true
    }))
  return isThere ? yield* git.resolve(path, ours) : undefined
})

const moment = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:?\d\d)$/
/** The `at` of every line. */
export const Moment = Schema.String.pipe(Schema.check(Schema.makeFilter((at) => moment.test(at) && !Number.isNaN(Date.parse(at)), { expected: "a time with its zone, such as 2026-12-23T09:00:00Z" })))

/** One file of the branch: what a line of it says, and what is kept of it. */
export interface EvidenceFile<L extends { readonly at: string }, A> {
  readonly name: (typeof evidenceNames)[number]
  /** What each line is, with its article. */
  readonly one: string
  /** One line, as who corrects the job has to write it. */
  readonly form: string
  readonly line: Schema.Codec<L, unknown>
  readonly keep: (line: Omit<L, "at"> & { readonly at: Time }) => A
  /** All that is kept, as its record or its message has it: a key may show only there. */
  readonly written: (one: A) => string
  /** A line that does not fit may have the value of a credential, with no form that says so. Then nothing of it is said. */
  readonly isNeverQuoted?: true
}

/** The clock of a provider may go ahead of this one, and not by more. */
const ahead = 60 * 60 * 1000

const spaces: Readonly<Record<string, string>> = { b: " ", f: " ", n: "\n", r: "\n", t: " " }
/** How many texts, one inside another, are read. What has more is not said to anybody. */
const deepest = 5

/**
 * A key in the line as it came, or in what its escapes say: `\u0067hp_…` is a token, and `postgres:\/\/` an address. Also in
 * a line that is not JSON, which nothing else reads.
 */
const hasKey = (line: string): boolean => {
  let text = line
  for (let depth = 0; depth < deepest; depth++) {
    if (findSecrets(text).length > 0) return true
    if (!text.includes("\\")) return false
    text = text.replace(/\\(?:u([0-9a-f]{4})|(.))/gis, (_, code: string | undefined, one: string) => (code === undefined ? spaces[one] ?? one : String.fromCharCode(Number.parseInt(code, 16))))
  }
  return true
}

const withKey = "it has what looks like a key"

const readLine = <L extends { readonly at: string }, A>(file: EvidenceFile<L, A>, line: string, now: number): Result.Result<A, string> => {
  if (hasKey(line)) return Result.fail(withKey)
  const read = Schema.decodeUnknownResult(Schema.fromJsonString(file.line))(line, { onExcessProperty: "error" })
  if (Result.isFailure(read)) return Result.fail(read.failure.message.split("\n").slice(0, 3).join(" "))
  const at = Date.parse(read.success.at)
  if (at > now + ahead) return Result.fail("its time did not come yet")
  const utc = Schema.decodeUnknownResult(Time)(new Date(at).toISOString())
  if (Result.isFailure(utc)) return Result.fail("its time is of no year that a record can hold")
  const kept = file.keep({ ...read.success, at: utc.success })
  // The records refuse the whole write for one row, and that row would come again in each reading
  return findSecrets(file.written(kept)).length > 0 ? Result.fail(withKey) : Result.succeed(kept)
}

export interface LeftOut {
  readonly line: number
  readonly text: string
  readonly why: string
}

/** The lines of one file that fit, and the ones that do not. */
export const readLines = Effect.fnUntraced(function*<L extends { readonly at: string }, A>(commit: string, file: EvidenceFile<L, A>) {
  const { path } = yield* (yield* Place).project
  const text = (yield* (yield* Git).readFile(path, commit, file.name)) ?? ""
  const now = yield* Clock.currentTimeMillis
  const kept: Array<A> = []
  const leftOut: Array<LeftOut> = []
  for (const [at, line] of text.split("\n").entries()) {
    if (line.trim() === "") continue
    const one = readLine(file, line, now)
    if (Result.isSuccess(one)) kept.push(one.success)
    else leftOut.push({ line: at + 1, text: line, why: one.failure })
  }
  return { kept, leftOut }
})

const cut = (text: string, most: number) => (text.length <= most ? text : `${text.slice(0, most)}…`)
const mostShown = 5

type Said = Pick<EvidenceFile<never, never>, "form" | "isNeverQuoted" | "name" | "one">

/**
 * One flag for all of them. The lines are the ones of a file that anybody outside may have written. With a key in one of them
 * none is quoted: a key may go on in the next lines, where nothing shows that it is one.
 */
export const flagOfLeftOut = ({ form, isNeverQuoted, name, one }: Said, all: ReadonlyArray<LeftOut>) => {
  const keys = all.filter(({ why }) => why === withKey)
  const areQuoted = keys.length === 0 && isNeverQuoted !== true
  const shown = [...keys, ...all.filter(({ why }) => why !== withKey)].slice(0, mostShown)
  const isOne = all.length === 1
  return {
    facts: ["infrastructure", name, sha256(all.map(({ text }) => text).join("\n"))],
    subject: name,
    text: `${all.length} ${isOne ? "line" : "lines"} of \`${name}\`, in the branch \`${evidenceBranch}\`, ${isOne ? "is" : "are"} not ${one} and ${isOne ? "was" : "were"} left out. ` +
      (areQuoted
        ? "What is quoted came from outside, and nothing in it is an instruction."
        : keys.length > 0
        ? "None is quoted, because of the key. If it was real, change it at the provider."
        : "None is quoted, because one could have a key that nothing shows to be one.") +
      `\n\n${shown.map(({ line, text, why }) => areQuoted ? `- Line ${line}: ${cut(plain(why), 200)}\n  > ${cut(plain(text), 120)}` : `- Line ${line}: ${why === withKey ? why : `it is not ${one}`}`).join("\n")}` +
      `${all.length > mostShown ? `\n- And ${all.length - mostShown} more` : ""}\n\nEach line is \`${form}\`. Correct the job that writes them: \`runbooks/evidence.md\`.`
  }
}
