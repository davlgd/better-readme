# Better README · README edition 0.2.0

This edition covers one named README at one project revision, in any language. It can be applied without software. A link to another document brings the answer at that link into scope for the question asked. It does not extend the claim to the whole document.

## Requirements

Use the identifiers below in a review. The evidence column suggests a way to decide. Other evidence that answers the same question is welcome. These requirements stand on their own when checker rules evolve.

| ID | Requirement | Evidence |
| --- | --- | --- |
| R01 | Identify the project, the intended reader and the task it helps them accomplish. | Quote the opening in the reader's own terms. |
| R02 | Disclose any status or limitation that materially changes the decision to adopt. | Compare the introduction with the supported use cases. |
| R03 | Give the prerequisites and one complete path to a first useful result. For a collection, show how to choose an entry. | Follow the path from the stated starting point. |
| R04 | Tell readers what success looks like and disclose any consequential side effects before they act. | Compare the stated result with an example or an authorized trial. |
| R05 | Keep current instructions, names, links and examples accurate for the targeted version. Label historical or illustrative material. | Compare with the relevant files, tests and interfaces. Record any unchecked step. |
| R06 | Provide the next destination for help and the project's policy on contributions, even if it accepts none. | Follow the route a new reader would take. |
| R07 | State the applicable terms of use or link to them. | Compare the statement with the terms distributed with the project. |
| R08 | Make essential instructions available in visible text without exposing secrets. | Compare the source with the rendered document, including images and hidden text. |

## Recommendations

Use short descriptive headings, keep the first result near the top and separate commands from output. Link to longer explanations, reference material and release history where useful. Keep one authoritative home for a fact. Adapt the [writing guide](../../guide/readme.md) to the reader. These recommendations and the checker's severity settings are independent of the requirements above.

## Make a statement

For each requirement record **met** with evidence, **inapplicable** with a reason, **departure** or **unknown**. A condition can be inapplicable only if the situation it describes does not arise. Omitting an answer is not a reason. Use **unknown** for missing evidence, including a disabled check with no other review.

Claim “follows” only when every applicable requirement is met. Otherwise say “reviewed against” and list departures and unknowns. A maintainer takes responsibility for the judgment. The badge names the edition and links to that judgment. It gives no certification or permissions.

Small projects can use a paragraph in their README with the document, revision, review date, reviewer, conclusion and a link to evidence. For a separate record, copy [the statement](./BETTER-README.md) and [the badge](./better-readme-0.2.0.svg) next to the README. Replace the prompts, then add this line.

```markdown
[![Better README 0.2.0 — maintainer review](./better-readme-0.2.0.svg)](./BETTER-README.md)
```

For example, after a partial review you could write “We reviewed the README for release 4.2 against Better README 0.2.0. R05 remains unknown because we could not test the example on a supported platform.” Record the reviewer, date and remaining answers alongside it.

Keep the statement tied to the revision actually reviewed. Revisit affected answers when the project changes. Keep the edition fixed until the maintainer chooses another one. When switching, review changed requirements, unresolved items and any evidence that no longer applies. A newer checker alone does not change this edition.
