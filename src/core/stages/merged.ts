import { stage } from "../services/stages.ts"

export default stage({
  name: "merged",
  holds: ({ change }) => change.state === "merged",
  since: ({ change }) => change.ended_at ?? change.opened_at
})
