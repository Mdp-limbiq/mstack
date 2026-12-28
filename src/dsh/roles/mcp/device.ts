// What the server of the simulator and who makes its device both know.

/** The name of the device of a session, in the environment of its server. */
export const deviceVariable = "MSTACK_DEVICE"

const prefix = "mstack-"
export const deviceOf = (session: string) => `${prefix}${session}`
/** Undefined for one that mstack did not make. */
export const sessionOf = (device: string): string | undefined => device.startsWith(prefix) ? device.slice(prefix.length) : undefined

export interface Device {
  readonly udid: string
  readonly name: string
  readonly state: string
}

/** Of `simctl list devices --json`. */
export const readDevices = (json: string): ReadonlyArray<Device> =>
  Object.values((JSON.parse(json) as { readonly devices: Readonly<Record<string, ReadonlyArray<Device>>> }).devices).flat()
