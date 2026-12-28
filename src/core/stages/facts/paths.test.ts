import { describe, expect, it } from "vitest"
import { isDocument, isInside, pathsMeet, plainPath } from "./paths.ts"

describe("the paths of `touches` and of `mstack.yaml`", () => {
  it.each([
    ["src//money/pay.ts", "src/money/pay.ts"],
    ["src/./money/pay.ts", "src/money/pay.ts"],
    ["./src/", "src/"],
    [" src/a.ts", "src/a.ts"],
    ["./", "."]
  ])("%s is %s", (written, plain) => expect(plainPath(written)).toBe(plain))

  it.each([
    ["src/money/pay.ts", "src/money/"],
    ["src//money/pay.ts", "src/money"],
    ["src/", "src/money/pay.ts"],
    [".", "src/money/"],
    ["**/pay.ts", "src/money/"],
    ["src/**/pay.ts", "src/money/"],
    ["src/*/pay.ts", "src/money/"],
    ["src/m*", "src/money/"],
    ["src/*", "src/money/pay.ts"],
    ["src/money/pay.ts", "**/pay.*"],
    ["pay.ts", "**/pay.ts"],
    ["lib/p*.ts", "lib/*y.ts"],
    ["pkg/one.two", "pkg/one.two/keys/a.ts"]
  ])("%s meets %s, both ways", (a, b) => expect([pathsMeet(a, b), pathsMeet(b, a)]).toEqual([true, true]))

  it.each([
    ["src/dates.txt", "src/money/"],
    ["src/moneybox.ts", "src/money"],
    ["docs/**", "src/money/"],
    ["**/*.md", "src/pay.ts"],
    ["src/*.ts", "src/money/pay.ts"],
    ["lib/a*.ts", "lib/b*.ts"]
  ])("%s does not meet %s", (a, b) => expect([pathsMeet(a, b), pathsMeet(b, a)]).toEqual([false, false]))

  it("a file that is there is inside a folder or a pattern, and never the other way", () => {
    expect(isInside("src/money/pay.ts", "src//money/")).toBe(true)
    expect(isInside("secrets.ts", "**/secrets.ts")).toBe(true)
    expect(isInside("Makefile", "**/pay.ts")).toBe(false)
    expect(isInside("src", "src/money")).toBe(false)
  })

  it("a document is a `.md`, or what is in `docs/` or in `documents`", () => {
    expect(["README.md", "docs/a.txt", "manual/a.txt", "src/a.txt"].map((file) => isDocument(file, ["manual/"]))).toEqual([true, true, true, false])
  })
})
