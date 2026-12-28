import { Effect } from "effect"
import { serveProducts } from "../../../core/serve/watch.ts"
import { fiber } from "../../../core/services/fiber.ts"
import { layerPlatform } from "../../../platform/layer.ts"
import { layerPorts } from "../../../programs/serve/ports.ts"
import type { Host } from "../host.ts"

export default fiber<Host>({
  name: "serve",
  holds: "the products of the changes that are running",
  // In a pause nobody works, and what runs can still be ended
  while_paused: true,
  run: serveProducts.pipe(Effect.provide(layerPorts), Effect.provide(layerPlatform))
})
