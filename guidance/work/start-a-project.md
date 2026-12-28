---
says: Give the first milestones of a new project or area the shape of the way to start that the owner chose
---
# How a project starts

**When.** The owner closed the sheet of a new project, or one that opens an area. The sheet says which way the owner chose: `screen`, `data`, `thin` or `sources-screen-wire`. Each area has its own. Before the close there is nothing to plan.

## Whatever the way is

1. **Read the sheet:** the way to start that the owner chose, each place, and what is left out. Do not rebuild a place that works.
2. **Replace `m1`** with the milestones for that way, using `record_put`. The title says what the user can do, and `done_when` what shows it. Write two; what you learn shapes the next ones.
3. **Write items** as the skill `plan` says. Log the classification and send it to the controller as a note: nothing waits for it. Before `request_take`, set to `blocked`, with `blocked_by`, the implementation items that wait for an architecture or a probe. Run needed probes while they wait. A throwaway mockup can be a probe; connecting it to real data is implementation.
4. **In a new project nothing is built before the owner's words close its architecture.** New means its first request, while the owner closed no architecture of the project. Every implementation item stays `blocked`, whatever its risk, with the `ask_owner` id in `blocked_by` (and the item in `blocks`). Above an Experiment that architecture is the target, and it is always required. In an Experiment it is the basic one: only the first change opens, `opens: cto` and never `opens: itself`, with "basic architecture first" in its goal, put there by who writes the goal. A throwaway mockup or a probe may run meanwhile.
5. **Open implementation** only after the owner's words of step 4, any architecture required by `plan` is decided, and any needed probe result is recorded. Only the CTO clears `blocked_by` and marks the item `open`. Use `opens: itself` only if the goal and files are written and the item can start alone. In `m2`, the line CTO also waits for `m1` to close or its trial to be asked. For other holds, write in `blocked_by` the `ask_owner` id (with the item in `blocks`), `product/<id>`, or what `research_ask` or `architecture_ask` must answer.
6. **A milestone ends when it was used.** When its items are done, ask its trial with `product_ask`, for a `trial`, if it changed what a user does, and go on with the next one. The owner tries it, or says that the trial of the role is enough: close it with those words as its evidence. What is missing is a request.

A source that costs money, or whose terms are in doubt, is the owner's, and the item that needs it waits.

Below, Ana plans dinners. The rest of an item is as always.

## `screen`

Nobody knows yet if it is of use or understood. The whole interface comes first, with nothing connected: one item for each place, in a folder to throw away. How it looks is decided by the owner, with pictures. Meanwhile, `research_ask` for what each place will need.

~~~yaml
milestones:
  - { id: m1, title: Ana usa el prototipo, done_when: [Ana hizo su tarea en el prototipo y dijo qué cambia] }
  - { id: m2, title: El prototipo trabaja con sus datos, done_when: [Ana hace la misma tarea con sus datos] }
items:
  - { title: "El menú, en el prototipo", milestone: m1, state: open, opens: itself, kind: question, touches: [labs/menu] }
  - { title: "El menú, con sus datos", milestone: m2, state: blocked, blocked_by: la aprobación de la arquitectura, opens: cto, kind: feature }
~~~

If architecture is required, `m2` begins with `architecture_ask`, from the approved mockup and the sheet, and its items wait. Then place by place.

## `data`

Nobody knows yet if the data exists or is exact, or the user is an agent. First the core, with the tools of an agent if it has one. Ask about all the sources at once with `research_ask`. If required, use `architecture_ask` with the findings and wait for approval.

~~~yaml
milestones:
  - { id: m1, title: El núcleo responde bien, done_when: [Tres semanas de Ana dan la misma lista que la hecha a mano] }
  - { id: m2, title: Ana lo ve en una pantalla, done_when: [Ana hizo su tarea en la pantalla con datos reales] }
items:
  - { title: La lista de compras de una semana, milestone: m1, state: blocked, blocked_by: las respuestas sobre las fuentes y la arquitectura, opens: cto, kind: feature }
  - { title: "La pantalla del menú, para probar", milestone: m2, state: open, opens: cto, kind: question }
~~~

In `m2` try a throwaway screen with samples from the core. Then connect it as a `feature`.

## `thin`

No risk is large and one use is clear. One item goes from the user to the data, whole, with real data. Use `architecture_ask` if required. Check the result of any needed probe before opening it.

~~~yaml
milestones:
  - { id: m1, title: Ana arma la cena de un día, done_when: [Ana eligió una receta y vio sus cantidades reales] }
  - { id: m2, title: Ana arma toda la semana, done_when: [Ana tiene su lista] }
items:
  - { title: "Armar una cena, de la pantalla al dato", milestone: m1, state: blocked, blocked_by: la prueba y la arquitectura de recetas, opens: cto, kind: feature, touches: [src] }
  - { title: El segundo día, milestone: m2, state: blocked, blocked_by: la aprobación de la arquitectura para el segundo día, opens: cto, kind: feature }
~~~

Each milestone after it is one more use. If architecture is required, `m2` begins with `architecture_ask` for the second day, and its items wait.

## `sources-screen-wire`

People will see information from outside, and both things are in doubt. First a short look: one question for each family of sources, all at once with `research_ask`, each saying in its text when it is enough, as below. Then the mockup, with real samples of what was found. Each figure in it says its row of the places of the sheet.

~~~yaml
enough: you can say what each place can show
milestones:
  - { id: m1, title: Ana usa el prototipo con muestras reales, done_when: [Ana hizo su tarea en el prototipo y dijo qué cambia] }
  - { id: m2, title: El prototipo está conectado, done_when: [Ana hace la misma tarea con los datos de hoy] }
items:
  - { title: "El menú, en el prototipo", milestone: m1, state: blocked, blocked_by: lo que se encuentre en las fuentes, opens: cto, kind: question }
  - { title: "El menú, conectado", milestone: m2, state: blocked, blocked_by: la aprobación de la arquitectura, opens: cto, kind: feature }
~~~

If architecture is required, `m2` begins with `architecture_ask` for the data, and its items wait. Then screen by screen.

## When it changes

- **A source gives less than the sheet says.** Write it in the item of that place. If it changes what the place can show, ask with `product_ask`, for a `question`. If the sheet is wrong, it is the owner's: a decision, or a request that you take to the sheet with `product_ask`.
- **A new area** has milestones of its own, in the shape of its own way to start. Where they go among the others is the owner's.
- **The owner starts another way.** Write again the milestones that are not done. What was merged stays.

**How to know that it worked.** The largest risk of the sheet has its answer when `m1` ends, and not later.
