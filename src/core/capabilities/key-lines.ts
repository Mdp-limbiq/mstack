// It is read by mstack, and by what puts a key in a server, that is started by itself: src/dsh/roles/mcp/with-key.ts. So
// it loads nothing.

/** In the environment of a server: the file of what it signs in with, that only it can open. The key itself is never there. */
export const keyVariable = "MSTACK_KEY_FILE"

const line = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/

/** One NAME=value in each line. A line that is not is said by its number, because it may be the key itself. */
export const readKeyLines = (text: string): ReadonlyArray<readonly [name: string, value: string]> =>
  text.split("\n").map((one) => one.trim()).filter((one) => one !== "").map((one, at) => {
    const pair = line.exec(one)
    if (pair === null) throw new Error(`line ${at + 1} is not NAME=value`)
    return [pair[1]!, pair[2]!]
  })
