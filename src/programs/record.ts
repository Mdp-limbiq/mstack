import { Effect, Layer, Stream } from "effect"
import { record as contract } from "../core/program/contracts/record.ts"
import { program } from "../core/program/index.ts"
import { layerRecords } from "../core/records/index.ts"
import { logDecision } from "../core/records/log.ts"
import { putRecord } from "../core/records/put.ts"
import { getRecord, listRecords } from "../core/records/show.ts"
import { Records } from "../core/services/records.ts"
import { layerSystem } from "../platform/layer.ts"

const stateOf = ({ outcome, state }: Readonly<Record<string, unknown>>) =>
  [state, outcome].find((one) => typeof one === "string")

export default program(contract, {
  get: {
    run: ({ id, kind }) => getRecord(kind, id ?? ""),
    print: ({ text }) => text
  },
  list: {
    run: ({ kind }) => Stream.fromIterableEffect(listRecords(kind)),
    print: ({ header, id, title }) => [id, stateOf(header), title].filter((one) => one !== undefined).join("  ")
  },
  put: {
    run: ({ id, kind, record, rev }, { caller }) => putRecord({ kind, id: id ?? "", rev, text: record, caller }),
    print: ({ id, kind, rev }) => `${[kind, id].filter((one) => one !== "").join(" ")}: rev ${rev}`
  },
  log: {
    run: (given, { caller }) => logDecision(given, caller),
    print: ({ at, subject }) => `${at}  ${subject}`
  },
  check: {
    run: () =>
      Stream.fromIterableEffect(Effect.gen(function*() {
        const problems = yield* (yield* Records).check()
        return problems.map(({ record, refused: { rule, satisfy, says } }) => ({ record, rule, says, satisfy }))
      })),
    print: ({ record, rule, satisfy, says }) => `${record}: ${rule}: ${says}. ${satisfy}`,
    code: () => 1
  }
}, layerRecords.pipe(Layer.provideMerge(layerSystem)))
