import { Clock, Effect } from "effect"
import { accountsOfTable, oldAfter, recordsOf } from "../../core/accounts/index.ts"
import { leftNow } from "../../core/accounts/left-now.ts"
import { noticeToTell } from "../../core/duties/state/tell-owner.ts"
import { Place } from "../../core/program/place.ts"
import { readOpened } from "../../core/records/machine-files.ts"
import type { Opened } from "../../core/records/machine-files.ts"
import type { EventData } from "../../core/schema/events.ts"
import { sha256 } from "../../core/schema/hash.ts"
import { ProjectName } from "../../core/schema/ids.ts"
import type { AccountLowRow, AccountWindowRow } from "../../core/schema/tables/index.ts"
import { Records } from "../../core/services/records.ts"
import { MachineStore, Store } from "../../core/services/store.ts"
import { settings } from "../../core/settings.ts"
import { hourOfOwner, textsForOwner } from "./owner.ts"

/** Only the tables of other local projects are needed. A missing project cannot hold up this one. */
const words = Effect.fnUntraced(function*(opened: Opened, here: string, roles: ReadonlyArray<string>, { account, left_percent, resets_at }: EventData["account.low"]) {
  const texts = yield* textsForOwner
  const names = (keys: ReadonlyArray<string>) => [...new Set(keys.map((key) => texts.roles[key.split("/")[0] as keyof typeof texts.roles]))]
  const others = []
  for (const project of yield* (yield* Place).projects) {
    if (project.host !== null || project.name === here) continue
    const record = yield* Effect.scoped(Effect.flatMap(recordsOf(project), (records) => records.get("project"))).pipe(
      Effect.catch(({ message }) => Effect.as(Effect.logWarning(`cannot read the roles of ${project.name}: ${message}`), undefined))
    )
    if (record === undefined) continue
    const its = accountsOfTable(opened, project.name, record.value.header).find((one) => one.account.id === account)
    if (its !== undefined) others.push({ project: project.name, roles: names(its.roles) })
  }
  return texts.accountLow({ account, left: left_percent, until: resets_at === null ? undefined : hourOfOwner(resets_at), roles: names(roles), others })
})

/** The provider may give the hour later. Until then only a full refill shows that it began again. */
const withoutHour = Effect.fnUntraced(function*(project: ProjectName, rows: ReadonlyArray<AccountWindowRow>) {
  const machine = yield* MachineStore
  for (const mark of yield* machine.rows("account_low", { project, resets_at: null })) {
    const row = rows.find(({ account, window }) => account === mark.account && window === mark.window)
    if (row?.used_percent === 0) yield* machine.transaction((tx) => tx.remove("account_low", mark))
    else if (row?.resets_at != null) yield* machine.transaction((tx) => tx.update("account_low", mark, { resets_at: row.resets_at }))
  }
})

/** A change in the percentage alone never starts another window. */
const sameWindow = (mark: AccountLowRow, next: AccountLowRow) =>
  mark.resets_at === null || (Date.parse(mark.resets_at) > Date.parse(next.read_at) && (next.resets_at === null || next.resets_at === mark.resets_at))

/** Keep the name across a restart. The event and the message go together, even if the last machine write was cut. */
const tell = Effect.fnUntraced(function*(opened: Opened, roles: ReadonlyArray<string>, data: EventData["account.low"], next: AccountLowRow) {
  const machine = yield* MachineStore
  const { project, account, window } = next
  const key = { project, account, window }
  const before = yield* machine.row("account_low", key)
  if (before?.sent && sameWindow(before, next)) return
  const mark = yield* machine.transaction((tx) => Effect.gen(function*() {
    const found = yield* tx.row("account_low", key)
    if (found !== undefined && sameWindow(found, next)) return found
    if ((yield* tx.row("account_window", { account, window, read_at: next.read_at, error: null })) === undefined) return
    yield* tx.put("account_low", next)
    return next
  }))
  if (mark === undefined || mark.sent) return
  const name = `low-${account}-${sha256(window).slice(0, 12)}`
  const notice = yield* noticeToTell({ kind: "spending", name, since: Date.parse(mark.read_at), ...yield* words(opened, project, roles, data) })
  yield* (yield* Store).transaction((tx) => Effect.gen(function*() {
    if (yield* notice(tx)) yield* tx.event({ actor: "supervisor", kind: "account.low", subject: account, data })
  }))
  yield* machine.transaction((tx) => tx.update("account_low", mark, { sent: true }))
})

/** The same machine rows change when any supervisor reads a plan or a request adds to a key's month. */
export const tellLow = Effect.gen(function*() {
  const { low_percent } = (yield* settings).accounts
  if (low_percent === 0) return
  const here = yield* (yield* Place).project
  if (here.host !== null) return
  const project = ProjectName.make(here.name)
  const machine = yield* MachineStore
  const now = yield* Clock.currentTimeMillis
  // A failed reading keeps the old numbers for status only. A counted month stays current until it ends.
  const rows = (yield* machine.rows("account_window", { error: null }, { order: ["window"] })).filter(({ read_at, resets_at, source }) =>
    read_at !== null && (source === "counted" || now - Date.parse(read_at) <= oldAfter) && (resets_at === null || Date.parse(resets_at) > now))
  if (rows.length === 0) return
  yield* withoutHour(project, rows)
  const opened = yield* readOpened
  const { header } = (yield* (yield* Records).get("project")).value
  for (const { account: { id: account, monthly_usd }, roles } of accountsOfTable(opened, project, header)) {
    const its = rows.filter((one) => one.account === account).sort((a, b) => (a.minutes ?? Infinity) - (b.minutes ?? Infinity) || 0)
    const { ruling: { window, left_percent, resets_at } } = leftNow(its, monthly_usd)
    // With nothing left it is spent, or at its limit, and the owner is told of that in its own way.
    if (window === null || left_percent === null || left_percent <= 0 || left_percent >= low_percent) continue
    const read_at = its.find((one) => one.window === window)!.read_at!
    yield* tell(opened, roles, { account, window, left_percent, resets_at }, { project, account, window, resets_at, read_at, sent: false })
  }
})
