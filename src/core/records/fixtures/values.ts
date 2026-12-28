import { Result } from "effect"
import { readRecord } from "../../schema/records/index.ts"
import type { RecordKindName } from "../../schema/records/index.ts"
import type { ValueOf } from "../../services/records.ts"
import { anyKind } from "../kinds.ts"
import { printYaml } from "../../schema/codec.ts"

// Records of a project of invoices, to write in tests.

type Header = Readonly<Record<string, unknown>>

const page = (header: Header, body: string) => `---\n${printYaml(header)}---\n${body}`

export const itemText = (id: string, header: Header = {}, title = "The dates come out wrong") =>
  page({
    format: "2.0",
    rev: 1,
    id,
    line: "all",
    milestone: "m1",
    priority: 10,
    state: "open",
    request: "upkeep",
    after: [],
    blocked_by: null,
    serves: "The owner sends invoices with their date",
    opens: "cto",
    ...header
  }, `# ${title}\n`)

export const requestText = (header: Header = {}) =>
  page({
    format: "2.0",
    rev: 1,
    state: "confirmed",
    items: [],
    limit: null,
    limit_draft: null,
    evidence: null,
    tried: null,
    ...header
  }, "# Las fechas\n\n## Pedido\nQue cada factura salga con su fecha\n")

export const changeText = (name: string, header: Header = {}) =>
  page({
    format: "2.0",
    rev: 1,
    name,
    item: "WEB-001",
    line: "all",
    kind: "fix",
    replaces: null,
    goal: "Every invoice has its date",
    left_out: "Its style",
    proof: "The test of dates passes",
    touches: ["src/dates.txt"],
    after: [],
    architecture: null,
    no_architecture: null,
    opened: { at: "2026-12-23T12:00:00.000Z", by: "general-cto", base: "1a2b3c4d" },
    outcome: "open",
    ...header
  }, "# Dates\n\n## Reports\n\n## Reviews\n")

export const decisionText = (header: Header = {}, title = "¿Cómo se guarda la fecha?") =>
  page({
    format: "2.0",
    rev: 1,
    kind: "method",
    state: "answered",
    asked_by: "general-cto",
    blocks: [],
    options: [
      { key: "A", text: "Sí", cost: "nada", recommended: true },
      { key: "B", text: "No", cost: "nada" }
    ],
    answer: { key: "A", at: "2026-12-23T12:00:00.000Z", words: "la A" },
    ...header
  }, `# ${title}\n\n## Caso\nUna factura del 3 de marzo\n`)

export const rulesText = (header: Header = {}) => printYaml({ format: "2.0", rev: 1, rules: [], exceptions: [], ...header })

/** A record as a program would have it. */
export const valueOf = <K extends RecordKindName>(kind: K, text: string): ValueOf<K> =>
  Result.getOrThrow(readRecord(anyKind(kind), text)) as unknown as ValueOf<K>
