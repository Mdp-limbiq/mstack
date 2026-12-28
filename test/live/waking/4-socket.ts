import { runTrial } from "./run.ts"
import { socket } from "./trials.ts"

// What is written in the socket of a chat of Claude starts a turn, with each way to give permission.
runTrial({ chat: ["asks", "bypass"] }, ({ chat }) => socket(chat))
