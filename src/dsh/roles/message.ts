import type { Agent } from "@deepseek-ai/dsh-agent"
import { createUserMessage, freezeMessage, MessageId } from "@deepseek-ai/dsh-llm"
import type { UserMessage } from "@deepseek-ai/dsh-llm"
import type { Uuid } from "../../core/schema/ids.ts"
import type { ToSay, WhereItIs } from "../../core/services/host.ts"

declare module "@deepseek-ai/dsh-llm" {
  // dsh gives more rights to a turn that a person started, so what mstack sends never says that it is of the user
  interface MessageSourceMap {
    mstack: {
      kind: "mstack"
      /** What a turn was started or stopped with, that is looked for by its id when that turn is cut. */
      given?: true
    }
  }
}

const contentOf = (text: string) => [{ type: "text" as const, text }]

/** With the id that it has in mstack, or with a new one when it is no message of the bus. */
export const messageOf = (said: string | ToSay): UserMessage =>
  typeof said === "string"
    ? createUserMessage({ content: contentOf(said), source: { kind: "mstack" } })
    : freezeMessage({ id: MessageId(said.id), role: "user", content: contentOf(said.text), source: { kind: "mstack", given: true } })

const waitingIn = ({ inbox }: Agent) => [...inbox.nextStep, ...inbox.nextTurn]

/** Takes out what mstack gave and is still in the inbox of dsh, and gives it. What a tool said there besides stays. */
export const takeBack = (agent: Agent) => {
  const mine = waitingIn(agent).filter(({ source }) => source.kind === "mstack" && source.given === true)
  for (const { id } of mine) agent.inbox.remove(id)
  return new Map(mine.map((one) => [one.id, one]))
}

/**
 * dsh gives a turn one message of `next-turn`, and all the ones of `next-step`: so they go there, and the last one wakes it.
 * One that it has already goes as it is, or there would be two.
 */
export const sayTogether = (agent: Agent, said: ReadonlyArray<string | ToSay>) => {
  const kept = takeBack(agent)
  const all = said.map(messageOf).map((one) => kept.get(one.id) ?? one)
  all.forEach((one, at) => at === all.length - 1 ? agent.steer(one) : agent.inject(one))
}

/** What leaves its inbox is in the conversation only when the step wrote it, so the conversation is what is looked at. */
export const findIn = (agent: Agent, messages: ReadonlyArray<Uuid>): ReadonlyMap<Uuid, WhereItIs> => {
  const waiting = new Set<string>(waitingIn(agent).map(({ id }) => id))
  const heard = new Set<string>(agent.session.deriveMessages().map(({ id }) => id))
  const whereIs = (id: Uuid): WhereItIs | undefined => waiting.has(id) ? "waiting" : heard.has(id) ? "heard" : undefined
  return new Map(messages.flatMap((id) => {
    const its = whereIs(id)
    return its === undefined ? [] : [[id, its] as const]
  }))
}
