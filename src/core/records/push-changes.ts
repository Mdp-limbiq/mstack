import { Effect, Result, Schema } from "effect"
import type { NewFlag } from "../duties/state/raise-flag.ts"
import { signedIn } from "../infrastructure/git-host.ts"
import { ChangeName } from "../schema/ids.ts"
import { readRecord, recordKinds } from "../schema/records/index.ts"
import type { Change } from "../schema/records/change.ts"
import { ctoOfChange } from "../schema/records/project.ts"
import { Git } from "../services/platform.ts"
import { changeRef } from "../workspaces/names.ts"
import { textAt } from "./branch.ts"
import type { Branch } from "./branch.ts"
import { keysAdded } from "./keys-added.ts"
import type { KeyAdded } from "./keys-added.ts"
import { readMstackYaml } from "./product.ts"

// The last commit that each open change handed over goes to the remote beside the records, so that a clone goes on from it.
// It is not a branch there either: nobody sees it who does not look for it.
//
// Two computers may have the same change. What the remote has is written over only when this one sent it, or has it inside
// of what it sends now: git itself refuses any other, because each push says which commit it expects to find.

/** The remote that the project sends its work to, if it does and the repository has it. */
export const remoteOf = Effect.fnUntraced(function*(project: string) {
  const { merge } = yield* readMstackYaml(project)
  const all = (yield* (yield* Git).run(project, ["remote"])).split("\n")
  return merge.push !== "none" && all.includes(merge.push) ? merge.push : undefined
})

const prefix = changeRef("")
const [pushed, seen] = ["refs/mstack/pushed/", "refs/mstack/seen/"]
/** What this computer sent, and what the remote had the last time that somebody looked. Neither is work of anybody. */
const [pushedTo, seenAt] = [pushed, seen].map((under) => (remote: string) => `${under}${remote}/`) as [(remote: string) => string, (remote: string) => string]
export const isNoteOfRemote = (ref: string) => ref.startsWith(pushed) || ref.startsWith(seen)

const isName = Schema.is(ChangeName)
const short = (commit: string) => commit.slice(0, 8)

const refsBelow = Effect.fnUntraced(function*(project: string, at: string) {
  return new Map((yield* (yield* Git).refs(project, at)).flatMap(({ commit, ref }) => {
    const name = ref.slice(at.length)
    return isName(name) ? [[name, commit] as const] : []
  }))
})

/** Notes what the remote has now. The ones that are not there any more go from the notes too. */
const lookAt = Effect.fnUntraced(function*(project: string, remote: string) {
  const git = yield* Git
  yield* signedIn(project, remote, (env = {}) =>
    git.run(project, [
      "fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", "--prune", remote, `+${prefix}*:${seenAt(remote)}*`
    ], { env, timeout: "5 minutes" }))
})

interface Known {
  readonly name: ChangeName
  readonly header: Change
  readonly ours: string | undefined
  readonly sent: string | undefined
  /** By the last look. */
  readonly theirs: string | undefined
}

const allKnown = Effect.fnUntraced(function*(project: string, branch: Branch, remote: string) {
  const [ours, sent, theirs] = [yield* refsBelow(project, prefix), yield* refsBelow(project, pushedTo(remote)), yield* refsBelow(project, seenAt(remote))]
  const names = [...new Set([...ours.keys(), ...sent.keys(), ...theirs.keys()])]
  const { path } = recordKinds.change
  const texts = names.length === 0 ? new Map<string, string>() : yield* (yield* branch.now).texts(names.map(path))
  return names.flatMap((name): ReadonlyArray<Known> => {
    const text = texts.get(path(name))
    const record = text === undefined ? undefined : readRecord(recordKinds.change, text)
    // One with no record that can be read is of somebody else, or nobody knows how it is
    if (record === undefined || Result.isFailure(record)) return []
    return [{ name, header: record.success.header, ours: ours.get(name), sent: sent.get(name), theirs: theirs.get(name) }]
  })
})

/** What to do with one. `expects`: what the remote has to have, or the push is refused. */
type Step =
  | { readonly _tag: "Nothing" }
  | { readonly _tag: "Apart" }
  | { readonly _tag: "Send"; readonly commit: string; readonly expects: string | undefined }
  | { readonly _tag: "TakeOut"; readonly expects: string }

const nothing: Step = { _tag: "Nothing" }
const apart: Step = { _tag: "Apart" }

const stepOf = Effect.fnUntraced(function*(project: string, { header, ours, sent, theirs }: Known, isLooked: boolean) {
  const git = yield* Git
  if (header.outcome !== "open") {
    if (!isLooked) return sent === undefined ? nothing : { _tag: "TakeOut", expects: sent } satisfies Step
    if (theirs === undefined) return nothing
    const last = ours ?? header.merged?.reviewed_commit
    const isOurs = theirs === sent || theirs === header.merged?.reviewed_commit || (last !== undefined && (yield* git.isAncestor(project, theirs, last)))
    return isOurs ? { _tag: "TakeOut", expects: theirs } satisfies Step : apart
  }
  if (ours === undefined || ours === theirs || ours === sent && (!isLooked || theirs === undefined)) return nothing
  // With no look, git finds out whether the remote still has what this computer sent
  if (!isLooked || theirs === undefined || theirs === sent) return { _tag: "Send", commit: ours, expects: isLooked ? theirs : sent } satisfies Step
  if (yield* git.isAncestor(project, ours, theirs)) return nothing
  return (yield* git.isAncestor(project, theirs, ours)) ? { _tag: "Send", commit: ours, expects: theirs } satisfies Step : apart
})

const flagOfApart = Effect.fnUntraced(function*(project: string, remote: string, { header, name, ours, theirs }: Known) {
  const from = ours === undefined ? undefined : yield* (yield* Git).mergeBase(project, ours, theirs!)
  const text = header.outcome === "open"
    ? `\`${name}\` went on in two computers. This one has the commit ${ours}, and ${remote} has ${theirs}, that was not sent from here. ` +
      `So nothing was sent over it, and a clone goes on from the one of ${remote}.\n\n` +
      `- To see what each one has: \`git log --oneline --left-right ${ours}...${theirs}\`\n` +
      `- To join them, its writer brings the other one with \`git fetch origin ${seenAt(remote)}${name}\`, merges it and hands the change over again. Then it goes.`
    : `\`${name}\` is ${header.outcome} here, and ${remote} has a commit of it that this computer never had: ${theirs}. The last one of here is ${ours ?? "not kept"}. ` +
      `Another computer went on with it, so it stays in ${remote}, as \`${changeRef(name)}\`.\n\n` +
      `Look at it with \`git log ${theirs}\`. If some of it is wanted, open a change for that.`
  // While they are apart from the same place it is one flag, whoever goes on
  return { facts: ["apart", name, header.outcome, from ?? theirs!], subject: name, text } satisfies NewFlag
})

const mostSaid = 20

const flagOfKeys = Effect.fnUntraced(function*(branch: Branch, remote: string, { header, name, ours }: Known, keys: ReadonlyArray<KeyAdded>) {
  const text = yield* textAt(yield* branch.now, recordKinds.project.path(""))
  const project = text === undefined ? undefined : readRecord(recordKinds.project, text)
  return {
    facts: ["key-in-commits", name, ours!],
    subject: name,
    ...(project === undefined || Result.isFailure(project) ? {} : { to: ctoOfChange(project.success.header, { line: header.line, writer: header.writer }) }),
    text: `The commits of \`${name}\` up to ${short(ours!)} do not go to ${remote}: they add what looks like a key. The records go, and a clone does not have what this change handed over.\n\n` +
      keys.slice(0, mostSaid).map(({ line, looksLike, path }) => `- line ${line} of ${path}: ${looksLike}`).join("\n") +
      (keys.length > mostSaid ? `\n- and ${keys.length - mostSaid} more` : "") +
      "\n\nIts writer takes it out of the file and of the commits, with `git reset --soft` to the base and a new commit, and hands the change over again. " +
      "If it was real, it has to be changed at its provider."
  } satisfies NewFlag
})

export interface ToPush {
  /** Undefined when there is nothing to send. `args`: for git. */
  readonly push: { readonly remote: string; readonly args: ReadonlyArray<string> } | undefined
  /** What does not go until somebody does something. */
  readonly flags: ReadonlyArray<NewFlag>
  /** The ones whose commits could not be looked at. They do not go either. */
  readonly unread: ReadonlyArray<string>
}

/**
 * What is there to send. `look` asks the remote first, and then it is known when another computer sent something. Without it
 * nothing waits for the network, and git refuses to write over what this computer does not know.
 */
export const changesToPush = Effect.fnUntraced(function*(project: string, branch: Branch, { look }: { readonly look: boolean }) {
  const git = yield* Git
  const remote = yield* remoteOf(project)
  if (remote === undefined) return { push: undefined, flags: [], unread: [] } satisfies ToPush
  if (look) yield* lookAt(project, remote)
  const [expected, refspecs, flags, unread]: [Array<string>, Array<string>, Array<NewFlag>, Array<string>] = [[], [], [], []]
  const base = `refs/heads/${(yield* readMstackYaml(project)).base}`
  for (const one of yield* allKnown(project, branch, remote)) {
    const { header, name, sent, theirs } = one
    const ref = changeRef(name)
    if (look && header.outcome !== "open" && theirs === undefined && sent !== undefined) yield* git.updateRef(project, `${pushedTo(remote)}${name}`, null, sent)
    const step = yield* stepOf(project, one, look)
    if (step._tag === "Nothing") continue
    if (step._tag === "Apart") {
      flags.push(yield* flagOfApart(project, remote, one))
      continue
    }
    if (step._tag === "Send") {
      const without = yield* Effect.filter([header.opened.base, base], (commit) => Effect.map(git.resolve(project, commit), (its) => its !== undefined))
      const keys = yield* Effect.result(keysAdded(project, step.commit, without))
      if (Result.isFailure(keys)) {
        unread.push(`${name}: ${keys.failure.message}`)
        continue
      }
      if (keys.success.length > 0) {
        flags.push(yield* flagOfKeys(branch, remote, one, keys.success))
        continue
      }
    }
    expected.push(`--force-with-lease=${ref}:${step.expects ?? ""}`)
    // By its commit: the ref may move meanwhile
    refspecs.push(`${step._tag === "Send" ? step.commit : ""}:${ref}`)
  }
  // Told as a setting, git itself notes with it what it sent, as it does with a branch
  const noted = ["-c", `remote.${remote}.fetch=+${prefix}*:${pushedTo(remote)}*`]
  const args = [...noted, "push", "--quiet", ...expected, remote, ...refspecs]
  return { push: refspecs.length === 0 ? undefined : { remote, args }, flags, unread } satisfies ToPush
})

export interface Brought {
  /** Where it is now. `newer`: what this computer had was older. `apart`: each one has something that the other has not. */
  readonly how: "last" | "newer" | "apart" | "missing"
  readonly ours: string | undefined
  readonly theirs: string | undefined
}

/**
 * Brings the last commit of each open change, of this computer or of the remote. `why`: what kept it from asking the remote.
 * With no network the rest goes on.
 */
export const bringChanges = Effect.fnUntraced(function*(project: string, names: ReadonlyArray<ChangeName>) {
  const git = yield* Git
  const remote = yield* remoteOf(project)
  const why = remote === undefined ? undefined : yield* lookAt(project, remote).pipe(Effect.as(undefined), Effect.catch(({ message }) => Effect.succeed(message.trim().split("\n")[0]!)))
  const bring = Effect.fnUntraced(function*(name: ChangeName) {
    const at = (ref: string) => remote === undefined || why !== undefined ? Effect.succeed(undefined) : git.resolve(project, ref)
    const [ours, theirs] = [yield* git.resolve(project, changeRef(name)), yield* at(`${seenAt(remote!)}${name}`)]
    const is = (how: Brought["how"]): Brought => ({ how, ours, theirs })
    if (theirs === undefined) return is(ours === undefined ? "missing" : "last")
    if (ours === undefined) {
      yield* git.updateRef(project, changeRef(name), theirs, null)
      // Whoever writes here begins from it, so it is as if it had been sent from here
      const noted = `${pushedTo(remote!)}${name}`
      yield* git.updateRef(project, noted, theirs, (yield* git.resolve(project, noted)) ?? null)
      return is("last")
    }
    if (ours === theirs || (yield* git.isAncestor(project, theirs, ours)) || theirs === (yield* at(`${pushedTo(remote!)}${name}`))) return is("last")
    if (!(yield* git.isAncestor(project, ours, theirs))) return is("apart")
    yield* git.updateRef(project, changeRef(name), theirs, ours)
    return is("newer")
  })
  return { remote, why, all: new Map(yield* Effect.forEach(names, (name) => Effect.map(bring(name), (its) => [name, its] as const))) }
})
