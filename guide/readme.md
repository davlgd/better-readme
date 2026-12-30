# Write the first page a reader needs

A new reader is deciding whether to spend time on your project. Give them a reason to try it, a way to tell whether it worked and a way out if it didn't. You can do this review on paper.

## Start with a decision

Write the first two sentences before choosing headings. Name the reader, the job and one limit that would change someone's decision. Put badges below that explanation. If a reader has to follow a link to learn what the project does, bring that answer back.

> Before — “A fast, flexible tool for modern teams.”
>
> After — “Better README helps maintainers write and review project documentation. Its offline checker can find a missing task, but only a reader can judge whether the example teaches the right thing.”

The second version gives a maintainer both a use and a limit. The speed claim in the first would need a measurement and a comparison.

## Show one result

Pick one supported path from the reader's starting point. Name the working directory, prerequisites and any permanent effect before the first command. Keep optional choices below the first result. Put output in a separate block. Explain a failure the reader can fix.

For Better README, start at the root of a clean checkout with [the required runtime](../README.md#requirements) installed. No dependency installation is needed.

```bash
node bin/betterreadme.mjs .
```

Read the last line. It should list the files checked and show zero errors and zero warnings. A missing security policy can produce an informational finding. If you see another project's files, check your working directory. An empty list of findings cannot tell you whether a new reader understood the instructions.

## Adapt the shape

These four examples are fictional. Use the same questions in any language. Keep the local names of sections and the project's existing order if the answers are easy to find.

| Project | Weak instruction | What to write instead | Why |
| --- | --- | --- | --- |
| Library | “Read the API.” | “After importing the parser, call `parseSize('2 KiB')`. It returns `2048` bytes. See the reference for fractional values.” | The input, output and unit expose an assumption the signature hides. Show the real import beside the call. |
| Command-line tool | “Run the scan.” | “From the project root, run `indexer list .`. Expect one path per indexed file. An empty directory prints no paths and exits successfully.” | Even an empty result has a meaning. Explain which operations write files. |
| Application | “Open the dashboard.” | “Open the sample workspace and choose **Preview**. The map shows two stations. No account is needed for the sample.” | A visible state makes the first attempt testable. Text also works without the screenshot. |
| Resource list | “Browse our links.” | “Start with the offline tools section. Entries marked ‘local’ can read a saved file without uploading it.” | A selection criterion is more useful here than an installation command. |

## Keep the path short

Start with the [minimal outline](../templates/minimal-readme.md). Use the [annotated outline](../templates/outline-readme.md) for a larger project. Link from the task to the relevant guide, from the first example to the reference, and from the version to the changes. Give questions and contributions a destination. State the license or the actual terms a reader needs to know.

Ask someone unfamiliar with the project to explain who it helps, point out one limit and obtain the first result. Record the first step where they had to guess. A successful command can still leave a reader wondering what happened. Change that step and repeat the exercise. If you only walked through it yourself, say so.

## Review with evidence

Use the [README edition](../editions/0.2.0/README.md) for a scoped statement. The [full catalog](../RULES.md) also contains checks for the surrounding repository. The groups below explain how to use them.

| Family | What to inspect | When to adapt |
| --- | --- | --- |
| `readme/` and README review questions | Compare the first screen and the shortest working path with the actual audience, state and constraints. | A list needs a route through its entries. A library may lead with a call. |
| `structure/`, `content/` and `style/` | Read headings as a table of contents and look for unfinished text. | Keep project wrapping conventions. English word counts are poor evidence in other languages. |
| `code/` and `consistency/` | Compare a literal example with its declared task, path or license. Trace shared facts to their owner. | A generated file or an optional extension may require separate evidence. |
| `links/` and `security/` | Inspect destinations, rendered text and source together. | Check external destinations separately. Never publish sensitive evidence. |
| `project/` and `contributing/` | Find support, terms, setup and review instructions. | Small projects may keep the answers together. |
| `agents/` and agent review questions | Identify which files apply, what they add and which checks enforce the boundaries. | A nested package may have its own procedures. |
| `meta/` and cross-document review | Read every suppression and compare the claims readers encounter. | An intentional exception needs a reason in the review. |
