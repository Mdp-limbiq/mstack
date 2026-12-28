// What each application writes on the standard input of a hook. What mstack does not read is here too, because it has to pass.

const claude = {
  transcript_path: "/Users/ana/.claude/projects/-Users-ana-facturas/5f2c.jsonl",
  cwd: "/Users/ana/facturas",
  permission_mode: "default",
  model: "a-model"
}
const codex = { ...claude, transcript_path: null, turn_id: "0199-turn" }

const shell = (command: string) => ({ id: "b1", type: "shell", status: "running", description: "Wait for mstack", command })

export const told = {
  claude: {
    start: (session_id: string, source = "startup") => ({ ...claude, session_id, hook_event_name: "SessionStart", source }),
    prompt: (session_id: string, prompt = "¿Cómo va?") => ({ ...claude, session_id, hook_event_name: "UserPromptSubmit", prompt }),
    stop: (session_id: string, answer: string, tasks: ReadonlyArray<unknown> = [shell("mstack wait")], active = false) => ({
      ...claude,
      session_id,
      hook_event_name: "Stop",
      stop_hook_active: active,
      last_assistant_message: answer,
      background_tasks: tasks,
      session_crons: []
    })
  },
  codex: {
    start: (session_id: string, source = "startup") => ({ ...codex, session_id, hook_event_name: "SessionStart", source }),
    prompt: (session_id: string, prompt = "¿Cómo va?") => ({ ...codex, session_id, hook_event_name: "UserPromptSubmit", prompt }),
    stop: (session_id: string, answer: string | null, active = false) => ({
      ...codex,
      session_id,
      hook_event_name: "Stop",
      stop_hook_active: active,
      last_assistant_message: answer,
      workspace_roots: ["/Users/ana/facturas"]
    })
  },
  shell
}
