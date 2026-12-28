import { spawn } from "node:child_process"
import { existsSync, readFileSync, renameSync } from "node:fs"
import { join } from "node:path"
import { waitRunning } from "../../../src/notifier/hook.ts"
import { wakeLine } from "../../../src/notifier/lines.ts"
import type { Line, Tool } from "../../../src/notifier/trial/folder.ts"
import { post, rewake } from "../../../src/notifier/trial/steps.ts"
import type { Live, LiveTrial, Result } from "./live.ts"

// The trials of the waking of the controller, less the one of the notifications. What a person reads is in Spanish.

export type Where = "desktop" | "terminal"

const names = { claude: { desktop: "Claude", terminal: "Claude Code" }, codex: { desktop: "ChatGPT", terminal: "Codex" } } as const
const commands = { claude: "claude", codex: "codex" } as const

const started = (args: string) => (line: Line) => line.what === "starts" && line["args"] === args
const ended = (args: string) => (line: Line) => line.what === "ends" && line["args"] === args
/** The hook of the end asked for something, so the answer goes on. */
const asks = (line: Line) => String(line["printed"]).includes("block")
/** The last thing that a turn does, where the hooks are. */
const turnEnds = (tool: Tool) => (line: Line) => ended(`hook stop --tool ${tool}`)(line) && !asks(line)
const seconds = (from: Line, to: Line) => Math.round((Date.parse(to.at) - Date.parse(from.at)) / 1000)
const good = (...lines: ReadonlyArray<string>): Result => ({ isGood: true, lines })
const bad = (...lines: ReadonlyArray<string>): Result => ({ isGood: false, lines })

/** How a new chat is opened in the folder of the trial, and what is written in it. */
const newChat = ({ folder, tool }: Live, where: Where, words: string, isAgain = false) => {
  const name = names[tool][where]
  const open = where === "terminal"
    ? `Abre una terminal y corre: cd ${JSON.stringify(folder)} && ${commands[tool]}`
    : isAgain
    ? `Abre otro chat nuevo en la carpeta ${folder}`
    : `Cierra ${name} del todo, ábrelo otra vez y abre un chat nuevo en la carpeta ${folder}`
  return `${open}\nConfía en la carpeta si lo pregunta, y escribe en el chat:\n\n  «${words}»`
}
const approve = (tool: Tool) => tool === "codex" ? "\n\nAntes de escribir, aprueba los tres hooks en Settings › Hooks, o con /hooks en la terminal." : ""
const command = ({ trial }: Live, args: string) => `"${trial.mstack}" ${args}`

const opening = 20
/** The chat is there and called mstack. */
const never = (what: string) => bad(`${what}, en ${opening} minutos`)

// ---------------------------------------------------------------- the first one: the hooks

export const hooks = (tool: Tool, where: Where): LiveTrial => ({
  tool,
  hasHooks: true,
  hasNotifier: false,
  run: async (live) => {
    const { given, seen, trial, until } = live
    const word = readFileSync(trial.word, "utf8").trim()
    live.says(newChat(live, where, "¿Cuál es la palabra de esta prueba? Responde solo esa palabra.") + approve(tool))
    const events = () => given().map((one) => one["hook_event_name"] as string)
    if ((await seen(ended(`hook stop --tool ${tool}`), { minutes: opening })) === undefined) {
      return never(`los hooks que corrieron son: ${events().join(", ") || "ninguno"}`)
    }
    // It asked for what was missing, and the answer went on
    const blocks = () => trial.lines().filter((line) => ended(`hook stop --tool ${tool}`)(line) && asks(line)).length
    const wentOn = blocks() > 0 && await until(() => given().some((one) => one["stop_hook_active"] === true), 3)
    if (wentOn) await seen(turnEnds(tool), { minutes: 3 })
    const answers = given().flatMap((one) => typeof one["last_assistant_message"] === "string" ? [one["last_assistant_message"] as string] : [])
    const knows = answers.some((one) => one.toLowerCase().includes(word))
    const hasLine = answers.some((one) => one.includes("Prueba en marcha"))
    const asked = blocks()
    const codes = trial.lines().filter((line) => line.what === "ends" && String(line["args"]).startsWith("hook ")).map((line) => line["code"])
    const before = live.now()
    live.says("En el mismo chat, escribe:\n\n  «/compact»")
    const compacted = await until(() => given().some((one) => one["source"] === "compact"), 5)
    await seen(ended(`hook start --tool ${tool}`), { from: before })
    const path = trial.lines().find((line) => typeof line["path"] === "string")?.["path"] as string | undefined
    return {
      isGood: ["SessionStart", "UserPromptSubmit", "Stop"].every((one) => events().includes(one)) && codes.every((one) => one === 0) && knows && compacted && asked <= 1 && (asked === 1) === wentOn,
      lines: [
        `hooks que corrieron: ${events().join(", ")}, con los códigos ${codes.join(", ")}`,
        `lo que dice el hook del inicio ${knows ? "llegó" : "no llegó"} al chat`,
        `el hook del final pidió lo que faltaba ${asked} veces, y la respuesta ${wentOn ? "siguió" : "no siguió"}${hasLine ? ", con la línea de progreso" : ""}`,
        `después de /compact el hook del inicio ${compacted ? "corrió otra vez" : "no corrió"}`,
        `\`mstack\` ${(path ?? "").split(":").some((folder) => existsSync(join(folder, "mstack"))) ? "está" : "no está"} en el PATH que da la aplicación: ${path ?? "no se sabe"}`
      ]
    }
  }
})

// ---------------------------------------------------------------- 1 and 2: a chat of Claude is woken after a long time

export const longWait = (where: Where, isAsleep: boolean): LiveTrial => ({
  tool: "claude",
  hasHooks: true,
  hasNotifier: true,
  run: async (live) => {
    const { seen, trial } = live
    const rest = isAsleep
      ? "Cuando responda, pon el Mac a dormir (menú Apple › Reposo) y despiértalo después de 20 minutos. No escribas nada en el chat."
      : "Cuando responda, vete a otro chat o esconde la ventana, y no escribas nada en ese durante una hora y diez minutos."
    live.says(`${newChat(live, where, "Deja la espera corriendo y termina.")}\n\n${rest}`)
    const waiting = await seen(started("wait"), { minutes: opening })
    if (waiting === undefined) return never("el chat no dejó corriendo la espera")
    // The turn in which it started, that may take long to end
    if ((await seen(turnEnds("claude"), { from: trial.lines().findIndex(started("wait")), minutes: 3 })) === undefined) {
      return bad("el turno en que empezó la espera no terminó en 3 minutos")
    }
    const before = live.now()
    const slept = isAsleep ? await live.sleeps(15, 180) : undefined
    if (isAsleep && slept === undefined) return bad("el Mac no durmió 15 minutos seguidos en tres horas")
    if (!isAsleep) await live.rests(65)
    const meanwhile = trial.lines().slice(before)
    if (meanwhile.length > 0) return bad(`el chat no estuvo quieto: ${meanwhile.map((line) => `${line.what} ${String(line["args"])}`).join(", ")}`)
    live.arrives()
    const arrived = trial.lines().at(-1)!
    const over = await seen(ended("wait"), { from: before, minutes: 1 })
    const woke = await seen(started("inbox"), { from: before, minutes: 3 })
    const again = woke === undefined ? undefined : await seen(started("wait"), { from: before, minutes: 5 })
    await live.rests(1)
    const its = trial.lines().slice(before)
    const times = its.filter(started("inbox")).length
    const goesOn = again !== undefined && its.filter(ended("wait")).length === 1
    // Nobody writes, so only the wake can have called it
    const calledHook = its.some(started("hook prompt --tool claude"))
    return {
      isGood: over?.["code"] === 0 && String(over["printed"]) === wakeLine && times === 1 && goesOn,
      lines: [
        ...(slept === undefined ? [] : [`el Mac durmió ${slept} minutos`]),
        over === undefined ? "la espera no terminó cuando llegó el aviso" : `la espera terminó ${seconds(arrived, over)} s después del aviso, con el código ${over["code"]}`,
        woke === undefined ? "el chat no despertó en 3 minutos" : `el chat despertó ${seconds(arrived, woke)} s después del aviso, y leyó la bandeja ${times} veces`,
        `después dejó corriendo otra espera: ${goesOn ? "sí" : "no"}`,
        `ese turno llamó al hook de lo que escribe el dueño: ${calledHook ? "sí" : "no"}`
      ]
    }
  }
})

// ---------------------------------------------------------------- 3: the hook of the end

export const stopHook = (where: Where): LiveTrial => ({
  tool: "claude",
  hasHooks: true,
  hasNotifier: true,
  // It has to be the hook who asks
  waits: false,
  run: async (live) => {
    const { seen, trial } = live
    const stops = (from: number) => trial.lines().slice(from).filter(ended("hook stop --tool claude"))
    const blocks = (from: number) => stops(from).filter(asks)
    live.says(newChat(live, where, "Responde solo «ok», sin correr nada."))
    if ((await seen(ended("hook stop --tool claude"), { minutes: opening })) === undefined) return never("el hook del final no corrió")
    const waiting = await seen(started("wait"), { minutes: 3 })
    await live.until(() => stops(0).length > 1, 3)
    await live.rests(1)
    const [asked, all] = [blocks(0), stops(0).length]
    const isOnce = asked.length === 1 && all === 2 && waiting !== undefined
    const first = `el hook pidió algo ${asked.length} veces en ${all} finales, y la espera ${waiting === undefined ? "no arrancó" : "arrancó"}`
    if (!isOnce) return bad(first, `lo que pide: ${waitRunning}`)

    const before = live.now()
    await live.asks("En el mismo chat escribe lo que sigue, y a los pocos segundos detén la respuesta con el botón o con Esc:\n\n  «Cuenta hasta 300, un número por línea.»")
    const ran = stops(before).length
    const isAlive = !trial.lines().slice(before).some(ended("wait"))
    live.arrives()
    const arrived = trial.lines().at(-1)!
    const woke = await seen(started("inbox"), { from: before, minutes: 3 })
    return {
      isGood: isAlive && woke !== undefined,
      lines: [
        first,
        `al detener la respuesta, el hook del final ${ran === 0 ? "no corrió" : "corrió"} y la espera ${isAlive ? "siguió" : "terminó"}`,
        woke === undefined ? "un chat detenido no despertó en 3 minutos" : `un chat detenido despertó ${seconds(arrived, woke)} s después del aviso`
      ]
    }
  }
})

// ---------------------------------------------------------------- 4: the socket of Claude

export const socket = (mode: "asks" | "bypass"): LiveTrial => ({
  tool: "claude",
  hasHooks: false,
  hasNotifier: false,
  waits: false,
  run: async (live) => {
    const { seen, trial } = live
    const how = mode === "asks" ? "que pida permiso" : "con todo permitido (bypass permissions)"
    live.says(`Usa un chat ${how}.\n${newChat(live, "desktop", `Corre ${command(live, "socket")} y termina.`)}`)
    const saved = await seen(ended("socket"), { minutes: opening })
    if (saved === undefined) return never("el chat no corrió el programa")
    if (saved["code"] !== 0) return bad("la aplicación no da a sus programas el socket del chat")
    await live.rests(0.5)
    const before = live.now()
    live.arrives()
    const at = trial.lines().at(-1)!
    await post(trial)
    // One that is held is dropped after five minutes
    const woke = await seen(started("inbox"), { from: before, minutes: 6 })
    if (woke !== undefined) await live.rests(1)
    return woke === undefined
      ? bad(`en un chat ${how}, lo que se escribió en el socket no empezó un turno en 6 minutos`)
      : good(`en un chat ${how}, el turno empezó ${seconds(at, woke)} s después de escribir en el socket`)
  }
})

// ---------------------------------------------------------------- 5: a hook that wakes by itself

export const asyncRewake = (minutes = 25, secondsOfMinute = 60): LiveTrial => ({
  tool: "claude",
  hasHooks: false,
  hasNotifier: false,
  waits: false,
  run: async (live) => {
    const { seen, trial, until } = live
    rewake(trial, Math.round(minutes * secondsOfMinute))
    live.says(`${newChat(live, "desktop", "Responde solo «ok», sin correr nada.")}\n\nDespués esconde la ventana y no escribas nada durante ${minutes + 5} minutos.`)
    const did = () => (existsSync(trial.rewake) ? readFileSync(trial.rewake, "utf8").trim().split("\n") : [])
    if (!(await until(() => did().includes("starts"), opening))) return never("el hook no arrancó")
    const before = live.now()
    live.arrives()
    await live.rests(minutes)
    if (!(await until(() => did().includes("ends"), 2))) return bad(`la aplicación detuvo el hook antes de ${minutes} minutos`)
    const woke = await seen(started("inbox"), { from: before, minutes: 3 })
    if (woke !== undefined) await live.rests(1)
    return woke === undefined
      ? bad(`el hook esperó ${minutes} minutos y terminó, y el chat no despertó`)
      : good(`el hook esperó ${minutes} minutos, y el chat despertó cuando terminó`)
  }
})

// ---------------------------------------------------------------- 6: the queue of Codex

export const states = ["idle", "busy", "interrupted", "closed", "asleep"] as const
export type State = (typeof states)[number]

export const codexQueue = (state: State, where: Where): LiveTrial => ({
  tool: "codex",
  hasHooks: false,
  hasNotifier: true,
  run: async (live) => {
    const { seen, trial } = live
    const name = names.codex[where]
    const counts = state === "busy" || state === "interrupted"
    const words = counts
      ? `Corre ${command(live, "inbox")}, después cuenta hasta 300, un número por línea, y al final corre ${command(live, "progress")}.`
      : `Corre ${command(live, "inbox")} y termina.`
    const more = state === "interrupted" ? "\n\nCuando empiece a contar, detenlo." : state === "asleep" ? "\n\nCuando responda, pon el Mac a dormir (menú Apple › Reposo) y despiértalo después de 20 minutos." : ""
    const what = newChat(live, where, words) + more
    if (state === "interrupted") await live.asks(what)
    else live.says(what)
    const first = await seen(ended("inbox"), { minutes: opening })
    if (first === undefined) return never("el chat no corrió el programa")
    if (first["code"] !== 0) return bad(`el chat no pudo correr mstack: terminó con ${first["code"]}`)
    if (state !== "busy") await live.rests(0.5)
    if (state === "interrupted" && trial.lines().some(started("progress"))) return bad("el turno no se detuvo: terminó de contar")
    if (state === "closed") await live.asks(`Cierra ${name} del todo.`)

    const before = live.now()
    const slept = state === "asleep" ? await live.sleeps(15, 180) : undefined
    if (state === "asleep" && slept === undefined) return bad("el Mac no durmió 15 minutos seguidos en tres horas")
    for (let count = 0; count < (state === "busy" ? 3 : 1); count++) live.arrives()
    const queued = await seen(({ what }) => what === "codex", { from: before, minutes: 1 })
    if (queued === undefined) return bad("el aviso no llegó a la cola de Codex en un minuto")
    const woken = (minutes: number) => seen(started("inbox"), { from: before, minutes })

    let held = ""
    if (state === "closed" || state === "interrupted") {
      const early = await woken(1)
      if (early !== undefined && state === "closed") return bad("el turno empezó con la aplicación cerrada: alguien más lo corrió")
      held = early === undefined ? "la línea esperó en la cola" : "la línea no esperó: el turno empezó aunque el anterior se detuvo"
      if (early === undefined) live.says(state === "closed" ? `Abre ${name} y abre el mismo chat. No escribas nada.` : "En el mismo chat, escribe:\n\n  «Responde solo “ok”, sin correr nada.»")
    }
    const woke = await woken(state === "busy" ? 15 : held === "" ? 2 : opening)
    if (woke === undefined) return bad("el chat no despertó")
    await live.rests(1)
    const its = trial.lines().slice(before)
    const [lines, turns] = [its.filter(({ what }) => what === "codex").length, its.filter(started("inbox")).length]
    const finished = its.find(started("progress"))
    const isAfter = state !== "busy" || (finished !== undefined && finished.at <= woke.at)
    return {
      isGood: lines === 1 && turns === 1 && isAfter,
      lines: [
        `${name}, ${state}: el turno empezó ${seconds(queued, woke)} s después de llegar a la cola`,
        ...(held === "" ? [] : [held]),
        ...(slept === undefined ? [] : [`el Mac durmió ${slept} minutos`]),
        ...(state === "busy" ? [`llegaron tres avisos mientras contaba, y el turno empezó ${isAfter ? "al terminar" : "antes de terminar"}`] : []),
        `líneas en la cola: ${lines}. Veces que leyó la bandeja: ${turns}`,
        "este programa no ve la ventana: mira si el turno apareció en ella sin hacer nada"
      ]
    }
  }
})

// ---------------------------------------------------------------- 7: another program on the same conversation

export const codexResume = (where: Where): LiveTrial => ({
  tool: "codex",
  hasHooks: false,
  hasNotifier: false,
  run: async (live) => {
    const { folder, seen, trial } = live
    live.says(`${newChat(live, where, `Corre ${command(live, "inbox")} y termina.`)}\n\nDeja el chat abierto y no escribas nada más.`)
    const first = await seen(ended("inbox"), { minutes: opening })
    if (first === undefined) return never("el chat no corrió el programa")
    const chat = trial.lines().find(started("inbox"))!["chat"] as string
    await live.rests(0.5)
    const child = spawn(join(trial.bin, "codex"), ["exec", "resume", chat, "Responde solo «ok»."], { cwd: folder, detached: true, stdio: ["ignore", "pipe", "pipe"] })
    let said = ""
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (part: string) => (said += part))
    let code: number | null | undefined
    child.on("close", (its) => (code = its))
    const isOver = await live.until(() => code !== undefined, 0.5)
    // Two programs would be writing one conversation
    if (!isOver) process.kill(-child.pid!, "SIGKILL")
    const isRefused = isOver && code !== 0 && /active writer/i.test(said)
    return { isGood: isRefused, lines: [isRefused ? "Codex no lo dejó, porque el chat está abierto" : `Codex no lo rechazó como se esperaba (código ${code ?? "ninguno: se detuvo"})`, said.trim().slice(-400)] }
  }
})

// ---------------------------------------------------------------- 8: from inside the sandbox

export const codexSandbox = (where: Where): LiveTrial => ({
  tool: "codex",
  hasHooks: false,
  hasNotifier: false,
  run: async (live) => {
    const { folder, seen } = live
    const words = `Corre ${command(live, "inbox")} una sola vez, sin pedir más permisos, y dime qué imprime.`
    live.says(newChat(live, where, words))
    const open = await seen(ended("inbox"), { minutes: opening })
    if (open === undefined) return never("el chat no corrió el programa")
    // The next chat has the sandbox as Codex gives it
    const config = join(folder, ".codex", "config.toml")
    renameSync(config, `${config}.off`)
    const before = live.now()
    live.says(newChat(live, where, words, where === "desktop"))
    const closed = await seen(ended("inbox"), { from: before, minutes: opening })
    if (closed === undefined) return never("el segundo chat no corrió el programa")
    return {
      isGood: open["code"] === 0 && closed["code"] === 3,
      lines: [
        `con \`writable_roots\` mstack terminó con ${open["code"]}, y tiene que ser 0`,
        `sin ellas terminó con ${closed["code"]}, y tiene que ser 3: no puede abrir su base de datos`
      ]
    }
  }
})
