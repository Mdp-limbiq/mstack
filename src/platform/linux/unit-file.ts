import type { ServiceUnit } from "../../core/services/platform.ts"

// The text of a unit of systemd. Its lines are read by different rules: a command and a variable are split in words and
// have quotes; a path goes as it is. In all of them `%` begins a name that systemd fills in.

/** In seconds, before systemd kills what does not end. `supervise` ends dsh first, that has ten for itself. */
export const toEnd = 60

const code = (one: string) => `\\x${one.charCodeAt(0).toString(16).padStart(2, "0")}`

/** One word of a command, or one variable, whatever it has. */
export const quoted = (text: string): string =>
  `"${text.replace(/["\\]/g, "\\$&").replaceAll("%", "%%").replace(/[\x00-\x1f\x7f]/g, code)}"`

/** A path of a line that has no quotes. Undefined when there is no way to write it: a line that ends in it would be two. */
export const plainPath = (path: string): string | undefined =>
  /[\x00-\x1f\x7f]|^\s|[\s\\]$/.test(path) ? undefined : path.replaceAll("%", "%%")

/**
 * `cwd` and `logPath` as `plainPath` gives them.
 *
 * - `:` before the program: what looks like a variable in an argument stays as it is.
 * - What ends with 0 was asked to, so `supervise --stop` stays stopped. systemd takes some signals for a good end too, and
 *   nobody asks with them: `supervise` answers them with 0.
 * - It never gives up, and waits ten seconds between two, as launchd does.
 * - `mixed`: only `supervise` is told to end, and it ends the rest in its order. What is left is killed.
 * - The limit is of everything that the project runs. The kernel ends one program that goes over, and the others go on.
 */
export const unitOf = ({ args, cwd, env, logPath, name, program }: ServiceUnit): string =>
  `[Unit]
Description=mstack, ${name}
StartLimitIntervalSec=0

[Service]
Type=exec
ExecStart=${[`:${program}`, ...args].map(quoted).join(" ")}
WorkingDirectory=${cwd}
${Object.entries(env).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, value]) => `Environment=${quoted(`${key}=${value}`)}\n`).join("")}Restart=on-failure
RestartForceExitStatus=SIGHUP SIGINT SIGTERM SIGPIPE
RestartSec=10
KillMode=mixed
TimeoutStopSec=${toEnd}
MemoryMax=75%
OOMPolicy=continue
StandardOutput=append:${logPath}
StandardError=append:${logPath}

[Install]
WantedBy=default.target
`
