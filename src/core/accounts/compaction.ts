import type { Provider } from "../schema/machine/index.ts"

// How long a conversation may be before it is made short. The numbers of the presets were calculated for a provider that
// charges 0.05 to read from the cache and nothing more to write in it. With other prices the
// best length is another one. A turn pays `length * read` in each call and one summary each time that the length is
// reached, so what is over the start grows with the square root of what a summary costs over what reading costs.

/** What a new conversation starts with, and what its role reads again after a summary. */
const starts = 12_000
const readsAgain = 20_000
/** A summary has 3,000 tokens, and writing one costs about five times what reading one does. */
const summary = 15_000

/** Under this a summary can cost more than what it saves. */
const least = 100_000

/** Of a CTO, between two turns, with the cache still warm: the summary costs less, so the limit is lower. */
export const betweenTurns = 80_000
export const leastBetweenTurns = 40_000

const weight = (read: number, write: number) => (write * (starts + readsAgain) + summary) / read
const usual = weight(0.05, 1)

/** How much longer than usual the part over the start may be, in hundredths. 100 also when nobody knows the prices. */
export const stretchOf = ({ read, write }: Provider["cache"]): number =>
  read === null || write === null || read === 0 ? 100 : Math.round(100 * Math.sqrt(weight(read, write) / usual))

const stretched = (tokens: number, stretch: number) => Math.round((starts + (tokens - starts) * stretch / 100) / 10_000) * 10_000

export const compactAt = (tokens: number, stretch: number): number =>
  stretch === 100 ? tokens : Math.max(Math.min(tokens, least), stretched(tokens, stretch))

export const compactBetweenTurnsAt = (stretch: number): number =>
  stretch === 100 ? betweenTurns : Math.max(leastBetweenTurns, stretched(betweenTurns, stretch))
