import { execFileSync, spawn } from "node:child_process"
import { generateKeyPairSync, sign } from "node:crypto"
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

// The repository that only the owner writes, as release-workflow.md makes it: his public key, the part that verifies, and
// what it took before. It has a clone of the project of its own, and takes the head by itself. There is no real host here: it
// answers at an address of this computer, and the part that verifies is the one that ships, run as the workflow runs it.

const verifier = fileURLToPath(new URL("../release-verify.mjs", import.meta.url))

export interface Answered {
  readonly refused?: string
  readonly says?: string
  readonly did?: string
  readonly release?: string
  readonly destructive?: boolean
  readonly head?: string
  readonly state?: string
}

/** A key of the test. No enclave has it, and nobody is asked for anything. */
export const testKey = () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" })
  return {
    publicKey: publicKey.export({ type: "spki", format: "pem" }) as string,
    signs: (text: string) => sign("sha256", Buffer.from(text), privateKey).toString("base64")
  }
}
export type TestKey = ReturnType<typeof testKey>

export const token = "ghp_the-token-of-the-test-0123456789"

export const otherSide = (folder: string, repository: string, key: TestKey, { environment = "production", now = Date.now, project = "facturas" }: { readonly environment?: string; readonly project?: string; readonly now?: () => number } = {}) => {
  mkdirSync(folder, { recursive: true })
  const program = join(folder, "release-verify.mjs")
  copyFileSync(verifier, program)
  const publicKey = join(folder, "public-key.pem")
  writeFileSync(publicKey, key.publicKey)
  const releases = join(folder, "releases.ndjson")
  writeFileSync(releases, "")
  const answers: Array<Answered> = []
  const requests: Array<{ readonly authorization: string | undefined; readonly approval: string }> = []
  let status = 204

  const lines = () => readFileSync(releases, "utf8").split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as { release: string; nonce: string; head: string; state: string })
  const save = (all: ReturnType<typeof lines>) => writeFileSync(releases, all.map((one) => `${JSON.stringify(one)}\n`).join(""))

  /** One run of the workflow. What it takes, it writes down before anything goes out. */
  const take = async (approval: string): Promise<Answered> => {
    const clone = join(folder, "clone")
    execFileSync("rm", ["-rf", clone])
    execFileSync("git", ["clone", "--quiet", "--branch", "main", repository, clone])
    // Its hour is the one of the test
    const child = spawn(process.execPath, ["--import", `data:text/javascript,Date.now=()=>${now()}`, program], {
      cwd: folder,
      env: { PATH: process.env["PATH"], REPOSITORY: clone, HEAD: "HEAD", RELEASES: releases, APPROVAL: approval, PUBLIC_KEY: publicKey, PROJECT: project, ENVIRONMENT: environment }
    })
    let [out, err] = ["", ""]
    child.stdout.on("data", (part) => (out += part))
    child.stderr.on("data", (part) => (err += part))
    const code = await new Promise((done) => child.on("close", done))
    if (out === "") throw new Error(err)
    const answer = JSON.parse(out) as Answered & { nonce: string }
    if ((code === 0) !== (answer.refused === undefined)) throw new Error(`it ended with ${code}: ${out}`)
    if (answer.refused === undefined) save([...lines(), { release: answer.release!, nonce: answer.nonce, head: answer.head!, state: "running" }])
    answers.push(answer)
    return answer
  }

  const server = createServer((request, response) => {
    let body = ""
    request.on("data", (part) => (body += part)).on("end", () => {
      const { inputs } = JSON.parse(body) as { inputs: { approval: string } }
      requests.push({ authorization: request.headers.authorization, approval: inputs.approval })
      if (status !== 204) return void response.writeHead(status).end()
      // Whoever dispatches a workflow is not told how it ends. Here it did when the answer comes, so nobody waits
      void take(inputs.approval).then(() => response.writeHead(204).end(), (error) => response.writeHead(500).end(String(error)))
    })
  })
  return {
    answers,
    requests,
    take,
    /** What went out ended like this. */
    ends: (state: "finished" | "failed") => save(lines().map((one) => (one.state === "running" ? { ...one, state } : one))),
    answersWith: (code: number) => void (status = code),
    /** What the closed file of the token says. */
    listen: () =>
      new Promise<string>((done) =>
        server.listen(0, "127.0.0.1", () => {
          const { port } = server.address() as { port: number }
          done(JSON.stringify({
            url: `http://127.0.0.1:${port}/dispatches`,
            headers: { authorization: `Bearer ${token}` },
            body: { ref: "main", inputs: { approval: "{approval}", environment: "{environment}" } }
          }))
        })
      ),
    close: () => new Promise<void>((done) => server.close(() => done()))
  }
}
export type OtherSide = ReturnType<typeof otherSide>
