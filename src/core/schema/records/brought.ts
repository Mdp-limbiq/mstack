import { billRows } from "./bill.ts"
import type { Bill } from "./bill.ts"
import { measureRows } from "./measure.ts"
import type { Measure } from "./measure.ts"
import { providerNoticeRows } from "./provider-notice.ts"
import type { ProviderNotice } from "./provider-notice.ts"
import type { RowsFile } from "./rows.ts"

/** All that a job of production brings and that is kept as rows. */
export interface Brought {
  readonly measures: ReadonlyArray<Measure>
  readonly bills: ReadonlyArray<Bill>
  readonly notices: ReadonlyArray<ProviderNotice>
}
export type BroughtName = keyof Brought

export const broughtFiles: { readonly [K in BroughtName]: RowsFile<Brought[K][number]> } = {
  measures: measureRows,
  bills: billRows,
  notices: providerNoticeRows
}
const broughtNames = Object.keys(broughtFiles) as ReadonlyArray<BroughtName>

/** What a write adds to each of the files, without the ones that get nothing. */
export const addedTo = (given: Partial<Brought>): ReadonlyArray<{ readonly path: string; readonly with: (before: string | undefined) => string }> =>
  broughtNames.flatMap((name) => {
    const all = given[name] ?? []
    const file = broughtFiles[name] as RowsFile<unknown>
    return all.length === 0 ? [] : [{ path: file.path, with: (before) => file.with(before, all) }]
  })
