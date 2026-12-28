import type { Effect } from "effect"
import type { cutTheNetwork } from "./two-computers.ts"

type Result = Effect.Success<ReturnType<typeof cutTheNetwork>>

const same = (one: unknown, other: unknown) => JSON.stringify(one) === JSON.stringify(other)
const isOnce = (all: ReadonlyArray<unknown>) => new Set(all).size === all.length

/** What has to hold once the network is back, looked at in the tables and the records of the two computers. */
export const nothingLost = (its: Result): ReadonlyArray<readonly [what: string, holds: boolean, saw: unknown]> => {
  const { answered, calls, decision, inbox, kept, left, merged, now, old, pending, requests, said, starts, toCto, told, unexpected, wakes } = its
  const ids = pending.map(({ request_id }) => request_id)
  const ran = ids.map((id) => calls.filter(({ request_id }) => request_id === id))
  const at = ran.flatMap(([one]) => one === undefined ? [] : [one.at])
  return [
    ["each command that was given with no connection said that it was kept", kept.length === 5 && kept.every((text) => text.startsWith("kept, not sent yet: ")), kept],
    ["the last status was shown as old, with how many wait", /^without connection since \d\d:\d\d\n4 commands are kept, not sent yet\nOLD, as it was at \d\d:\d\d:\n/.test(old), old],
    ["they were kept once each, in the order of the owner", same(pending.map(({ program }) => program), ["answer", "send", "request", "answer"]) && isOnce(ids), pending],
    ["each one got to the server and ran once, in that order", ran.every((rows) => rows.length === 1) && same(at, [...at].sort()), calls],
    ["the last one was refused, and the others were done", same(ran.map(([one]) => one?.exit_code), [0, 0, 0, 1]), ran],
    // Whoever is killed while it writes a file leaves the half of it, that has no name yet
    ["nothing is left to send", left.pending.length === 0 && left.kept.every((name) => name.startsWith(".")), left],
    ["the decision has one answer, that is the first one", answered.length === 1 && decision.includes("La que recomiendas.") && !decision.includes("Mejor con palabras."), decision],
    ["the general CTO got each thing of the owner once", same(toCto.map(({ kind }) => kind).sort(), ["decision.answered", "product.closed", "question", "request.confirmed"]), toCto],
    ["there are two requests, and not one for each time that it was written", requests.length === 2, requests],
    ["the work of the team entered the base once, with nobody of the owner's side", merged === "Merge all-001", merged],
    ["every thing of the server that wakes the chat got here, once", wakes.wanted.length >= 4 && wakes.wanted.every(({ seq }) => wakes.arrived.includes(seq)) && isOnce(wakes.arrived), wakes],
    ["the chat read all that it was woken for", wakes.waiting === 0, wakes],
    ["the chat was told once of the decision, and once of what the server refused", told.decision.length === 1 && told.refused.length === 1, told],
    ["the chat was told that the request is done, and the second one waits for the owner", same(inbox.map((one) => one.class).sort(), ["request-done", "request-draft"]), inbox],
    ["the status is of now again", !now.includes("without connection") && now.includes("waits for the controller to try it"), now],
    ["the notifier was killed while it was cut and while it was sending", starts >= 4, { starts, said }],
    ["the model was asked for nothing else", unexpected.length === 0, unexpected]
  ]
}
