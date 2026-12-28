import { mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs"
import { join } from "node:path"
import { startBrowser } from "./devtools.ts"
import type { Devtools } from "./devtools.ts"
import { findBrowser } from "./find-browser.ts"
import { newPage } from "./page.ts"
import type { Page } from "./page.ts"
import { serve, tool, within } from "./stdio.ts"

// `mstack-browser [<browser>]`: a browser of this computer for one session, with no window, a home and a profile of its
// own in the folder of the session, and none of the owner's.

const isFolder = (path: string) => statSync(path, { throwIfNoEntry: false })?.isDirectory() === true

/**
 * Where git does not look, or `submit` would find files that nobody wrote. A folder has one session at a time, so what is
 * there when it starts is of a server that was killed.
 */
const home = isFolder(".git") ? join(process.cwd(), ".git", "mstack-browser") : join(process.cwd(), ".mstack-browser")
/** For its socket, whose path has room for little. The sandbox lets it write here too. */
let temporary: string | undefined

const flags = [
  "--headless=new",
  // A sandbox does not start inside another one. The one of the session holds all of the browser
  "--no-sandbox",
  // Or it asks for the keychain of the owner
  "--use-mock-keychain",
  "--password-store=basic",
  // So that what is in a frame is read as the rest
  "--disable-site-isolation-trials",
  "--disable-background-networking",
  "--disable-component-update",
  "--disable-default-apps",
  "--disable-dev-shm-usage",
  "--disable-extensions",
  "--disable-sync",
  "--hide-scrollbars",
  "--mute-audio",
  "--no-default-browser-check",
  "--no-first-run",
  "--window-size=1280,800"
]

const program = () => findBrowser(process.argv[2])

/** In milliseconds, to stop the code of a page. */
const longestStop = 5000

let opened: { readonly tools: Devtools; readonly page: Promise<Page> } | undefined

/** With the first tool that needs it. One that ended is started again, and says it by being empty. */
const page = async (): Promise<Page> => {
  if (opened === undefined) {
    rmSync(home, { recursive: true, force: true })
    mkdirSync(home)
    temporary ??= mkdtempSync("/tmp/mstack-browser-")
    const tools = startBrowser(program(), [...flags, `--user-data-dir=${join(home, "profile")}`, "about:blank"], {
      cwd: home,
      env: { ...process.env, HOME: home, TMPDIR: temporary, MAC_CHROMIUM_TMPDIR: temporary }
    })
    const its = opened = { tools, page: newPage(tools) }
    its.page.catch(() => {
      if (opened === its) opened = undefined
    })
  }
  const { page, tools } = opened
  const its = await page
  await tools.send("Browser.getVersion").catch((error: unknown) => {
    opened = undefined
    throw error
  })
  return its
}
const doing = (work: (page: Page) => Promise<void>) => async () => {
  const its = await page()
  await work(its)
  return its.changes()
}

/** A page that hangs is a fault that somebody has to find, so the session keeps its browser when it can. */
const stop = async () => {
  const its = opened
  if (its === undefined) return "Nothing is open"
  const stopped = await within(longestStop, its.page.then((page) => page.stop())).catch(() => undefined)
  if (stopped !== undefined) return "What it was doing was stopped, and the page is still open: `look` says how it is"
  opened = undefined
  await its.tools.kill()
  return "The page answers to nothing, so the browser was closed, with what was signed in. `open` starts it again"
}

const end = async () => {
  if (temporary === undefined) return
  await opened?.tools.end()
  // Some program of the browser may still be writing
  for (const folder of [home, temporary]) rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })
}

serve({
  name: "mstack-browser",
  probe: async () => {
    await (await page()).open("data:text/html,<title>works</title>")
    return { program: program(), version: (await opened!.tools.send("Browser.getVersion")).product }
  },
  end,
  stop,
  tools: [
    tool({
      name: "open",
      description: "Opens an address in the browser of this session, waits until it loads, and says what the page has. The number between brackets is the `ref` of what can be used.",
      fields: { url: { type: "string", description: "With its http:// or https://" } },
      reads: true,
      run: async ({ url }) => {
        const its = await page()
        await its.open(url)
        return its.read()
      }
    }),
    tool({
      name: "look",
      description: "Says what the page has now, and the errors of the page since the last time.",
      fields: {
        text: { type: "string", description: "Waits until the page shows this text, 15 seconds at most", optional: true },
        from: { type: "number", description: "The first line, for a page that did not fit", optional: true }
      },
      reads: true,
      run: async ({ from, text }) => {
        const its = await page()
        if (text !== undefined) await its.waitFor(text)
        return its.read(from)
      }
    }),
    tool({
      name: "click",
      description: "Clicks something of the page, by its `ref` or by its text, and says what changed in the page.",
      fields: {
        ref: { type: "string", description: "The number between brackets", optional: true },
        text: { type: "string", description: "What it says, for what has no `ref`", optional: true }
      },
      reads: false,
      run: (where) => doing((its) => its.click(where))()
    }),
    tool({
      name: "write",
      description: "Puts a text in a field, in the place of what it had, or chooses an option of a list, and says what changed in the page.",
      fields: { ref: { type: "string", description: "The number between brackets" }, text: { type: "string", description: "The text, or the name of the option" } },
      reads: false,
      run: ({ ref, text }) => doing((its) => its.write(ref, text))()
    }),
    tool({
      name: "press",
      description: "Presses a key where the page has its focus, and says what changed in the page.",
      fields: { key: { type: "string", description: "Enter, Tab, Escape, Backspace, Delete, ArrowDown, ArrowUp, ArrowLeft, ArrowRight, PageDown, PageUp, Home or End" } },
      reads: false,
      run: ({ key }) => doing((its) => its.press(key))()
    }),
    tool({
      name: "run",
      description: "Runs an expression of JavaScript in the page and gives its value.",
      fields: { script: { type: "string", description: "An expression. A promise is waited for" } },
      reads: false,
      run: async ({ script }) => (await page()).evaluate(script)
    }),
    tool({
      name: "picture",
      description: "A picture of the page as a person sees it.",
      fields: { whole: { type: "boolean", description: "Also what is under the fold", optional: true } },
      reads: true,
      run: async ({ whole }) => [{ type: "image", data: await (await page()).picture(whole === true), mimeType: "image/png" }]
    }),
    tool({
      name: "size",
      description: "Changes the size of the window, such as 390 by 844 for a phone.",
      fields: { width: { type: "number", description: "In pixels" }, height: { type: "number", description: "In pixels" } },
      reads: true,
      run: ({ height, width }) => doing((its) => its.resize(width, height))()
    })
  ]
})
