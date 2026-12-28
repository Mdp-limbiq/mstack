import { hookEntries } from "../../notifier/hook-files.ts"
import { add, takeOut } from "./json-text.ts"

// The three entries of mstack in the `hooks.json` of Codex, that may be of the owner and have others.

interface Handler {
  readonly command?: unknown
}
interface Group {
  readonly hooks?: ReadonlyArray<Handler>
}
export interface HooksFile {
  readonly hooks?: Readonly<Record<string, ReadonlyArray<Group>>>
}

const wanted = Object.entries(hookEntries("codex")).map(([event, [group]]) => ({ event, group: group! }))

const isOurs = ({ command }: Handler) => typeof command === "string" && /\bmstack"? hook (start|prompt|stop) --tool codex\b/.test(command)
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** What is wrong with the form of the file, or undefined. Nothing is written over what nobody understands. */
export const whyNotHooks = (text: string): string | undefined => {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return "it is not JSON"
  }
  const isObject = (one: unknown): one is Readonly<Record<string, unknown>> => typeof one === "object" && one !== null && !Array.isArray(one)
  if (!isObject(value)) return "it is not an object"
  const { hooks } = value
  if (hooks === undefined) return undefined
  if (!isObject(hooks)) return "its `hooks` is not an object"
  const lists = Object.entries(hooks).filter(([, one]) => !Array.isArray(one) || one.some((group) => !isObject(group) || (group["hooks"] !== undefined && !Array.isArray(group["hooks"]))))
  return lists.length === 0 ? undefined : `its \`hooks.${lists[0]![0]}\` is not a list of groups`
}

const parse = (text: string) => JSON.parse(text) as HooksFile

/** The three are there, each once and as mstack wants them. */
export const hasOurs = (text: string): boolean => {
  const { hooks = {} } = parse(text)
  const ours = Object.entries(hooks).flatMap(([event, groups]) =>
    groups.filter((group) => group.hooks?.some(isOurs)).map((group) => ({ event, group })))
  return ours.length === wanted.length && wanted.every((one) => ours.some((other) => same(one, other)))
}

/** `before` is the file before mstack: an empty list that was there stays, and one that mstack left empty goes. */
export const withoutOurs = (text: string, before: string | null = text): string => {
  const kept = before === null ? undefined : parse(before)
  let now = text
  for (const [event, groups] of Object.entries(parse(text).hooks ?? {})) {
    let left = groups.length
    for (const [at, group] of [...groups.entries()].reverse()) {
      const handlers = group.hooks ?? []
      if (!handlers.some(isOurs)) continue
      if (handlers.every(isOurs)) {
        now = takeOut(now, ["hooks", event, at])
        left--
        continue
      }
      for (const [place, handler] of [...handlers.entries()].reverse()) if (isOurs(handler)) now = takeOut(now, ["hooks", event, at, "hooks", place])
    }
    if (left === 0 && groups.length > 0 && kept?.hooks?.[event] === undefined) now = takeOut(now, ["hooks", event])
  }
  const isEmpty = now !== text && Object.keys(parse(now).hooks ?? {}).length === 0
  return isEmpty && kept?.hooks === undefined ? takeOut(now, ["hooks"]) : now
}

/** After the ones that are there, in the order of mstack. */
export const withOurs = (text: string): string => {
  let now = withoutOurs(text)
  if (parse(now).hooks === undefined) now = add(now, [], {}, "hooks")
  for (const { event, group } of wanted) {
    now = parse(now).hooks?.[event] === undefined ? add(now, ["hooks"], [group], event) : add(now, ["hooks", event], group)
  }
  return now
}
