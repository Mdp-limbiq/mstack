import { Effect } from "effect"
import { architectureQuestion } from "../core/architectures/owner.ts"
import { askOwner as ask } from "../core/owner/index.ts"
import { program } from "../core/program/contract.ts"
import { askOwner } from "../core/program/contracts/ask-owner.ts"
import { teamSide } from "./owner-side/layer.ts"

export default program(askOwner, {
  only: {
    run: Effect.fnUntraced(function*(given, call) {
      if (given.architecture !== undefined) return yield* ask({ ...yield* architectureQuestion(given.architecture), ...(given.replaces === undefined ? {} : { replaces: given.replaces }) }, call)
      return yield* ask({ ...given, kind: given.kind!, question: given.question!, options: given.options! }, call)
    }),
    print: ({ answered, id }) =>
      answered === undefined
        ? `${id}: asked. The answer comes as a message, and what does not wait for it goes on\n`
        : `${id}: the owner answered it before: ${answered}. Nothing was asked. If the owner changes it, ask with \`replaces: ${id}\`\n`
  }
}, teamSide)
