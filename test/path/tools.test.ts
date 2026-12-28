import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Redacted } from "effect"
import { randomUUID } from "node:crypto"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { countUsed } from "../../src/core/capabilities/index.ts"
import { Place } from "../../src/core/program/place.ts"
import { Address } from "../../src/core/schema/address.ts"
import { AccountId, Uuid } from "../../src/core/schema/ids.ts"
import { Files } from "../../src/core/services/platform.ts"
import { Store } from "../../src/core/services/store.ts"
import { layerRecords } from "../../src/core/records/index.ts"
import { findBrowser } from "../../src/dsh/roles/mcp/find-browser.ts"
import { deviceOf } from "../../src/dsh/roles/mcp/device.ts"
import { makeXcodeIn } from "../../src/dsh/roles/mcp/fixtures/computer.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import { call, makeModelServer, say } from "../support/model-server/index.ts"
import type { ModelRequest, Step } from "../support/model-server/index.ts"
import { makeWorld, outsideTemporary, startingRecords } from "../support/world.ts"
import type { World } from "../support/world.ts"
import { startDsh } from "./dsh.ts"
import { layerStoreAt } from "./layer.ts"

// The real dsh, its real client of MCP and its real sandbox, with a browser of this computer and a page of this test.

const hasBrowser = (() => {
  try {
    return findBrowser() !== ""
  } catch {
    return false
  }
})()

/** A page that needs a browser: what it says is written by its own code. */
const page = `<!doctype html><title>Facturas</title>
<h1>Facturas</h1>
<label>Fecha <input id="date"></label>
<button onclick="save()">Guardar</button>
<p id="said"></p>
<script>
  const save = async () => {
    const answer = await fetch("/save", { method: "POST", body: document.querySelector("#date").value })
    document.querySelector("#said").textContent = await answer.text()
  }
</script>`

const servePage = Effect.acquireRelease(
  Effect.promise(() =>
    new Promise<{ readonly url: string; readonly asked: Array<string>; readonly close: () => void }>((resolve) => {
      const asked: Array<string> = []
      const server = createServer((request, response) => {
        asked.push(`${request.method} ${request.url}`)
        let body = ""
        request.on("data", (chunk) => body += chunk).on("end", () => {
          response.setHeader("content-type", "text/html; charset=utf-8")
          response.end(request.url === "/save" ? `Se guardó ${body}` : page)
        })
      })
      server.listen(0, "127.0.0.1", () => {
        const { port } = server.address() as AddressInfo
        resolve({ url: `http://127.0.0.1:${port}/`, asked, close: () => server.close().closeAllConnections() })
      })
    })
  ),
  ({ close }) => Effect.sync(close)
)

const toolsOf = (request: ModelRequest | undefined) => (request?.tools ?? []).filter((name) => name.startsWith("mcp__"))

const placeOf = ({ env, mstackHome, project }: World) =>
  Layer.succeed(Place, {
    project: Effect.succeed({ name: "facturas", path: project, host: null, controller: undefined }),
    projects: Effect.succeed([]),
    controller: Effect.succeed(undefined),
    folder: project,
    mstackHome,
    env
  })

const others = join(import.meta.dirname, "../../src/core/capabilities/fixtures/server.ts")

const readsOthers = join(import.meta.dirname, "../../src/core/capabilities/fixtures/environments.py")

/** What the model does, one step after the other, with what the last tool said. */
const doing = (steps: ReadonlyArray<(last: string) => Step>) => ({ conversation }: ModelRequest) =>
  steps[conversation.filter(({ kind }) => kind === "call").length]!(conversation.at(-1)?.text ?? "")
const refOf = (text: string, what: string) => text.split("\n").find((line) => line.includes(what))?.match(/\[(\d+)\]/)?.[1] ?? "none"

const isReviewer = "You are `reviewer/dates`"
const trial = join(import.meta.dirname, "plugin/try-tools.ts")
/** What was seen inside of dsh. */
const seenIn = Effect.fnUntraced(function*(world: World, model: { readonly url: string }, env: Readonly<Record<string, string>> = {}) {
  const store = yield* Store
  const dsh = yield* startDsh(world, model.url, trial, { entry: "roles", env })
  yield* dsh.unlessItEnds(store.waitFor(store.row("event", { kind: "session.tried" })))
  return JSON.parse(yield* (yield* Files).read(join(world.state, "seen.json"))) as unknown
})
/** The model of the test takes no images, and dsh says it. */
const seesNoPictures = { subject: "general-cto", text: expect.stringMatching(/a model that sees pictures to be tried, and these roles have none: reviewer\./) }

const sessionRow = (id: Uuid, workspace: string) => ({
  id,
  address: Address.make("reviewer/another"),
  role: "reviewer" as const,
  change: null,
  account: AccountId.make("main"),
  model: "model-b",
  effort: "high" as const,
  workspace,
  wanted: "stop" as const,
  state: "ended" as const,
  dsh_session: null,
  brief_path: null,
  brief_sha256: null,
  turn: 1,
  tokens: 0,
  last_seen_at: null,
  end_reason: null
})
const flagsIn = Effect.gen(function*() {
  const store = yield* Store
  const all = yield* Effect.forEach(yield* store.rows("flag"), ({ subject, text_path, text_sha256 }) =>
    Effect.map(store.readText({ path: text_path, sha256: text_sha256 }), (text) => ({ subject, text })))
  return all.toSorted((a, b) => a.text.localeCompare(b.text))
})

describe("the tools that dsh does not bring", () => {
  it.live.skipIf(!hasBrowser)("a reviewer opens a real page inside the sandbox, and uses it", () =>
    Effect.gen(function*() {
      const files = yield* Files
      const web = yield* servePage
      const world = yield* makeWorld({
        inside: outsideTemporary,
        mstackYaml: { product: ["web"] },
        project: {
          capabilities: {
            browser: { command: ["mstack-browser"], roles: ["reviewer"] },
            mcp: [{ name: "notes", command: [process.execPath, others, "service.log"], roles: ["reviewer"], writes: false }]
          }
        }
      })
      const key = join(world.mstackHome, "keys", "mcp-facturas-notes")
      yield* (yield* Files).writeSecret(key, Redacted.make("SERVICE_TOKEN=made-up\n"))
      const model = yield* makeModelServer({
        sessions: [
          {
            name: "reviewer",
            match: isReviewer,
            turns: doing([
              () => call("mcp__browser__open", { url: web.url }),
              (opened) => call("mcp__browser__write", { ref: refOf(opened, "textbox"), text: "2026-12-23" }),
              () => call("mcp__browser__click", { text: "Guardar" }),
              () => call("mcp__browser__look", { text: "Se guardó" }),
              () => call("mcp__browser__picture", {}),
              () => call("mcp__browser__open", { url: pathToFileURL(join(world.project, "README.md")).href }),
              () => call("mcp__browser__open", { url: pathToFileURL(key).href }),
              () => call("mcp__notes__find", {}),
              () => call("bash", { command: `cat "${world.project}"/.mstack/state/servers/notes.key/*-*/work/service.log; python3 "${readsOthers}" SERVICE_TOKEN; cat "${key}"` }),
              () => call("subagent", { description: "find it", prompt: "SCOUT: where is it?" }),
              () => say("I looked at it")
            ])
          },
          { name: "scout", match: ({ conversation }) => conversation.some(({ kind, text }) => kind === "user" && text.includes("SCOUT:")), turns: [[say("It is there")]] }
        ]
      })
      yield* Effect.gen(function*() {
        const has = ["browser", "mcp", "subagents", "web"]
        expect(yield* seenIn(world, model)).toEqual({
          "it will have": has,
          missing: [],
          "a writer will have": ["subagents", "web"],
          "it has": has,
          "it looks at the page": "Ended",
          "left in its folder": [],
          "it goes on": "Ended",
          "slots between its turns": 0,
          "slots that it left taken": 0
        })

        const requests = model.requestsOf("reviewer")
        const [, opened, wrote, clicked, looked, picture, readable, secret, found, shell] = requests.map(({ conversation }) => conversation.at(-1)!)
        expect(opened!.text).toBe(`# Facturas\n${web.url} (200)\n\nheading "Facturas" level=1\nFecha\ntextbox "Fecha" [${refOf(opened!.text, "textbox")}]\nbutton "Guardar" [${refOf(opened!.text, "button")}]`)
        expect(wrote!.text).toContain("value=\"2026-12-23\"")
        expect(clicked!.text).toContain("# Facturas")
        expect(looked!.text).toContain("Se guardó 2026-12-23")
        expect(picture!.text).not.toContain("Error")
        // The page is real: its own code asked the server
        expect(web.asked).toEqual(expect.arrayContaining(["GET /", "POST /save"]))

        // The sandbox holds the browser too: it reads the project, and not a key
        expect(readable!.text).toContain("Facturas")
        expect(secret!.text).toMatch(/did not open: net::ERR_/)
        // Only the tools that read, and only the service has what it signs in with
        expect(found!.text).toBe("find was done")
        expect(shell!.text).toContain("\"token\":\"made-up\",\"inherited\":\"none\",\"isHeld\":true")
        // What a program can read of the others is all that it says
        expect(shell!.text).toMatch(/^read$/m)
        expect(shell!.text).not.toContain("SERVICE_TOKEN=")
        const tools = ["click", "look", "open", "picture", "press", "run", "size", "write"].map((name) => `mcp__browser__${name}`)
        expect(toolsOf(requests[0])).toEqual([...tools, "mcp__notes__find"])
        // It comes back with the same ones, byte by byte, and its scouts have none
        expect(new Set(requests.map(({ json }) => JSON.stringify([json["system"], json["tools"]]))).size).toBe(1)
        expect(requests.at(-1)!.conversation.length).toBeGreaterThan(requests.at(-3)!.conversation.length)
        expect(toolsOf(model.requestsOf("scout")[0])).toEqual([])
        expect(model.unexpected).toEqual([])

        // Its folder went away with it. What stays is the package, for the next one
        const kept = yield* files.list(join(world.project, ".mstack/state/servers/notes.key"))
        expect(kept.filter((name) => name !== "npm" && name !== "compiled")).toEqual([])

        // The writers have none, and the general CTO is told once
        expect(yield* flagsIn).toEqual([
          { subject: "general-cto", text: expect.stringMatching(/a browser to be tried, and these roles have none: writer\./) },
          seesNoPictures
        ])

        const used = yield* countUsed().pipe(Effect.provide(layerRecords), Effect.provide(placeOf(world)))
        const times = Object.fromEntries(used.map(({ name, times }) => [name, times]))
        expect(times).toMatchObject({ mcp__browser__open: 3, mcp__browser__click: 1, mcp__notes__find: 1, bash: 1, subagent: 1, "skill/review": 0 })
        expect(new Set(used.map(({ kind, of, role }) => `${role} ${kind} ${of}`))).toEqual(new Set(["reviewer null 1"]))
      }).pipe(Effect.provide(layerStoreAt(world.project)))
    }).pipe(Effect.provide(layerSystem)), 60_000)

  it.live("without the browser, it is missing and the flag appears", () =>
    Effect.gen(function*() {
      const files = yield* Files
      const world = yield* makeWorld({ inside: outsideTemporary, mstackYaml: { product: ["web"] } })
      const works = join(world.project, "service-works")
      yield* files.write(works, "")
      yield* world.commitRecords({
        "project.yaml": startingRecords({
          capabilities: {
            browser: { command: ["mstack-browser", "/no/browser"], roles: ["reviewer", "writer"] },
            "computer-use": { command: [process.execPath, others, "service.log"], roles: ["reviewer"] },
            mcp: [{ name: "notes", command: [process.execPath, others, "service.log", `needs=${works}`], roles: ["reviewer"], writes: true }]
          }
        })["project.yaml"]!
      })
      const model = yield* makeModelServer({ sessions: [{ name: "reviewer", match: isReviewer, turns: [
        [call("mcp__computer-use__find", {}), say("I could not look at it")],
        [call("mcp__computer-use__find", {}), say("Again")]
      ] }] })
      yield* Effect.gen(function*() {
        expect(yield* seenIn(world, model)).toEqual({
          "it will have": ["computer-use", "mcp", "subagents", "web"],
          missing: [{ need: "browser", says: "This product has pages and this session has no browser. Say so in what you did not try." }],
          "a writer will have": ["subagents", "web"],
          "with one that stopped working": expect.stringMatching(/its brief says that it has `notes`, and it did not start/),
          "then it will have": ["computer-use", "subagents", "web"],
          "it has": ["computer-use", "subagents", "web"],
          "it looks at the page": "Ended",
          "left in its folder": [],
          "it goes on": "Ended",
          "slots between its turns": 0,
          "slots that it left taken": 0
        })
        const requests = model.requestsOf("reviewer")
        expect(toolsOf(requests[0])).toEqual(["mcp__computer-use__change", "mcp__computer-use__find", "mcp__computer-use__remove"])
        // There is one screen, and it was of another session in its first turn
        const results = requests.map(({ conversation }) => conversation.at(-1)!).filter(({ kind }) => kind === "result")
        expect(results.map(({ text }) => text)).toEqual([expect.stringContaining("Another session is using the screen"), "find was done"])
        expect(yield* flagsIn).toEqual([{
          subject: "general-cto",
          text: expect.stringMatching(/these roles have none: writer, reviewer\. `mstack-browser \/no\/browser` does not work in the sandbox: there is no browser in \/no\/browser/)
        }, seesNoPictures])
      }).pipe(Effect.provide(layerStoreAt(world.project)))
    }).pipe(Effect.provide(layerSystem)), 60_000)

  it.live("the simulator has a device for the session, that is off between its turns and goes away with it", () =>
    Effect.gen(function*() {
      const world = yield* makeWorld({
        inside: outsideTemporary,
        mstackYaml: { product: ["ios"] },
        project: { capabilities: { "ios-simulator": { command: ["mstack-simulator"], roles: ["reviewer"] } } }
      })
      const xcode = yield* makeXcodeIn(world.temporary)
      const model = yield* makeModelServer({ sessions: [{ name: "reviewer", match: isReviewer, turns: [
        [call("mcp__ios-simulator__launch", { app: "com.example.app" }), call("mcp__ios-simulator__picture", {}), say("I looked at it")],
        [call("mcp__ios-simulator__launch", { app: "com.example.app" }), say("Again")]
      ] }] })
      yield* Effect.gen(function*() {
        const store = yield* Store
        // Of a session of this project that a killed dsh had, and of the owner
        const killed = Uuid.make(randomUUID())
        const owners = { udid: "OWNER", name: "iPhone 17", state: "Booted" }
        yield* store.transaction((tx) => tx.insert("session", sessionRow(killed, world.project)))
        yield* xcode.keep([owners, { udid: "LEFT", name: deviceOf(killed), state: "Booted" }])

        const has = ["ios-simulator", "subagents", "web"]
        expect(yield* seenIn(world, model, { PATH: xcode.path })).toEqual({
          "it will have": has,
          // The trial asks as for a product with pages, and this session has only the simulator
          missing: [{ need: "browser", says: expect.any(String) }],
          "a writer will have": ["subagents", "web"],
          "it has": has,
          "it looks at the page": "Ended",
          "slots between its turns": 0,
          "left in its folder": [],
          "it goes on": "Ended",
          "slots that it left taken": 0
        })
        const results = model.requestsOf("reviewer").map(({ conversation }) => conversation.at(-1)!).filter(({ kind }) => kind === "result")
        expect(results.map(({ text }) => text)).toEqual(["com.example.app: 4242", expect.not.stringContaining("Error"), "com.example.app: 4242"])

        expect(yield* xcode.devices.pipe(Effect.repeat({ until: (all) => all.length <= 1 }))).toEqual([owners])
        const asked = (yield* xcode.asked).filter((line) => !line.includes("LEFT"))
        const device = "UDID-\\d"
        const turn = [`^create mstack-\\S+ type\\.iPhone-17-Pro$`, `^bootstatus ${device} -b$`, `^launch --terminate-running-process ${device} com\\.example\\.app$`]
        const after = [`^shutdown ${device}$`, `^delete ${device}$`]
        expect(asked).toEqual([...turn, `^io ${device} screenshot`, ...after, ...turn, ...after].map((line) => expect.stringMatching(line)))
      }).pipe(Effect.provide(layerStoreAt(world.project)))
    }).pipe(Effect.provide(layerSystem)), 60_000)
})
