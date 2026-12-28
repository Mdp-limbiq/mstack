import type { Devtools } from "./devtools.ts"
import { changesIn, linesOf } from "./page-text.ts"
import type { AxNode } from "./page-text.ts"
import { longestCall, reasonOf } from "./stdio.ts"

// The page that a session has open. It is one at a time: a page that opens another one leaves the session in the new one,
// and the last one is closed.

/** Less than a call, so that the page can still be read in the same one. */
const longestLoad = longestCall * 3 / 4
const noAnswer = `did not answer in ${longestLoad / 1000} seconds`
const longestWait = 15_000
/** How often it looks again for a text that somebody waits for. */
const lookEvery = 100
const mostLines = 400
/** Of a page in one picture. */
const tallest = 6000

export interface Where {
  readonly ref?: string
  readonly text?: string
}

export interface Page {
  readonly open: (url: string) => Promise<void>
  readonly read: (from?: number) => Promise<string>
  /** Only what changed since it was read, or all of it when it is another page. */
  readonly changes: () => Promise<string>
  readonly waitFor: (text: string) => Promise<void>
  readonly click: (where: Where) => Promise<void>
  readonly write: (ref: string, text: string) => Promise<void>
  readonly press: (key: string) => Promise<void>
  readonly evaluate: (script: string) => Promise<string>
  readonly picture: (whole: boolean) => Promise<string>
  readonly resize: (width: number, height: number) => Promise<void>
  /** Stops the code of the page, also one that never ends, and gives its answer once the page has one. */
  readonly stop: () => Promise<void>
}

const keys: Readonly<Record<string, { readonly code: number; readonly text?: string }>> = {
  Enter: { code: 13, text: "\r" },
  Tab: { code: 9 },
  Escape: { code: 27 },
  Backspace: { code: 8 },
  Delete: { code: 46 },
  ArrowLeft: { code: 37 },
  ArrowUp: { code: 38 },
  ArrowRight: { code: 39 },
  ArrowDown: { code: 40 },
  PageUp: { code: 33 },
  PageDown: { code: 34 },
  Home: { code: 36 },
  End: { code: 35 }
}

/** The last element with that text, that is the one inside of the others, and only one that is seen. */
const findText = `(text) => {
  const clean = (one) => (one ?? "").replace(/\\s+/g, " ").trim()
  const all = [...document.querySelectorAll("body *")].filter((one) => one.checkVisibility?.({ visibilityProperty: true }) ?? true)
  const its = (one) => [clean(one.innerText), clean(one.getAttribute("aria-label")), clean(one.value)]
  return all.findLast((one) => its(one).includes(clean(text))) ?? all.findLast((one) => its(one)[0].includes(clean(text))) ?? null
}`
/** Puts a value as a person does, so that what listens to the page hears it. */
const setValue = `function (text) {
  if (this instanceof HTMLSelectElement) {
    const its = [...this.options].find((one) => one.text.trim() === text || one.value === text)
    if (its === undefined) throw new Error("it has no option " + text + ": " + [...this.options].map((one) => one.text.trim()).join(", "))
    this.value = its.value
    this.dispatchEvent(new Event("input", { bubbles: true }))
    this.dispatchEvent(new Event("change", { bubbles: true }))
    return true
  }
  if (!(this instanceof HTMLInputElement || this instanceof HTMLTextAreaElement || this.isContentEditable)) throw new Error("it is not a field")
  this.focus()
  if (typeof this.select === "function") this.select()
  else getSelection().selectAllChildren(this)
  return false
}`

/** A page that opened another one is behind it, and draws nothing. */
const settled = "new Promise((resolve) => { requestAnimationFrame(() => setTimeout(resolve, 0)); setTimeout(resolve, 200) })"

export const newPage = async (tools: Devtools): Promise<Page> => {
  let session = ""
  let target = ""
  let isLoading = false
  /** It asked for another page and has no answer. Until then the browser keeps what is said to the page, and answers nothing. */
  let isLeaving = false
  let status: number | undefined
  let mainRequest: string | undefined
  /** What the page said since the last time that it was read: its errors, what it asked, and what could not be loaded. */
  let told: Array<string> = []
  let listening: Array<() => void> = []
  /** What was read last, and undefined when the page is another one. */
  let before: ReadonlyArray<string> | undefined
  let moving: Promise<void> = Promise.resolve()
  /** The page that asked for something was told to leave it, because no server answered. */
  let wasStopped = false
  const send = (method: string, params?: object) => tools.send(method, params, session)

  const loads = (now: boolean) => {
    isLoading = now
    isLeaving = now
    if (now) return
    for (const one of listening) one()
    listening = []
  }
  /** Does it, and waits until what it began to load is there. A server that never answers leaves the page as it was. */
  const untilLoaded = async (work: () => Promise<void>) => {
    wasStopped = false
    const late = setTimeout(async () => {
      if (!isLoading) return
      if (isLeaving) {
        wasStopped = true
        await send("Page.stopLoading").catch(() => {})
      } else told.push(`It was still loading after ${longestLoad / 1000} seconds`)
      loads(false)
    }, longestLoad)
    try {
      await work()
      if (isLoading) await new Promise<void>((resolve) => listening.push(resolve))
      if (wasStopped) told.push(`It asked for another page, and its server ${noAnswer}: the one from before is still open`)
    } finally {
      clearTimeout(late)
    }
  }

  const goTo = async (id: string) => {
    target = id
    session = (await tools.send("Target.attachToTarget", { targetId: id, flatten: true })).sessionId
    await Promise.all(["Page", "Runtime", "Network", "DOM", "Accessibility", "Log"].map((one) => send(`${one}.enable`)))
  }

  tools.listen((method, params, from) => {
    if (method === "Target.targetCreated" && params.targetInfo.type === "page" && params.targetInfo.openerId === target) {
      const { targetId } = params.targetInfo
      moving = moving.then(async () => {
        const last = { target, session }
        /** To the one that opened it, when there is nothing to read in the new one. */
        const back = () => {
          ;({ session, target } = last)
          loads(false)
          return targetId
        }
        let left = last.target
        try {
          loads(true)
          await goTo(targetId)
          const { result } = await send("Runtime.evaluate", { expression: "document.readyState", returnByValue: true })
          if (wasStopped) left = back()
          else {
            loads(result.value !== "complete")
            isLeaving = false
            before = undefined
            told.push("It opened another page, and this is the one that is open now")
          }
        } catch (error) {
          told.push(`It opened another page, and it cannot be read: ${reasonOf(error)}`)
          left = back()
        }
        await tools.send("Target.closeTarget", { targetId: left }).catch(() => {})
      })
    }
    if (from !== session) return
    switch (method) {
      case "Page.frameStartedNavigating":
      case "Page.frameRequestedNavigation":
        if (params.frameId === target) loads(true)
        return
      case "Page.frameNavigated":
        if (params.frame.id !== target) return
        before = undefined
        isLeaving = false
        return
      case "Page.loadEventFired":
        return loads(false)
      case "Page.frameStoppedLoading":
      // A download, or another place of the same page
      case "Page.navigatedWithinDocument":
        if (params.frameId === target) loads(false)
        return
      case "Page.javascriptDialogOpening":
        told.push(`The page asked with a ${params.type}: ${JSON.stringify(params.message)}. It was accepted`)
        void send("Page.handleJavaScriptDialog", { accept: true, promptText: params.defaultPrompt ?? "" }).catch(() => {})
        return
      case "Runtime.exceptionThrown":
        told.push(`Error of the page: ${params.exceptionDetails.exception?.description ?? params.exceptionDetails.text}`)
        return
      case "Runtime.consoleAPICalled":
        if (params.type === "error" || params.type === "warning" || params.type === "assert") {
          told.push(`console.${params.type}: ${params.args.map((one: any) => one.value ?? one.description ?? "").join(" ")}`)
        }
        return
      case "Network.requestWillBeSent":
        if (params.type === "Document" && params.frameId === target) mainRequest = params.requestId
        return
      case "Network.responseReceived":
        if (params.requestId === mainRequest) status = params.response.status
        else if (params.response.status >= 400) told.push(`${params.response.status} of ${params.response.url}`)
        return
      case "Network.loadingFailed":
        if (params.requestId !== mainRequest && params.canceled !== true) told.push(`A ${String(params.type).toLowerCase()} did not load: ${params.errorText}`)
        return
    }
  })

  await tools.send("Target.setDiscoverTargets", { discover: true })
  await goTo((await tools.send("Target.createTarget", { url: "about:blank" })).targetId)

  /** After something was done: the page answers, and what it began to load is there. */
  const settle = () =>
    untilLoaded(async () => {
      await send("Runtime.evaluate", { expression: settled, awaitPromise: true }).catch(() => {
        // It is already another page, or it was closed
      })
      await moving
    })

  const evaluate = async (expression: string, isByValue = true) => {
    const { exceptionDetails, result } = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: isByValue, userGesture: true })
    if (exceptionDetails !== undefined) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
    return result
  }
  const nodeOf = (ref: string) => {
    const backendNodeId = Number(ref)
    if (!Number.isInteger(backendNodeId)) throw new Error(`${ref} is not a reference: it is the number between brackets of what can be used, such as 7`)
    return { backendNodeId }
  }
  const centerOf = async (node: object) => {
    await send("DOM.scrollIntoViewIfNeeded", node)
    const { quads: [quad] } = await send("DOM.getContentQuads", node) as { readonly quads: ReadonlyArray<ReadonlyArray<number>> }
    if (quad === undefined) throw new Error("it is not seen in the page")
    const mean = (first: number) => (quad[first]! + quad[first + 2]! + quad[first + 4]! + quad[first + 6]!) / 4
    return { x: mean(0), y: mean(1) }
  }

  const framesOf = async (node: AxNode): Promise<ReadonlyArray<string>> => {
    if (node.backendDOMNodeId === undefined) return []
    const { node: { frameId } } = await send("DOM.describeNode", { backendNodeId: node.backendDOMNodeId })
    const { nodes } = await send("Accessibility.getFullAXTree", { frameId })
    return linesOf(nodes)
  }

  const linesNow = async () => {
    const { nodes } = await send("Accessibility.getFullAXTree") as { readonly nodes: ReadonlyArray<AxNode> }
    const frames = new Map(await Promise.all(
      nodes.filter(({ ignored, role }) => ignored !== true && role?.value === "Iframe")
        .map(async (node) => [node.nodeId, await framesOf(node).catch((error: unknown) => [`(it cannot be read: ${reasonOf(error)})`])] as const)
    ))
    return before = linesOf(nodes, ({ nodeId }) => frames.get(nodeId) ?? [])
  }
  /** With what the page is, and what it said. */
  const report = async (lines: ReadonlyArray<string>) => {
    const { result: { value: [title, url] } } = await send("Runtime.evaluate", { expression: "[document.title, location.href]", returnByValue: true })
    const said = told
    told = []
    return [
      `# ${title === "" ? "(no title)" : title}`,
      `${url}${status === undefined ? "" : ` (${status})`}`,
      ...said.map((line) => `! ${line}`),
      "",
      ...lines
    ].join("\n")
  }

  return {
    open: async (url) => {
      await moving
      const last = status
      status = undefined
      await untilLoaded(async () => {
        loads(true)
        const { errorText } = await send("Page.navigate", { url })
        if (errorText === undefined) return
        loads(false)
        status = last
        throw new Error(`${url} did not open: ${wasStopped ? `its server ${noAnswer}` : errorText}`)
      })
      await settle()
    },
    read: async (from = 1) => {
      if (!(from >= 1)) throw new Error(`\`from\` is the first line, and they are counted from 1: ${from} is none`)
      const lines = await linesNow()
      const shown = lines.slice(from - 1, from - 1 + mostLines)
      const left = lines.length - (from - 1) - shown.length
      return report([
        ...(lines.length === 0 ? ["(the page has nothing to read)"] : shown),
        ...(left > 0 ? [`(${left} lines more: \`look\` with \`from\`: ${from + mostLines})`] : [])
      ])
    },
    changes: async () => {
      const last = before
      const lines = await linesNow()
      return report(last === undefined ? lines.slice(0, mostLines) : changesIn(last, lines).slice(0, mostLines))
    },
    waitFor: async (text) => {
      const until = Date.now() + longestWait
      while (true) {
        // Between two pages there is nobody to answer
        const found = await evaluate(`document.body?.innerText.includes(${JSON.stringify(text)}) === true`).catch(() => ({ value: false }))
        if (found.value === true) return
        if (Date.now() > until) throw new Error(`the page did not show ${JSON.stringify(text)} in ${longestWait / 1000} seconds`)
        await new Promise((resolve) => setTimeout(resolve, lookEvery))
      }
    },
    click: async ({ ref, text }) => {
      if ((ref === undefined) === (text === undefined)) throw new Error("say `ref` or `text`, one of them")
      const node = ref !== undefined ? nodeOf(ref) : { objectId: (await evaluate(`(${findText})(${JSON.stringify(text)})`, false)).objectId }
      if ("objectId" in node && node.objectId === undefined) throw new Error(`nothing that is seen has the text ${JSON.stringify(text)}`)
      const at = await centerOf(node)
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...at })
      for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 })
      await settle()
    },
    write: async (ref, text) => {
      const { object: { objectId } } = await send("DOM.resolveNode", nodeOf(ref))
      const { exceptionDetails, result } = await send("Runtime.callFunctionOn", {
        objectId,
        functionDeclaration: setValue,
        arguments: [{ value: text }],
        returnByValue: true
      })
      if (exceptionDetails !== undefined) throw new Error(String(exceptionDetails.exception?.description ?? exceptionDetails.text).split("\n")[0]!.replace(/^Error: /, ""))
      if (result.value !== true) {
        if (text === "") await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Delete", windowsVirtualKeyCode: 46 })
        else await send("Input.insertText", { text })
      }
      await settle()
    },
    press: async (key) => {
      const its = keys[key]
      if (its === undefined) throw new Error(`there is no key ${key}: ${Object.keys(keys).join(", ")}`)
      const all = { key, code: key, windowsVirtualKeyCode: its.code }
      await send("Input.dispatchKeyEvent", { type: its.text === undefined ? "rawKeyDown" : "keyDown", ...all, ...(its.text === undefined ? {} : { text: its.text }) })
      await send("Input.dispatchKeyEvent", { type: "keyUp", ...all })
      await settle()
    },
    evaluate: async (script) => {
      const { type, value } = await evaluate(script)
      await settle()
      return value === undefined ? `(${type})` : JSON.stringify(value, null, 2)
    },
    picture: async (whole) => {
      if (!whole) return (await send("Page.captureScreenshot", { format: "png" })).data
      const { cssContentSize: { height, width } } = await send("Page.getLayoutMetrics")
      const clip = { x: 0, y: 0, width, height: Math.min(height, tallest), scale: 1 }
      return (await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip })).data
    },
    resize: async (width, height) => {
      await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 600 })
      await settle()
    },
    stop: async () => {
      // One that asked for another page answers to nothing until it has it
      await send("Page.stopLoading")
      await send("Runtime.terminateExecution")
      // With nothing at work, it stops what comes next
      for (const _ of [1, 2]) await send("Runtime.evaluate", { expression: "0" })
    }
  }
}
