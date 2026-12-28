import { Effect, Schema } from "effect"
import { Slug } from "../schema/ids.ts"
import { providerNoticeRows } from "../schema/records/provider-notice.ts"
import type { ProviderNotice } from "../schema/records/provider-notice.ts"
import { Records } from "../services/records.ts"
import { eventId } from "./events.ts"
import type { InfraEvent } from "./events.ts"
import { Moment } from "./evidence.ts"
import type { EvidenceFile } from "./evidence.ts"
import { MaybeLink, nameFromOutside, ProviderName, quote, Words } from "./outside.ts"

// What a provider says: a quota that is near, a price that changes, a service that ends.

const Line = Schema.Struct({ at: Moment, provider: ProviderName, kind: Slug.pipe(Schema.check(Schema.isMaxLength(40))), text: Words, link: MaybeLink })

export const noticesFile: EvidenceFile<typeof Line.Type, ProviderNotice> = {
  name: "notices.ndjson",
  one: "a notice of a provider",
  form: `{"at": "<time with its zone>", "provider": "<name>", "kind": "quota", "text": "<500 characters at most>", "link": "https://…"}`,
  line: Line,
  keep: ({ at, kind, link, provider, text }) => ({ at, provider, kind, text: quote(text), link: link ?? "" }),
  written: providerNoticeRows.print
}

export const eventsOfNotices = Effect.map(Effect.flatMap(Records, ({ notices }) => notices), (all) =>
  all.map(({ at, kind, link, provider, text }): InfraEvent => ({
    kind: "provider.notice",
    id: eventId("provider.notice", provider, { at, kind, text, link }),
    subject: nameFromOutside(provider),
    facts: { at, kind, text, link: link === "" ? null : link }
  })))
