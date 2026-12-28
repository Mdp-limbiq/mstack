---
says: Take a project to another level when the owner says so, with the interview of the new level and what is missing as requests
---
# Changing the level of a project

**When.** The owner says that the project goes to another level: an Experiment becomes a Pilot, or a Pilot becomes a Product. Only the owner decides it, and only the owner starts it. The level never goes up because the work grew.

There is one approval. The summary of the interview is shown to the owner as the decision that sets the level, once.

1. **The controller does the interview of the new level,** with the guide `interview`, and only with what was not asked before. Read first the summary of the first interview, in the controller's folder, the product sheet and the decisions. From an Experiment to a Pilot it asks the environments.
2. **It writes the summary and sends it to the general CTO,** in a message, before the owner approves anything: what the owner said, the level and, where they were asked, the environments.
3. **The general CTO makes it a decision,** with `ask_owner`: the summary is its case, and each option has the level that it gives, in `sets`. That is how a level is recorded.
4. **The controller shows that decision, and the owner's yes approves the summary and sets the level** at that moment. The controller keeps the approved summary in its folder. The general CTO writes the level and the environments in the record of the project, with `record_put`. New work follows the new rules from then on, and what is missing is done beside it.
5. **The general CTO compares the summary with what is built,** and lists what is missing for the new level: each line with what the user gets and what it costs in money. It sends the list to the controller.
6. **The controller shows the list,** and the owner says which lines to do.
7. **Those lines become requests** like any other. The rest is left, and written down.

**How to know that it worked.** The owner said yes once to the level, and chose from one list. Nothing was rebuilt that the owner did not ask for.
