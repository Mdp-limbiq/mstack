import { Schedule } from "effect"
import { lookAtChecksTime } from "../../../core/operators/checks-time.ts"
import { fiber } from "../../../core/services/fiber.ts"

export default fiber({
  name: "checks-time",
  holds: "the figure of each week on the time of the checks",
  every: (hours) => Schedule.spaced(hours.checks_minutes * 60_000),
  run: lookAtChecksTime
})
