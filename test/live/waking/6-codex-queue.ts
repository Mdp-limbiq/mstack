import { runTrial } from "./run.ts"
import { codexQueue, states } from "./trials.ts"

// A line in the queue of Codex starts one turn, whatever the chat is doing.
runTrial({ chat: states, in: ["desktop", "terminal"] }, ({ chat, in: where }) => codexQueue(chat, where))
