import { stage } from "../services/stages.ts"

export default stage({
  name: "abandoned",
  holds: ({ change }) => change.state === "abandoned",
  since: ({ change }) => change.ended_at ?? change.opened_at
})
