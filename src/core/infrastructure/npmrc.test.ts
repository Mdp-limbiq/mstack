import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { join } from "node:path"
import { makeWorld } from "../../../test/support/world.ts"
import { npmForRoles } from "../../dsh/isolation/npmrc.ts"
import { layerSystem } from "../../platform/layer.ts"
import { Files } from "../services/platform.ts"
import { copyNpmrc, withoutTokens } from "./npmrc.ts"

/** Put together here, so that no scan takes it for one. */
const token = `${"npm"}_${"Ab1".repeat(12)}`

const own = [
  "; my settings",
  "registry=https://packages.example.com/",
  "@studio:registry = https://studio.example.com/npm/",
  `//packages.example.com/:_authToken=${token}`,
  "//studio.example.com/npm/:username=somebody",
  `_auth=${Buffer.from("somebody:made-up").toString("base64")}`,
  `"_authToken"=${token}`,
  "always-auth=true",
  "email=somebody@example.com",
  "key=made-up",
  "certfile=/home/somebody/client.pem",
  "https-proxy=http://somebody:made-up@proxy.example.com",
  `init-license=${token}`,
  "init-author-name=Somebody",
  "cafile=/etc/ssl/studio.pem",
  "save-exact=true"
].join("\n")
const left = [
  "registry=https://packages.example.com/",
  "@studio:registry = https://studio.example.com/npm/",
  "init-author-name=Somebody",
  "cafile=/etc/ssl/studio.pem",
  "save-exact=true"
].map((line) => `${line}\n`).join("")

it("keeps the registries and the settings, and nothing that signs in", () => {
  expect(withoutTokens(own)).toBe(left)
  expect(withoutTokens("")).toBe("")
})

it.live("is made again only when the one of the user changed, and the shells get the same one", () =>
  Effect.gen(function*() {
    const files = yield* Files
    const { home, mstackHome } = yield* makeWorld({ bare: true })
    const copy = join(mstackHome, "npmrc")
    expect(npmForRoles({ HOME: home })).toEqual({ NPM_CONFIG_USERCONFIG: copy })
    expect(yield* files.read(copy)).toBe("")
    yield* files.write(join(home, ".npmrc"), own)
    expect(yield* copyNpmrc(files, { mstackHome })).toBe(copy)
    expect(yield* files.read(copy)).toBe(left)
    const before = yield* files.info(copy)
    npmForRoles({ HOME: home })
    yield* copyNpmrc(files, { mstackHome })
    expect(yield* files.info(copy)).toEqual(before)
    yield* files.remove(join(home, ".npmrc"))
    npmForRoles({ HOME: home })
    expect(yield* files.read(copy)).toBe("")
  }).pipe(Effect.scoped, Effect.provide(layerSystem)))
