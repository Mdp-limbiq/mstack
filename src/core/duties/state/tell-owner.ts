import { Effect } from "effect"
import { Address } from "../../schema/address.ts"
import { DatedId } from "../../schema/ids.ts"
import type { Notice } from "../../schema/records/notice.ts"
import { Records } from "../../services/records.ts"
import { Store } from "../../services/store.ts"
import type { ProjectWrites } from "../../services/store.ts"

export interface NewNotice {
  readonly kind: Exclude<Notice["kind"], "milestone">
  /** Its name, between the date and the hour. */
  readonly name: string
  /** When what it tells began. The same name since the same second is the same notice, and later it is another one. */
  readonly since: number
  readonly title: string
  readonly text: string
}

const idOf = ({ name, since }: Pick<NewNotice, "name" | "since">) => {
  const [day, hour] = new Date(since).toISOString().slice(0, 19).split("T")
  return DatedId.make(`${day}-${name}-${hour!.replaceAll(":", "")}`)
}

/**
 * For who tells it with something else: its record is written now, and its message goes in the transaction of the rest. Who
 * is cut between the two finds the record, and says it once all the same.
 */
export const noticeToTell = Effect.fnUntraced(function*({ kind, name, since, text, title }: NewNotice) {
  const records = yield* Records
  const id = idOf({ name, since })
  if ((yield* records.find("notice", id)) === undefined) {
    yield* records.write({
      by: "supervisor",
      message: `Tell the owner: ${name}`,
      records: [{ kind: "notice", id, rev: 0, value: { header: { format: "2.0", rev: 1, kind }, before: `# ${title}\n\n${text}\n`, sections: [] } }]
    })
  }
  return (tx: ProjectWrites) =>
    Effect.gen(function*() {
      if ((yield* tx.row("outbox", { kind: "notice", subject: id })) !== undefined) return false
      yield* tx.send({ kind: "notice", from: "supervisor", to: Address.make("controller"), subject: id, body: { notice: id, kind } })
      return true
    })
})

/** Something that the owner has to know, in the records and in their inbox. False when it was said already. */
export const tellOwner = Effect.fnUntraced(function*(notice: NewNotice) {
  if ((yield* (yield* Records).find("notice", idOf(notice))) !== undefined) return false
  const store = yield* Store
  yield* store.transaction(yield* noticeToTell(notice))
  return true
})
