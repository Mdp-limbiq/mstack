import type { Context as Cordis } from "@deepseek-ai/cordis"
import { expect, it } from "@effect/vitest"
import { untilThereIsAWay } from "./way.ts"

/** `after`: how many looks before the way is there. */
const makeDsh = (id: string, after: number) => {
  const asked = { times: 0 }
  const listProviders = () => ++asked.times > after ? [{ id, name: id }] : [{ id: "another", name: "another" }]
  return { asked, dsh: { llm: { listProviders } } as unknown as Pick<Cordis, "llm"> }
}

it("waits for a way that comes a moment after dsh says that it is ready", async () => {
  const { asked, dsh } = makeDsh("late", 2)
  await untilThereIsAWay(dsh, "late")
  expect(asked.times).toBe(3)
})

it("waits once for one that never comes", async () => {
  const { asked, dsh } = makeDsh("never", Infinity)
  await untilThereIsAWay(dsh, "never", 1)
  const { times } = asked
  await untilThereIsAWay(dsh, "never")
  expect(asked.times).toBe(times)
})
