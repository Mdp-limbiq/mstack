import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { join } from "node:path"
import { makeWorld, outsideTemporary } from "../../../../test/support/world.ts"
import { connect } from "../../../core/capabilities/client.ts"
import { Files, Processes } from "../../../core/services/platform.ts"
import { Sandbox } from "../../../core/services/tree.ts"
import { layerSystem } from "../../../platform/layer.ts"
import { layerSandboxOfShell } from "../sandbox.ts"
import { findBrowser } from "./find-browser.ts"

// The browser that is installed, with no window, in the sandbox of dsh, over pages of this test. A role uses it through
// dsh in test/path/tools.test.ts.

const hasBrowser = (() => {
  try {
    return findBrowser() !== ""
  } catch {
    return false
  }
})()

const shop = `<meta name=viewport content="width=device-width"><title>Shop</title><script src=/missing.js></script><h1>Invoices</h1><p>There are <b>3</b> invoices</p>
<label>Name <input id=n></label>
<label>Kind <select onchange="say('kind '+this.value)"><option value=a>Paid<option value=b>Open</select></label>
<button onclick="fetch('/two').then(() => say('Hello '+document.querySelector('#n').value))">Save</button>
<div onclick="if (confirm('Sure?')) say('deleted')">Delete it</div>
<p id=o></p><iframe src=/frame></iframe>
<form action=/two><input name=q aria-label=Search></form>
<script>const say = (text) => { document.querySelector('#o').textContent = text }; console.error('bad thing'); setTimeout(() => { throw new Error('later') }, 0)</script>`
const pages: Readonly<Record<string, string>> = {
  "/": shop,
  "/hangs": "<title>Hangs</title><button onclick=\"document.title='pressed'; while (true) {}\">Freeze</button><button onclick=\"setInterval(() => { while (true) {} })\">Freeze for good</button>",
  "/leaves": `<title>Leaves</title><a href=/never>Never</a> <a href=/never target=_blank>Never in another</a>
<button onclick="setTimeout(() => { location.href = '/never' })">By itself</button><a href=/picture>With a picture</a>`,
  "/picture": "<title>Picture</title><h1>Half of it</h1><img src=/never>",
  "/closes": "<title>Closes</title><button onclick=\"window.open('/two').close()\">Open and close</button>",
  "/frame": "<button onclick=\"parent.document.title='from the frame'\">In frame</button>",
  "/two": "<title>Two</title><h1>Second</h1><a href=/ target=_blank>Back in another</a>"
}

const servePages = Effect.acquireRelease(
  Effect.promise(() =>
    new Promise<{ readonly url: string; readonly close: () => void }>((resolve) => {
      const server = createServer(({ url = "" }, response) => {
        if (url === "/never") return
        const page = pages[url.split("?")[0]!]
        response.writeHead(page === undefined ? 404 : 200, { "content-type": "text/html" }).end(page ?? "no")
      })
      server.listen(0, "127.0.0.1", () =>
        resolve({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close().closeAllConnections() }))
    })
  ),
  ({ close }) => Effect.sync(close)
)

const makeRepository = Effect.gen(function*() {
  const world = yield* makeWorld({ inside: outsideTemporary })
  const confine = yield* Sandbox
  return {
    ...world,
    /** `env`: besides asking it whether it works. */
    start: Effect.fnUntraced(function*(args: ReadonlyArray<string> = [], env: Readonly<Record<string, string>> = {}) {
      const command = yield* confine.confine([process.execPath, join(import.meta.dirname, "browser.ts"), ...args], [world.project])
      return yield* connect("browser", command, { cwd: world.project, env: { MSTACK_PROBE: "1", ...env } })
    })
  }
})
const layer = layerSandboxOfShell.pipe(Layer.provideMerge(layerSystem))

describe.skipIf(!hasBrowser)("mstack-browser, in the sandbox", () => {
  it.live("does in a page what a user does, and says what changed", () =>
    Effect.gen(function*() {
      const { url } = yield* servePages
      const its = yield* (yield* makeRepository).start()
      const call = (tool: string, given: object) => Effect.map(its.call(tool, given), ({ text }) => text)
      const refusal = (tool: string, given: object) => Effect.map(Effect.flip(its.call(tool, given)), ({ message }) => message)

      const text = yield* call("open", { url })
      assert.include(text, "heading \"Invoices\" level=1\nThere are 3 invoices\n")
      // The log of the page, and what it could not take, are what a user does not see
      for (const says of ["bad thing", "later", "404"]) assert.include(text, says)
      const ref = (what: string) => new RegExp(`${what}.*\\[(\\d+)\\]`).exec(text)![1]!

      yield* call("write", { ref: ref("textbox \"Name\""), text: "Ana" })
      assert.include(yield* call("click", { text: "Save" }).pipe(Effect.andThen(call("look", { text: "Hello Ana" }))), "Hello Ana")
      assert.include(yield* call("write", { ref: ref("\"Kind\""), text: "Open" }), "kind b")
      assert.match(yield* refusal("write", { ref: ref("\"Kind\""), text: "None" }), /None/)
      assert.match(yield* refusal("write", { ref: ref("button \"Save\""), text: "x" }), /it is not a field/)
      assert.match(yield* call("click", { text: "Delete it" }), /Sure\?[\s\S]*deleted/)
      assert.include(yield* call("click", { ref: ref("\"In frame\"") }), "# from the frame")
      assert.match(yield* refusal("click", { text: "Nope" }), /Nope/)

      yield* call("write", { ref: ref("\"Search\""), text: "x" })
      assert.include(yield* call("press", { key: "Enter" }), `${url}/two?q=x`)
      assert.include(yield* call("click", { text: "Back in another" }), "Invoices")

      yield* call("size", { width: 390, height: 844 })
      assert.include(yield* call("run", { script: "({ width: innerWidth })" }), "390")
      const [picture] = (yield* its.call("picture", {})).content.filter(({ type }) => type === "image")
      // A PNG says its width in its first bytes
      assert.strictEqual(Buffer.from(picture!.data!, "base64").readUInt32BE(16) % 390, 0)
      assert.match(yield* refusal("open", { url: "http://127.0.0.1:1/" }), /did not open: net::ERR_/)
      assert.match(yield* refusal("look", { bad: 1 }), /bad/)
    }).pipe(Effect.scoped, Effect.provide(layer)), 60_000)

  it.live("goes on after a page that hangs, and after a script that never ends", () =>
    Effect.gen(function*() {
      const { url } = yield* servePages
      const its = yield* (yield* makeRepository).start([], { MSTACK_LONGEST_CALL: "8000" })
      const call = (tool: string, given: object) => Effect.map(its.call(tool, given), ({ text }) => text)
      const refusal = (tool: string, given: object) => Effect.map(Effect.flip(its.call(tool, given)), ({ message }) => message)
      yield* call("open", { url: `${url}/hangs` })
      yield* call("run", { script: "document.cookie = 'signed=in'" })
      const stopped = /did not end in 8 seconds\. What it was doing was stopped, and the page is still open/

      assert.match(yield* refusal("run", { script: "new Promise(() => {})" }), stopped)
      assert.match(yield* refusal("click", { text: "Freeze" }), stopped)
      const text = yield* call("look", {})
      assert.include(text, "# pressed")
      assert.include(text, "button \"Freeze\"")
      // One that hangs again and again is closed, and there is a browser for the next page
      assert.match(yield* refusal("click", { text: "Freeze for good" }), /did not end in 8 seconds\. The page answers to nothing, so the browser was closed/)
      assert.include(yield* call("open", { url }), "Invoices")
    }).pipe(Effect.scoped, Effect.provide(layer)), 120_000)

  it.live("keeps the page, with what was signed in, when the server of another one never answers", () =>
    Effect.gen(function*() {
      const { url } = yield* servePages
      const its = yield* (yield* makeRepository).start([], { MSTACK_LONGEST_CALL: "8000" })
      const call = (tool: string, given: object) => Effect.map(its.call(tool, given), ({ text }) => text)
      const refusal = (tool: string, given: object) => Effect.map(Effect.flip(its.call(tool, given)), ({ message }) => message)
      yield* call("open", { url: `${url}/leaves` })
      // Only of this page, so it is not in another one of the same place
      yield* call("run", { script: "sessionStorage.signed = window.signed = 'in'" })
      const isHere = Effect.gen(function*() {
        assert.include(yield* call("look", {}), "# Leaves")
        assert.include(yield* call("run", { script: "sessionStorage.signed + window.signed" }), "inin")
      })
      const noAnswer = /asked for another page, and its server did not answer in 6 seconds: the one from before is still open/

      assert.match(yield* call("click", { text: "Never" }), noAnswer)
      yield* isHere
      assert.match(yield* refusal("open", { url: `${url}/never` }), /\/never did not open: its server did not answer in 6 seconds/)
      yield* isHere
      const another = yield* call("click", { text: "Never in another" })
      assert.match(another, noAnswer)
      assert.notInclude(another, "this is the one that is open now")
      yield* isHere
      // It leaves when nobody waits for it any more
      yield* call("run", { script: "setTimeout(() => document.querySelector('button').click(), 1000)" })
      const late = yield* Effect.exit(call("look", { text: "what it never says" }))
      assert.include(String(late), "the page is still open")
      yield* isHere

      // One that came and lacks only a picture is read, and the next call does not wait for it again
      assert.match(yield* call("click", { text: "With a picture" }), /still loading after 6 seconds[\s\S]*Half of it/)
      const before = performance.now()
      yield* call("run", { script: "1" })
      assert.isBelow(performance.now() - before, 5000)
    }).pipe(Effect.scoped, Effect.provide(layer)), 120_000)

  it.live("stays in the page that opened another one, when that one was closed at once", () =>
    Effect.gen(function*() {
      const { url } = yield* servePages
      const its = yield* (yield* makeRepository).start()
      yield* its.call("open", { url: `${url}/closes` })
      yield* its.call("click", { text: "Open and close" })
      assert.include((yield* its.call("look", {})).text, "# Closes")
    }).pipe(Effect.scoped, Effect.provide(layer)), 60_000)

  it.live("refuses a first line that is none", () =>
    Effect.gen(function*() {
      const { url } = yield* servePages
      const its = yield* (yield* makeRepository).start()
      yield* its.call("open", { url: `${url}/two` })
      for (const from of [0, -1]) assert.match((yield* Effect.flip(its.call("look", { from }))).message, /counted from 1/)
      assert.include((yield* its.call("look", { from: 1 })).text, "heading \"Second\"")
    }).pipe(Effect.scoped, Effect.provide(layer)), 60_000)

  it.live("leaves nothing that git sees, nor its profile when it ends", () =>
    Effect.gen(function*() {
      const files = yield* Files
      const { project, start } = yield* makeRepository
      const status = Effect.map((yield* Processes).run("git", ["status", "--porcelain", "--ignored"], { cwd: project }), ({ stdout }) => stdout)
      const profile = join(project, ".git/mstack-browser")
      const before = yield* status
      yield* Effect.gen(function*() {
        const its = yield* start()
        yield* its.call("open", { url: "about:blank" })
        assert.isDefined(yield* files.info(profile))
        assert.strictEqual(yield* status, before)
      }).pipe(Effect.scoped)
      assert.isUndefined(yield* files.info(profile))
      assert.strictEqual(yield* status, before)
    }).pipe(Effect.scoped, Effect.provide(layer)), 60_000)
})

describe("mstack-browser with no browser", () => {
  it.live("says which one it did not find", () =>
    Effect.gen(function*() {
      const { start } = yield* makeRepository
      const error = yield* Effect.flip(start(["/no/browser"]))
      assert.match(error.message, /there is no browser in \/no\/browser/)
    }).pipe(Effect.scoped, Effect.provide(layer)), 30_000)
})
