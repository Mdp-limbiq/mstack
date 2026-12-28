import { Schedule } from "effect"
import { fiber } from "../../../core/services/fiber.ts"
import { saveAll } from "../save-all.ts"

export default fiber({
  name: "save",
  holds: "the copy of what the roles write and did not commit",
  every: (hours) => Schedule.spaced(hours.save_minutes * 60_000),
  run: saveAll
})
