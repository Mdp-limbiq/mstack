import { Effect } from "effect"
import { openGuide } from "../core/guidance/guides.ts"
import { guide } from "../core/program/contracts/guide.ts"
import { Place } from "../core/program/place.ts"
import { program } from "../core/program/contract.ts"
import { layer as layerFiles } from "../platform/files.ts"

/** The owner's chat is not in dsh, and opens its guides from here. */
export default program(guide, {
  only: {
    run: ({ id }) => Effect.gen(function*() {
      const controller = yield* (yield* Place).controller
      return yield* openGuide(id, controller?.isPortfolio ? "portfolio-controller" : "controller")
    })
  }
}, layerFiles)
