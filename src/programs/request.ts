import { Effect, Layer } from "effect"
import { layerAccounts, refuseShareThatCannotBeRead } from "../core/accounts/index.ts"
import {
  confirmRequest,
  draftRequest,
  finishRequest,
  judgeRequest,
  limitText,
  progressLine,
  takeRequest,
  withdrawRequest
} from "../core/owner/index.ts"
import { program } from "../core/program/contract.ts"
import { request } from "../core/program/contracts/request.ts"
import { Place } from "../core/program/place.ts"
import type { DatedId } from "../core/schema/ids.ts"
import { layerCredentials } from "../dsh/accounts/store.ts"
import { printedIn } from "../notifier/chat-file.ts"
import { chatFiles } from "../notifier/layers.ts"
import { layerSystem } from "../platform/layer.ts"
import { ownerSide } from "./owner-side/layer.ts"

/** Only for a request with a share of a plan, that is almost never. */
const layerWhatIsLeft = layerAccounts.pipe(Layer.provideMerge(layerCredentials), Layer.provideMerge(layerSystem))

/** The state that it has now, that is another one when the request went on since this was asked first. */
const nowOf = (id: DatedId, state: string) => Effect.map(progressLine(), (progress) => ({ id, state, progress }))
/** The line of progress is in what the program gives, for whoever reads it as data. The chat is not told it: it says it when the owner asks. */
const withState = ({ id, state }: { readonly id: string; readonly state: string }) => `${id}: ${state}\n`

export default program(request, {
  draft: {
    run: ({ id, limit, product, text }, call) =>
      Effect.gen(function*() {
        if (limit?.until_used_percent != null) yield* Effect.provide(refuseShareThatCannotBeRead, layerWhatIsLeft)
        const draft = yield* draftRequest({ id, limit, product, text }, call, (one) =>
          Effect.map(limitText(one.limit), (said) => ({ ...one, limit: said ?? null })))
        const { name } = yield* (yield* Place).project
        yield* printedIn(call.caller, [{ project: name, mark: `request/${draft.id}@${draft.hash}` }]).pipe(Effect.provide(chatFiles))
        return draft
      }),
    print: ({ hash, id, limit, product, text }) =>
      `${id}\n\n${text}\n${limit === null ? "" : `\nLimit: ${limit}\n`}${product === null ? "" : `\nThe owner asks for the product role: «${product}»\n`}\nWhen the owner agrees: mstack request confirm ${id} --text ${hash}\n`
  },
  confirm: {
    run: ({ id, text }, call) => confirmRequest(id, text, call, nowOf(id, "confirmed")),
    print: withState
  },
  withdraw: { run: ({ id }, call) => withdrawRequest(id, call, nowOf(id, "withdrawn")), print: withState },
  accept: {
    run: ({ id, tried }, call) => judgeRequest({ id, tried, holds: true }, call, nowOf(id, "accepted")),
    print: withState
  },
  return: {
    run: ({ id, tried }, call) => judgeRequest({ id, tried, holds: false }, call, nowOf(id, "taken")),
    print: withState
  },
  take: {
    run: ({ id, ...given }, call) => takeRequest(id, given, call),
    print: ({ id, items, state }) => `${id}: ${state}, with ${items.join(", ")}\n`
  },
  done: {
    run: ({ evidence = [], id }, call) => finishRequest(id, evidence, call),
    print: ({ id, state }) => `${id}: ${state}. The controller tries it now\n`
  }
}, Layer.merge(ownerSide, layerSystem))
