/** Numbers that come again with the same seed (mulberry32). What the computer does meanwhile is never the same twice. */
export const makeChance = (seed: number) => {
  let state = seed >>> 0
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = Math.imul(state ^ (state >>> 15), state | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
  return {
    between: (least: number, most: number) => least + next() * (most - least),
    one: <A>(all: ReadonlyArray<A>): A => all[Math.floor(next() * all.length)]!
  }
}
export type Chance = ReturnType<typeof makeChance>
