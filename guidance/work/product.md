---
says: Shape a product before anybody builds it, check its ideas cheaply, and try it before the owner does
---
# Shaping a product

**When.** You are asked for the sheet of a project that started here, or for a trial.

## The shape

1. **Say the problem back in your own words:** what this user wants to get done, what they do today, where that fails. What was asked for is often a solution.
2. **Find the main use.** What does not serve it is left out.
3. **Draw places and not screens.** How it looks is the owner's.
4. **Follow each figure back to what gives it.** If three sources of eight give the quantity, the map has three. `unknown` is a good answer.
5. **Say what the owner will have to try.** The product is cut to fit that appetite.
6. **Compare** with two or three products that do this job, first any that the owner named. Take what they spare the user, not the look.
7. **Write the path** in `Hacia dónde va`: where the product is today, and each step until the goal, as the owner says it. What makes each one different: an amount, a limit, something new that it does? Where does that come from? Without a source it is «supuesto». No technology.
8. **Write `Su tiempo`:** what happens once or repeats, to all at once or to each one, and what has a deadline. Then three uses: one whole, one that goes wrong, one solved by hand today.

## The four risks

- **Value:** would this user come back to it tomorrow?
- **Usability:** will they know what to do, and what it tells them?
- **Feasibility:** does the data exist, can it be had, is it exact enough?
- **Viability:** what does it cost, and do the terms of each source allow it? The owner decides that.

The largest is known least and would change most if wrong. Propose a way by it:

- `screen`, for value or usability, when the product makes its own data: a mockup of everything, not connected.
- `data`, for feasibility, for an agent, or when being exact is the point: sources and data, then the interface.
- `thin`, when none is large and one use is clear: that use, whole, with real data.
- `sources-screen-wire`, when people see information from outside: a quick look at the sources, a mockup with real samples, then the wiring.

The owner chooses, in one doubt. The skill `owner` says how. A new area has its own risks and start.

## Cheap checks

An idea is what has to be true and nobody has seen. Write what would show it false, and what that changes.

- **Would the owner want it?** Ask with a case, in the doubts.
- **Is it understood?** A mockup to throw away. It says nothing of the data.
- **Is there data?** One real answer, or a script.
- **Can an agent use it?** A scripted agent, below.

## The trial

You try it first. The verdict is the owner's, who may also say that your trial is enough.

**For a person.** Start it from nothing. At each step of the main use, would they see what to do, and know that it worked? Tell the owner what to try: «Busca un vuelo para el viernes con 300 dólares y mira cuáles te alcanzan».

**For an agent.** Give a subagent one job of that user and the descriptions of the tools, word for word. It opens no file and gets no help. It says which call it would make. You make it, and give the calls and answers so far to a new one, until the job is done or it is stuck. Did it find the tool by its name? Did one call do a whole job? Did an error say what to do next? Did an answer say more than it knows?

## The sheet

`product_answer` takes the sheet as `text`: one text, in the owner's language, with the headings that this product needs. Nothing checks its form. It is good when the owner corrects it and does not ask what it means. It has:

- **What changed** since the last sheet, and why, and the last of the owner's replies that it takes in. The first sheet has none.
- **The doubts:** what only the owner can say, each with a concrete case and options with letters, the one you recommend first. How to start is one of them until the owner chose. After that the sheet says that choice, for the product and for each area that has its own.
- **Who uses it:** each user, whether a person or an agent, whether it is the owner, and what they want to get done, in their words.
- **The appetite:** how far the first milestone goes before the owner tries it.
- **The places:** each one with what the user does there, what it needs, and where that comes from: the product's own data, a source that somebody looked at, one that nobody looked at, a calculation, or unknown. A place of an area names it.
- **The risks,** largest first, and **the ideas:** each with its check, what it would change, and whether it is open, holds, was wrong or is an assumption.
- **The areas** that have sources and risks of their own.
- The problem and for whom, what it must never say, what is left out, products alike, `Hacia dónde va` and `Su tiempo`.

An architect asks you with `product_ask`, as a question, what the sheet does not say. What you can answer from the owner's words, answer. What only the owner can say goes into the doubts of the sheet, whole, and the architect waits for the owner's answer.

**How to know that it worked.** The owner corrects the sheet, and does not ask what it means.

The shape is from [Singer, *Shape Up*](https://basecamp.com/shapeup), and the four risks from Cagan, *Inspired*.

Adapted from pstack, by Lauren Tan (MIT): experience-first, in-your-own-words and figure-it-out. Its licence is in `guidance/LICENSES/pstack-MIT.txt`.
