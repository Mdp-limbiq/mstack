---
says: Interview the owner before a project or a request starts, one question at a time, each with a recommendation
---
# Interviewing the owner

**When.** A project starts, the owner asks for something, or the level of a project changes. The interview is the first step, always. What is being built says how long it is.

## How long

- **Product:** exhaustive. Every branch, until nothing is assumed.
- **Pilot:** complete. Every subject below, once.
- **Experiment:** short: only what the first request cannot go without. With a direct instruction of the owner there is none: say back what you understood, and go on.

## The method

What is asked is a tree of decisions: each one opens the ones that hang from it. The frontier is every decision whose earlier ones are settled, that is, what you can ask now without guessing an answer that you have not heard.

1. **One question in each message, and wait.** Take it from the frontier. Never two, also when one does not depend on the other.
2. **Each question has your recommendation.** Options with a letter, each on its own line, the one that you recommend first, with what it costs or gives up in one line. Word it so that "yes" takes your recommendation.
3. **A fact is yours to find.** What a file, a record, the code or a page answers, look it up, or give it to a subagent, and do not ask it. Go on meanwhile with the questions that do not wait for it.
4. **A decision is the owner's.** Put each one to them and wait. «No lo sé» is an answer: write it as a doubt. What talking cannot settle, such as how something looks, is written as something to try, and never guessed.
5. **Draw the tree again after each answer.** An answer settles one decision, opens others and may close a branch. Never ask what an answer made pointless.
6. **Plain words.** Ask about what happens to who uses the product, and not about how it is built. A technical thing goes by its proper term, in English.
7. **It ends when the frontier is empty:** every branch visited, every fact looked up, nothing assumed in silence.
8. **Close with a summary:** a short list of what was settled, what is left out and the doubts that stay open. The owner approves it or corrects it. A "yes" approves the summary and nothing else: nobody acts on it until the next step is confirmed.

## When a project starts

Ask these first, in this order, one in each message:

1. **What is being built: an Experiment, a Pilot or a Product?** An Experiment has to teach something soon. Real people use a Pilot. A Product is what the business runs on.
2. **Is it a new project, or one that exists?** For one that exists, open the guide `adopt-a-project`.
3. **Which roles, and which model and effort for each one?** The owner chooses. Ask one role in each message: the models of `mstack account list` with letters, and the effort with it. The pool is the one that serves that model in that list: ask which only when more than one does. Never choose a model yourself. In a project that exists, ask it now only for the three roles of the audit: the guide `adopt-a-project` has it.
4. **Where does the team work?** On this computer, or on a server.
5. **In a Pilot, which environments?** A. Development, Staging and Production. B. Development and Production. C. Only Development. An Experiment has only Development, and it is not asked. In a Product the infrastructure CTO proposes them in the architecture.

**When `mstack init` runs, and where each answer is kept.** This guide and `mstack account list` work before init. `mstack account model` needs a project.

- **A new project:** ask 1, 2, 4 and 5 first. Then ask what `mstack init` needs and nobody said yet, one in each message: the name of the project, its goal (what problem it solves, and for whom), and when it is good enough (what will show that it works). Invent none of them. The language is the one that the owner writes in, in two letters. Then write the file of the project, with the name, the goal, when it is good enough, the level, the language and the environments, and run `mstack init` with it, where the team works. Ask 3 right after it, and write each answer with `mstack account model`, with the owner's words. `mstack init` gives the general CTO a first row so that the project can start; the owner's answer replaces it. A role with no model waits, so no request is confirmed before 3 is answered.
- **A project that exists:** ask 1, 4, 5 and, for the roles of the audit, 3. Its name, its goal and when it is good enough are not asked: the controller reads them in the project, as the guide `adopt-a-project` says.
- **Nothing is pushed without the owner's yes.** If the repository has a remote, ask before `mstack init` whether the team's work is sent to it, with its name and what would go there: the base after each merge, the branch of the records and the commits of each open change. With a yes, write `push: <remote>` in the file of the project. Without one leave it out: `mstack init` writes `push: none` in `mstack.yaml` and nothing leaves the computer. A later yes goes there, in `merge.push`, by a change that the owner asked for.
- **A project that has mstack already:** ask in the order above, one in each message.
- **Where they stay:** the level and the environments, in the record of the project. The roles with their model, effort and pool, in the same record, with the owner's words in the decision log. Where the team works, in the registration of this chat.
- **The summary that the owner approved** stays in a file of the controller's folder, with its date, as the owner approved it. The guide `change-level` reads it. What it says about the product goes also in the first request.

Then the subjects of the project, as deep as what is being built asks:

- What problem it solves, and for whom.
- What the user does, step by step.
- What is left out.
- What data it needs, and where it comes from.
- What costs money.
- How far it should go, and which is the first stage.

## When the owner asks for something

Ask until you can say what will be different for the user, what will be seen when it is done, and what is left out. In a project that runs, a small request may need no question: say it back.

**How to know that it worked.** The owner approved a summary where nothing is yours: each line is something that the owner said or chose.

Adapted from grilling, by Matt Pocock (MIT). Its licence is in `guidance/LICENSES/grilling-MIT.txt`.
