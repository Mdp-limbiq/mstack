import { Result, Schema } from "effect"
import { decodeWith, encodeWith, parseYaml, printYaml } from "./codec.ts"
import { Refused } from "./errors.ts"
import { Sha256, Text } from "./ids.ts"
import { isJustText, longestBody, messageKinds } from "./messages.ts"
import type { MessageBody, MessageKind } from "./messages.ts"
import { refuseSecrets } from "./secrets.ts"

// The body of a message as text, to put it on the board and to read it from there.

/** What travels in place of a body that is too long. */
export const BodyFile = Schema.Struct({ file: Text, sha256: Sha256 })
export type BodyFile = typeof BodyFile.Type

/** The body as it is read on the board: a text as it is, and the rest as YAML. */
export const printMessageBody = <K extends MessageKind>(name: K, body: MessageBody<K>): Result.Result<string, Refused> =>
  Result.map(encodeWith(messageKinds[name].body as Schema.Codec<unknown, unknown>, "message-schema")(body), (encoded) =>
    isJustText(name) ? (encoded as { readonly text: string }).text : printYaml(encoded)
  )

export const readMessageBody = <K extends MessageKind>(name: K, text: string): Result.Result<MessageBody<K>, Refused> =>
  Result.flatMap(isJustText(name) ? Result.succeed<unknown>({ text }) : parseYaml(text), (value) =>
    decodeWith(messageKinds[name].body as Schema.Codec<MessageBody<K>, unknown>, "message-schema")(value)
  )

export const printBodyFile = (file: BodyFile): string => `file: ${file.file}\nsha256: ${file.sha256}\n`

/** The file that a text of the board points to, or nothing when it is a body. */
export const readBodyFile = (text: string): BodyFile | undefined => {
  const match = /^file: (.*\S)\nsha256: ([0-9a-f]{64})\n$/.exec(text)
  return match === null ? undefined : { file: match[1] ?? "", sha256: Sha256.make(match[2] ?? "") }
}

/** What is refused in any text that goes on the bus. */
export const refuseMessageText = (text: string): Refused | undefined =>
  refuseSecrets(text) ??
  (text.length <= longestBody
    ? undefined
    : new Refused({ rule: "message-too-long", says: `it has ${text.length} characters`, satisfy: `Write ${longestBody} at most, and put the rest in a record or a file` }))
