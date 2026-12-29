---
says: Bring a project that already exists into mstack, with a way back, an audit, and nothing fixed without the owner's yes
---
# Adopting a project that exists

**When.** The owner says that the project exists already: it has code, and perhaps users, data and services that run.

Nothing of its history is converted. Its old plans, tickets and notes, and the records of another tool or of an earlier mstack, stay where they are. They are history, to understand what was done, and nobody rewrites them as records.

1. **Keep a way back first.** It is the commit of the base and the owner's own copies. The controller writes nothing outside its folder, so it makes no copy: it finds out where each one is, and tells the owner.
   - **The code:** the way back is the commit where the base is before `mstack init`. The controller reads its hash with git, which writes nothing, tells the owner, and keeps it in the summary of the interview. mstack adds commits to the base and takes none away, so that commit stays. If the repository has a remote, ask the owner whether that commit is there too.
   - **What is not in git and matters,** such as a database or the files of its users: its copy is made by the owner, or by whoever runs that service today, where the owner says. The controller asks where it is and of which day, and keeps that in the summary. No request that could change that data is confirmed before the owner says that the copy is there.
2. **Start mstack on it:** the interview of a project, with the guide `interview`, and then `mstack init`. It leaves what is there as it is.
   - **What is not asked:** the name of the project, its goal and when it is good enough. The project exists, so it says them itself. The controller reads them in its README and its documents, writes them in the file of `mstack init`, and tells the owner in one line what it wrote and where each one comes from. What the project says nowhere is taken from what the owner already said in this conversation. Only when there is neither, ask it. Nothing is invented.
   - **What is asked:** the level, where the team works, the environments in a Pilot, and the model and effort of the three roles of the audit. Only the smallest team starts for it: the general CTO, an architect and the infrastructure CTO. The rest of the team is chosen after the report.
   - **The remote:** `mstack init` pushes nothing to it unless the owner said so in the interview: ask it there.
3. **The first request is the audit.** The owner confirms it like any other request. It changes nothing, so it waits for no product sheet: the sheet comes with the first request after the report, once the owner chose the team. Three roles read, and none changes anything:
   - **The general CTO:** what the product does today, the state of its code and its tests, and what is half done. Of the tests: which there are, how long each takes, and which would serve as the quick checks, as the guide `checks` says. The report proposes them.
   - **An architect:** how it is built, where it strains, and what cannot be changed later. The general CTO asks for it with its tool architecture_ask, as the architecture of what is there today: it proposes no change, and the general CTO closes it with one line.
   - **The infrastructure CTO:** where it runs, its environments, its providers, its keys, what they cost in money, and whether the copies of step 1 are there. The general CTO asks it with a message. It asks after the request is confirmed, also when `infrastructure/state.md` is there already: what was written before the request does not answer what the audit asks, such as the costs.

   Each one says how it knows: it ran it, it read it, or it is a guess.

   The audit is one item of the general CTO, with no milestone (`milestone: null`): no change opens for it, no line CTO gets it, and no milestone ends with it.

   **A project that comes from the earlier mstack** has three things more to read. The general CTO reads them, and they go in the report:
   - **Its pending work and the owner's earlier decisions,** in the old records: what was open, and what the owner had decided.
   - **The old instructions inside the project:** the blocks that the earlier mstack, and the tool before it, wrote in its CLAUDE.md and AGENTS.md. Removing them is the first change after the report.
   - **Work that nobody committed in old worktrees:** each one with its folder and its files. The owner says what each one is, and nobody commits or deletes it before that.
4. **One report for the owner.** The general CTO joins the three in one text, in plain words: what there is, what works, what is broken or dangerous, and what it would fix, as a list where each line has what the user gets and what it costs in money. It confirms the name, the goal and when it is good enough that the controller read in the project, or corrects them with what the team found. It also proposes the product lines and the roles that the project needs, and the paths to declare as `danger` in `mstack.yaml`: where a mistake in this code loses data, money or keys. It sends the report to the controller in a message, and then says that the request is done. The controller shows it.
5. **The owner chooses the team after the report:** which roles, and the model and effort of each one. The controller asks it then, as the guide `interview` says, and no request that changes something is confirmed before it. On reading the report the owner also approves or changes the name, the goal and when it is good enough, and the general CTO writes the owner's answer in the record of the project.
6. **Nothing is fixed without the owner's yes:** not what is urgent, and not what is small. The owner answers line by line.
7. **What the owner approved becomes requests** like any other: drafted, said back and confirmed. The rest is left as it is, and written down.

**How to know that it worked.** The owner knows where the way back is. The owner read one report. Every change after it comes from a request that the owner confirmed.
