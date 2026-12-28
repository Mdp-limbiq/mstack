// A small web page as the project of a test: it says what is in a file, what its environment is, and writes where it is told.

const server = `import { createServer } from "node:http"
import { readFileSync, writeFileSync } from "node:fs"
console.log("the page starts")
const answerTo = {
  "/env": () => JSON.stringify(process.env),
  "/page": () => readFileSync("page.txt", "utf8"),
  "/write": ({ searchParams }) => {
    try {
      writeFileSync(searchParams.get("to"), "written")
      return "written"
    } catch (error) {
      return error.code
    }
  }
}
createServer((asked, answer) => {
  const url = new URL(asked.url, "http://localhost")
  const say = answerTo[url.pathname]
  answer.statusCode = say === undefined ? 404 : 200
  answer.end(say?.(url))
}).listen(Number(process.env.MSTACK_PORT_BASE), process.env.PAGE_HOST ?? "127.0.0.1")
`

export const pageFiles = { "server.mjs": server, "page.txt": "the base" }
export const servePage = { command: "exec node server.mjs", ready: { path: "/page" } }

/** What it answers at that path. */
export const ask = (url: string | null, path: string) => fetch(`${url}${path}`).then((answer) => answer.text())
