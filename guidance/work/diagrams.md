---
says: Show an architecture to the owner with diagrams and one HTML page, made with diagram-design
---
# The diagrams and the page of an architecture

**When.** An architecture goes to the owner in a Pilot or a Product. In an Experiment it is text and nothing is drawn.

The diagrams are made with `diagram-design`, a skill of the owner, in its skin `mstack`: grey and black, with no colour. Nobody changes that skin.

## Who does what

- **The architect** says, in its first page, what each diagram has to show: its kind, its parts, what goes from one to another, and the one thing that the owner should see in it. In words, with no drawing.
- **The controller** makes the diagrams and the page in its folder, and shows them. The skill is in the owner's home, where the owner's chat can read it and the session of a role cannot.
- When the project has a copy of the skill in its own repository, the architect makes them itself, in the same way, and gives their paths in that page.

## Which diagrams

As few as say it. A diagram is worth it only where a paragraph cannot say the same.

1. **The whole, in one:** the parts of the product, who uses each one, and what goes between them. Always.
2. **What changes:** before and after, when the architecture changes something that runs.
3. **One for each critical point,** only when its order in time or its states are what matters: a sequence, or a machine of states.
4. **Where it runs:** the environments, by their names, and what is in each one. Only when the project has more than Development.

## How

1. Open the skill and follow it as it is written: it has the kinds of diagram, the measures and its own checks. Do not draw by hand what it has a kind for.
2. Each diagram is one HTML file that needs nothing else. Use the words of the product, and never an internal name.
3. Join them in one page: a title, what is built in three lines, each diagram with one sentence above it that says what to look at, and the doubts at the end, as a list.
4. Open the page and look at it before you show it: no text over another, nothing cut, and it reads on a telephone.
5. Show the owner the path of the page and, in the chat, the first diagram. The words that close the architecture are the owner's, about its text: the page helps to read it and decides nothing.

**How to know that it worked.** The owner could say what will be built, and what was in doubt, by looking at the page for two minutes.

`diagram-design` is by Cathryn Lavery (MIT), with the skin of mstack.
