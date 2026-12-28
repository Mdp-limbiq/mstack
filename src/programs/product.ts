import { Effect, Layer } from "effect"
import { progressLine } from "../core/owner/index.ts"
import { askProduct } from "../core/product/ask.ts"
import { answerProduct } from "../core/product/answer.ts"
import { closeProduct } from "../core/product/close.ts"
import { replyProduct } from "../core/product/reply.ts"
import { program } from "../core/program/contract.ts"
import { product } from "../core/program/contracts/product.ts"
import { Records } from "../core/services/records.ts"
import { roleOfCall } from "../core/stages/work/caller.ts"
import { layerOf } from "../core/stages/work/layer.ts"
import { ownerText } from "../owner-text/index.ts"
import { layerPlatform, layerSystem } from "../platform/layer.ts"

/** What the line of progress reads, over what the roles need. */
const texts = Layer.unwrap(Effect.gen(function*() {
  const { value } = yield* (yield* Records).get("project")
  return ownerText(value.header.owner_language)
}))
const layerOfTalk = Layer.merge(texts, layerPlatform).pipe(Layer.provideMerge(layerOf(layerSystem)))

export default program(product, {
  ask: {
    run: Effect.fnUntraced(function*(given, call) {
      return yield* askProduct(given, yield* roleOfCall(call), call)
    }),
    print: ({ for: its, id, state }) =>
      its === "sheet"
        ? `${id}: ${state}. You are woken when the owner closes the sheet.`
        : state === "asked"
        ? `${id}: asked. You are woken with ${its === "trial" ? "what the owner says of it, and the next milestone goes on meanwhile" : "the answer"}. End your turn if nothing else is yours.`
        : `${id}: it is ${state} already. \`record get product-ask ${id}\` prints it.`
  },
  answer: {
    run: Effect.fnUntraced(function*(given, call) {
      return yield* answerProduct(given, yield* roleOfCall(call), call)
    }),
    print: ({ id, state, to }) => `${id} is ${state}, and ${to} gets it. End your turn.`
  },
  reply: {
    run: (given, call) => replyProduct(given, call, Effect.map(progressLine(), (progress) => ({ id: given.id, progress }))),
    print: ({ id }) => `${id}: the reply is with the product role\n`
  },
  close: {
    run: (given, call) => closeProduct(given, call, Effect.map(progressLine(), (progress) => ({ id: given.id, state: "closed", progress }))),
    print: ({ id, state }) => `${id}: ${state}\n`
  }
}, layerOfTalk)
