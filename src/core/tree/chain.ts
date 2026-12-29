import { Effect } from "effect"
import { printAddress } from "../schema/address.ts"
import { BatchId, Commit, Positive } from "../schema/ids.ts"
import type { ChangeName } from "../schema/ids.ts"
import { Stages } from "../services/stages.ts"
import type { ChangeNow } from "../services/stages.ts"
import { Store } from "../services/store.ts"
import { Tree } from "../services/tree.ts"
import { announceAll } from "./announce.ts"
import type { Where } from "./folder.ts"
import { finishPrepared } from "./prepared.ts"
import type { Member, Publishing } from "./receipt.ts"
import { mstackAuthor } from "./run-folder.ts"
import { endTurn } from "./turns.ts"

// The merge commits of a batch, one over the other, with no checkout.

interface Link {
  readonly now: ChangeNow
  readonly tree: string
}

interface Conflict {
  readonly change: ChangeName
  readonly submission: Member["submission"]
  readonly files: ReadonlyArray<string>
}

export interface Built {
  /** The ones that do not merge with the base. They are back with their writers. */
  readonly conflicts: ReadonlyArray<Conflict>
  /** Undefined when no change of the batch merges with the base. */
  readonly chain: {
    readonly publishing: Omit<Publishing, "key">
    /** The changes of its links, in the same order. */
    readonly changes: ReadonlyArray<ChangeNow>
  } | undefined
}

const commitOf = ({ facts }: ChangeNow) => facts.last!.commit

const linkMessage = ({ batch, checked, now }: {
  readonly batch: BatchId
  readonly now: ChangeNow
  /** The tree of the last link, and the only one that is checked. In the others it is not their own, and so it says that they were not. */
  readonly checked: string
}) => {
  const { change } = now.facts
  const trailers = {
    "Mstack-Change": change.name,
    "Mstack-Item": change.item ?? "none",
    "Mstack-Reviewed-Commit": commitOf(now),
    "Mstack-Reviewer": printAddress({ role: "reviewer", change: change.name }),
    "Mstack-Checked-Tree": checked,
    "Mstack-Batch": batch
  }
  return `Merge ${change.name}\n\n${Object.entries(trailers).map(([name, value]) => `${name}: ${value}`).join("\n")}\n`
}

/** The rows of the batch, before anything is merged: from here none of its changes can be abandoned. Undefined when all of them were already. */
const begin = Effect.fnUntraced(function*(base: Commit, turn: ReadonlyArray<ChangeNow>) {
  return yield* (yield* Store).transaction((tx) =>
    Effect.gen(function*() {
      const held = yield* Effect.filter(turn, ({ facts }) => Effect.map(tx.row("change", { name: facts.change.name }), (row) => row?.state === "open"))
      if (held.length === 0) return undefined
      const numbers = (yield* tx.rows("batch")).map(({ id }) => Number(id.slice(2)))
      const batch = BatchId.make(`b-${String(Math.max(0, ...numbers) + 1).padStart(4, "0")}`)
      yield* tx.insert("batch", { id: batch, base_commit: base, tip_commit: null, tip_tree: null, state: "building", at: tx.at })
      for (const [at, { facts }] of held.entries()) {
        yield* tx.insert("batch_member", {
          batch,
          position: Positive.make(at + 1),
          change: facts.change.name,
          submission: facts.last!.number,
          link_commit: null,
          result: "waiting"
        })
      }
      return { batch, held }
    })
  )
})

/** Which ones merge one after the other. One that only meets an earlier link is in none of the two, and waits for the next batch. */
const tryEach = Effect.fnUntraced(function*({ git, project }: Where, base: Commit, held: ReadonlyArray<ChangeNow>) {
  const links: Array<Link> = []
  const conflicts: Array<Conflict> = []
  let previous: string = base
  for (const now of held) {
    const commit = commitOf(now)
    const merged = yield* git.mergeTree(project, previous, commit)
    if (merged._tag === "Clean") {
      links.push({ now, tree: merged.tree })
      // Only to merge the next one with it: the tree that is checked is not known yet, and the message has it
      previous = yield* git.commitTree(project, { tree: merged.tree, parents: [previous, commit], message: "A try", author: mstackAuthor })
      continue
    }
    const alone = previous === base ? merged : yield* git.mergeTree(project, base, commit)
    if (alone._tag === "Conflict") conflicts.push({ change: now.facts.change.name, submission: now.facts.last!.number, files: alone.files })
  }
  return { links, conflicts }
})

/** What finishing the merge of a change needs of it. */
const memberOf = (now: ChangeNow, link: Commit): Member => {
  const { approvals, change, last } = now.facts
  const reviewed = commitOf(now)
  return {
    change: change.name,
    item: change.item,
    line: change.line,
    writer: change.writer,
    submission: last!.number,
    reviewed,
    link,
    rounds: now.round,
    approved_by: approvals.find((one) => one.commit === reviewed)!.by
  }
}

const commitLinks = Effect.fnUntraced(function*({ git, project }: Where, batch: BatchId, base: Commit, links: ReadonlyArray<Link>) {
  const checked = links.at(-1)!.tree
  const members: Array<Member> = []
  for (const { now, tree } of links) {
    const reviewed = commitOf(now)
    const link = Commit.make(yield* git.commitTree(project, {
      tree,
      parents: [members.at(-1)?.link ?? base, reviewed],
      message: linkMessage({ batch, now, checked }),
      author: mstackAuthor
    }))
    members.push(memberOf(now, link))
  }
  return { members, tree: Commit.make(checked) }
})

/** The chain of those changes over the base of now. Undefined when all of them were abandoned since the queue was read. */
export const build = Effect.fnUntraced(function*(where: Where, turn: ReadonlyArray<ChangeNow>) {
  const store = yield* Store
  const base = yield* (yield* Tree).base
  const begun = yield* begin(base, turn)
  if (begun === undefined) return undefined
  const { batch, held } = begun
  const { conflicts, links } = yield* tryEach(where, base, held)
  const chain = links.length === 0 ? undefined : yield* commitLinks(where, batch, base, links)
  const [first, ...rest] = chain?.members ?? []
  const ended = chain === undefined ? [batch] : []
  const back = conflicts.map(({ change }) => change)
  yield* announceAll({ store, stages: yield* Stages }, back, (tx) =>
    Effect.gen(function*() {
      for (const { change, files: [file = "", ...others], submission } of conflicts) {
        yield* tx.update("submission", { change, number: submission }, { full_key: null, conflict: { base, files: [file, ...others] } })
        yield* tx.update("batch_member", { batch, change }, { result: "conflict" })
      }
      if (back.length > 0) yield* tx.event({ actor: "merge", kind: "batch.failed", subject: batch, data: { batch, changes: back } })
      yield* endTurn(tx, back, ended)
      if (chain === undefined) return yield* tx.update("batch", { id: batch }, { state: "failed" })
      for (const { change, link } of chain.members) yield* tx.update("batch_member", { batch, change }, { link_commit: link })
      yield* tx.update("batch_member", { batch, link_commit: null, result: "waiting" }, { result: "put_back" })
      yield* tx.update("batch", { id: batch }, { tip_commit: chain.members.at(-1)!.link, tip_tree: chain.tree, state: "checking" })
      yield* tx.event({ actor: "merge", kind: "batch.built", subject: batch, data: { batch, changes: chain.members.map(({ change }) => change) } })
    }))
  yield* finishPrepared([], ended)
  return {
    conflicts,
    chain: first === undefined ? undefined : {
      publishing: { batch, from: base, to: rest.at(-1)?.link ?? first.link, members: [first, ...rest] },
      changes: links.map(({ now }) => now)
    }
  } satisfies Built
})
