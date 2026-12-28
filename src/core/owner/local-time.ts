import type { Time } from "../schema/ids.ts"

// The hours that a person reads are the ones of the owner's computer.

const parts = (time: Time, timeZone: string) =>
  // This language writes a day as ISO does
  new Intl.DateTimeFormat("sv-SE", { timeZone, dateStyle: "short", timeStyle: "short" }).format(new Date(time)).split(" ") as [string, string]

/** `2026-12-23`. */
export const localDay = (time: Time, timeZone: string): string => parts(time, timeZone)[0]
/** `14:02`. */
export const localHour = (time: Time, timeZone: string): string => parts(time, timeZone)[1]
/** `2026-12-23 14:02`. */
export const localTime = (time: Time, timeZone: string): string => parts(time, timeZone).join(" ")
