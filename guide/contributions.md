# From a question to a reviewable change

The README tells a reader where to start. CONTRIBUTING explains what to do next. A small project can keep both paths in one file. Use the [outline](../templates/outline-contributing.md) when setup, review or policy needs more room.

## Choose a route

Tell readers which channels someone monitors and what belongs there. Put the private reporting route before the public form. If a report could expose a vulnerability or personal data, stop and use the project's published private process. If there is none, seek a private route before sharing details. Use invented sample data. Remove credentials, account names and private paths from logs.

| Reader's goal | Ask for | Leave out |
| --- | --- | --- |
| [Report a bug](../templates/issue-bug.md) | Version, minimal steps, expected and actual results | A proposed fix when the cause is unknown |
| [Request a change](../templates/issue-feature.md) | Who is blocked, why and what success would look like | A mandatory implementation plan |
| [Ask a question](../templates/issue-question.md) | The task, the source consulted and the missing decision | A reproduction for a question about policy |

For instance, “Can I use a relative output path in a scheduled job? The reference only shows absolute paths.” is a question. “I need one configuration for several machines. Accept a path relative to the configuration file.” is a request with a testable outcome.

For a structured form, ask for a minimal case before offering optional context. Adapt this example to the form system you use. The checker reads the Markdown text supplied to it. It cannot tell which fields a hosting service requires.

```yaml
name: Report a bug
description: Share a minimal example with public sample data
body:
  - type: textarea
    id: steps
    attributes:
      label: Version and reproduction steps
    validations:
      required: true
  - type: textarea
    id: outcome
    attributes:
      label: Expected and observed results
    validations:
      required: true
```

## Get ready to change the project

Say which changes can start with a patch and which need a discussion or prior approval. Identify who decides. Link to the prerequisites and installation, then give the working directory, setup, checks in order and the result of a clean run. Call out credentials, writes and costs before a command that needs them.

Describe the target branch, commit convention and any required sign-off. Identify who reviews the patch and how to ask for a follow-up. Give a response time only when someone has agreed to it. State the actual policy on assisted contributions, including disclosure, responsibility and exceptions. Leave an undecided policy with the maintainers.

For Better README, start at [the contribution guidelines](../CONTRIBUTING.md). Use the same [local checks](../CONTRIBUTING.md#check-your-change) as the test workflow. Run both even when the change affects only a document. The [submission section](../CONTRIBUTING.md#submit-a-change) lists decisions that require an agreement.

## Show what changed

Use a [one-line pull request](../templates/pull-request-short.md) for a small correction. For example, “The setup link led to an old heading. I changed its anchor and followed the rendered link to the install steps.” Leave out empty sections.

Use the [longer outline](../templates/pull-request.md) when a reviewer must judge a trade-off. This fictional example follows the same issue through review.

**Report**

> On release 4.2, create an empty sample folder. Run `indexer count sample` from its parent. I expected a count of zero and a successful exit. The command printed zero but returned status 2.

**Proposed change**

> A scheduled import stops when a folder is empty. The change returns success for an empty, readable folder. An unreadable folder still returns status 2. A script that relied on the old status for an empty folder needs to inspect the count.
>
> I reproduced the failure locally, added a test and ran it on an empty folder and one with two files. Both passed after the change. I updated the exit status table. I could not reproduce a permission failure on this machine. Please review that branch separately.

The second paragraph distinguishes a test result from a request for review. A screenshot or a green badge alone would leave the cases unclear.

## Check a draft offline

Try a local review from the root of a Better README checkout. Copy the [bug template](../templates/issue-bug.md) to a new file named `.drafts/report.md`. This repository ignores the `.drafts` folder. Use public sample data even for this exercise.

```bash
node bin/betterreadme.mjs --draft .drafts/report.md --fail-on warning .
```

An unchanged copy produces two prompt warnings and exit code 1. Replace both prompts and rerun. Check the report for any other findings. The default failure threshold is `error`, so a warning alone normally leaves exit code 0.

For another project, pass its directory in place of the dot. Repeat `--draft` for separate files. Use project-relative paths with forward slashes and exact case. Avoid parent segments, colons, control characters and the `.git` folder. Give each file one role. A typed document takes precedence over a plain `include`. Keep the roles of the README, CONTRIBUTING and instruction files.

To require a template, list it in `documents` in the project's `.betterreadme.json`. A missing file, a symbolic link or a repeated selection in `documents` is a configuration error. A project that uses another process can omit this key.

```json
{
  "documents": [
    { "kind": "template", "path": "forms/bug.md" }
  ]
}
```

Use `"kind": "draft"` in a local configuration for a draft you check often. Keep personal paths out of shared configuration. They would make a fresh checkout fail.

Keep fixed notices from the form in the draft. The paragraph duplication rule skips drafts. Use full links for readers outside the checkout and check the final destination before submitting. The checker accepts these links in both roles without fetching them. Local links resolve from the file's folder and tasks use the repository manifest. A renamed test script can break instructions in either a template or a draft.

The JSON field `documents` lists each checked file with its kind, including the README and instructions. Filter for `template` or `draft` when reviewing submissions. A standalone `[[fill: …]]` line is a warning in a draft. Read the actual answers before sending anything. The checker never opens an issue or submits a change.
