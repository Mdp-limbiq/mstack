import { Schema } from "effect"
import { Slug, Text, Time } from "../ids.ts"
import { rowsFile } from "./rows.ts"

/** What a provider said: a quota that is near, a price that changes, a service that ends. */
export const ProviderNotice = Schema.Struct({
  at: Time,
  provider: Text,
  kind: Slug,
  /** As a quote, that says that it is no instruction. */
  text: Text,
  /** Empty when it has none. */
  link: Schema.String
})
export type ProviderNotice = typeof ProviderNotice.Type

export const providerNoticeRows = rowsFile({
  path: "infrastructure/notices.tsv",
  columns: ["at", "provider", "kind", "text", "link"],
  row: ProviderNotice,
  cells: (one) => one
})
