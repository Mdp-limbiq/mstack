import { Effect } from "effect"
import { basename, dirname } from "node:path"
import { changedForOthers } from "../guidance/patch.ts"
import { bare, inOneLine, sentencesOf } from "../guidance/sentences.ts"
import { Address } from "../schema/address.ts"
import type { ChangeName, Commit, Time } from "../schema/ids.ts"
import type { Change } from "../schema/records/change.ts"
import { Git } from "../services/platform.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { isDocument } from "../stages/facts/paths.ts"

// Which pages may be false since something was merged. A page speaks of a file when it names it, or a name that the change
// gave to others. It asks for one look more rather than one less.

export interface MergedChange {
  readonly change: ChangeName
  readonly commit: Commit
  readonly at: Time
  readonly goal: string
  /** Without the documents that it brought. */
  readonly files: ReadonlyArray<string>
}

export interface Page {
  readonly path: string
  /** What was merged since the page was changed. */
  readonly changes: ReadonlyArray<ChangeName>
}

export interface DocumentsNow {
  /** The oldest first. */
  readonly merges: ReadonlyArray<MergedChange>
  readonly pages: ReadonlyArray<Page>
}

export const documenter = Address.make("documenter")

const nothing: DocumentsNow = { merges: [], pages: [] }

/** What is written for people, and read as text. */
const isText = (path: string) => /\.(md|mdx|rst|adoc|txt|html?)$/i.test(path)
/** These say how to work, and are not a page of the product. */
const forAgents = new Set(["CLAUDE.md", "AGENTS.md"])
/** A shorter name is a word of any page. */
const shortestName = 4
/** `index.ts` and the like say nothing without their folder. */
const saysNothing = /^(index|main|mod|__init__)\.\w+$/

interface Merged {
  readonly header: Change
  readonly commit: Commit
  readonly at: Time
}

const mergedOf = (all: ReadonlyArray<Change>): ReadonlyArray<Merged> =>
  all.flatMap((header) => header.merged == null || header.origin === "v1" ? [] : [{ header, commit: header.merged.commit, at: header.merged.at }])
    .toSorted((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))

/** The reason with which a change of the documents is abandoned because its pages were right. */
export const nothingIsFalse = "Nothing in these pages is false"
/** It has to be all that the reason says: with `. Except the second one` after it, a page is still false. */
const saysNothingIsFalse = (reason: string) => {
  const [first, ...others] = sentencesOf(reason)
  return first !== undefined && others.length === 0 && bare(first).toLowerCase() === nothingIsFalse.toLowerCase()
}

/** All the pages that were owed then were read: what was false was corrected and somebody reviewed it, or none was. */
const wereRead = ({ abandoned, kind, origin, outcome, writer }: Change) =>
  kind === "document" && origin !== "v1" && writer === documenter &&
  (outcome === "merged" || (outcome === "abandoned" && saysNothingIsFalse(abandoned?.reason ?? "")))

/**
 * A page that was looked at and was right has nothing to commit, so what counts is where the last change that read them
 * started: all that was in the base then was read. One that was abandoned for another reason read nothing.
 */
const lastLook = (all: ReadonlyArray<Change>) =>
  all.filter(wereRead).map(({ opened }) => opened).toSorted((a, b) => (a.at < b.at ? -1 : 1)).at(-1)

/**
 * Why pages that were read are owed again: the last change of the documenter was abandoned with that sentence and more.
 * Its session ended with that change, so the next one has to be told.
 */
export const whyAgain = Effect.map(Effect.flatMap(Records, (records) => records.list("change")), (all) => {
  const last = all.map(({ value: { header } }) => header).filter(({ kind, writer }) => kind === "document" && writer === documenter)
    .toSorted((a, b) => (a.opened.at < b.opened.at ? -1 : 1)).at(-1)
  const reason = last?.abandoned?.reason ?? ""
  if (!inOneLine(reason).toLowerCase().includes(nothingIsFalse.toLowerCase()) || saysNothingIsFalse(reason)) return undefined
  return `\`${last!.name}\` was abandoned with more than «${nothingIsFalse}» in its reason, so its pages are owed again.`
})

/** A change of the batch that did not come out of it yet. One that was given back is work of another day. */
const isBatchOpen = Effect.fnUntraced(function*(merges: ReadonlyArray<Merged>) {
  const store = yield* Store
  const batches = [...new Set(merges.flatMap(({ header }) => header.merged?.batch ?? []))]
  const members = yield* store.rows("batch_member", { batch: { in: batches }, result: { in: ["waiting", "merged"] } })
  if (members.length === 0) return false
  return (yield* store.row("change", { name: { in: members.map(({ change }) => change) }, state: { in: ["opening", "open"] } })) !== undefined
})

type Documents = ReadonlyArray<string> | undefined

/** The folders and files that `documents` of mstack.yaml names, or what looks like one when it names none. */
const isPage = (documents: Documents) => (file: string) =>
  isText(file) && !forAgents.has(basename(file)) &&
  (documents === undefined || documents.length === 0
    ? isDocument(file)
    : documents.some((path) => file === path || file.startsWith(path.endsWith("/") ? path : `${path}/`)))

const pagesWith = Effect.fnUntraced(function*(repo: string, base: string, how: ReadonlyArray<string>, what: ReadonlyArray<string>, pages: ReadonlyArray<string>) {
  if (what.length === 0 || pages.length === 0) return []
  const found = yield* (yield* Git).run(repo, ["grep", "-z", "-l", "-I", ...how, ...what.flatMap((one) => ["-e", one]), base, "--", ...pages]).pipe(
    // With 1 it says that there is none
    Effect.catchTag("GitRefused", (refused) => refused.exitCode === 1 ? Effect.succeed("") : Effect.fail(refused))
  )
  return found.split("\0").filter((one) => one !== "").map((one) => one.slice(base.length + 1))
})

/** What a merge changed, and the pages of the base that speak of it. */
const spokenOf = Effect.fnUntraced(function*(repo: string, base: string, { at, commit, header }: Merged, pages: ReadonlyArray<string>, documents: Documents) {
  const git = yield* Git
  const changed = (yield* git.changedFiles(repo, `${commit}^1`, commit)).filter(({ path }) => !isPage(documents)(path) && !forAgents.has(basename(path)))
  const files = changed.flatMap(({ from, path }) => from === undefined ? [path] : [path, from])
  if (files.length === 0) return undefined
  const { names } = changedForOthers(yield* git.diff(repo, `${commit}^1`, commit, { context: 0 }))
  // What a folder has is false only when a file enters it or goes
  const folders = changed.filter(({ status }) => status !== "M").map(({ path }) => `${dirname(path)}/`).filter((path) => path !== "./")
  const said = [...files, ...files.map((path) => basename(path)).filter((name) => !saysNothing.test(name))]
  const its = [
    ...yield* pagesWith(repo, base, ["-F"], [...new Set(said)], pages),
    // The folder itself, and not the name of a file that is in it
    ...yield* pagesWith(repo, base, ["-E"], [...new Set(folders)].map((path) => `${path.replace(/[^\w/ -]/g, "\\$&")}([^[:alnum:]_.-]|[.]?$|[.][^[:alnum:]])`), pages),
    ...yield* pagesWith(repo, base, ["-F", "-w"], names.filter(({ length }) => length >= shortestName), pages)
  ]
  return { pages: [...new Set(its)], merge: { change: header.name, commit, at, goal: header.goal, files } satisfies MergedChange }
})

/** Null: nothing is known of that one, because git does not have its commit. */
const isIn = Effect.fnUntraced(function*(repo: string, commit: string, later: string) {
  const git = yield* Git
  return (yield* git.resolve(repo, `${commit}^{commit}`)) === undefined ? null : yield* git.isAncestor(repo, commit, later)
})

const look = Effect.fnUntraced(function*(repo: string, base: string, merges: ReadonlyArray<Merged>, documents: Documents) {
  const git = yield* Git
  const pages = (yield* git.listFiles(repo, base)).filter(isPage(documents))
  const spoken = (yield* Effect.forEach(merges, (one) => spokenOf(repo, base, one, pages, documents))).filter((one) => one !== undefined)
  const due = yield* Effect.forEach([...new Set(spoken.flatMap((one) => one.pages))].toSorted(), Effect.fnUntraced(function*(path) {
    const [last] = yield* git.log(repo, base, { paths: [path], limit: 1, firstParent: true })
    const since = yield* Effect.filter(spoken.filter((one) => one.pages.includes(path)), ({ merge }) =>
      last === undefined ? Effect.succeed(true) : Effect.map(git.isAncestor(repo, merge.commit, last.commit), (isBefore) => !isBefore))
    return { path, changes: since.map(({ merge }) => merge.change) } satisfies Page
  }))
  const its = due.filter(({ changes }) => changes.length > 0)
  return { pages: its, merges: spoken.map(({ merge }) => merge).filter(({ change }) => its.some(({ changes }) => changes.includes(change))) } satisfies DocumentsNow
})

/** Of each project, the last one. It is asked every few seconds, and it changes only with the base. */
const looked = new Map<string, { readonly of: string; readonly found: DocumentsNow }>()

/** Nothing, while the documenter writes or a change of the batch is still open: then there may be more to read. */
export const documentsNow = Effect.fnUntraced(function*(repo: string) {
  const records = yield* Records
  const git = yield* Git
  const store = yield* Store
  const all = (yield* records.list("change")).map(({ value: { header } }) => header)
  if (all.some(({ kind, outcome }) => kind === "document" && outcome === "open")) return nothing
  if ((yield* store.row("change", { kind: "document", state: { in: ["opening", "open"] } })) !== undefined) return nothing

  const seen = lastLook(all)
  const hour = 60 * 60_000
  // The hour of the record is the one of who wrote it, so git says it for the ones that are near
  const mayBeNew = mergedOf(all).filter(({ at, header }) => header.kind !== "document" && (seen === undefined || Date.parse(at) > Date.parse(seen.at) - hour))
  const merges = yield* Effect.filter(mayBeNew, ({ commit }) =>
    seen === undefined
      ? Effect.map(git.resolve(repo, `${commit}^{commit}`), (there) => there !== undefined)
      : Effect.map(isIn(repo, commit, seen.base), (is) => is === false))
  if (merges.length === 0 || (yield* isBatchOpen(merges))) return nothing

  const { base: branch, documents } = yield* records.mstackYaml()
  const base = yield* git.resolve(repo, `refs/heads/${branch}`)
  if (base === undefined) return nothing
  const of = JSON.stringify([base, documents, merges.map(({ commit }) => commit)])
  const before = looked.get(repo)
  if (before?.of === of) return before.found
  const found = yield* look(repo, base, merges, documents)
  looked.set(repo, { of, found })
  return found
})
