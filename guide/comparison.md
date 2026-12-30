# Review a change without hiding old problems

A patch can remove a build task and leave the README untouched. Reviewers need to know which instructions stopped matching the project. Compare the two complete tracked revisions, then read the affected passages in context.

## Try it locally

Install Git and use a trusted copy of Better README with access to a commit and its parent. From the root of that copy, review the last committed change.

```sh
node bin/betterreadme.mjs --base HEAD^ --head HEAD --only-new .
```

Look for the two commit identifiers and the occurrence counts. The gate fails on a new error, including a new copy of an earlier error. Remove `--only-new` for the full list and a gate on all active findings in the head. Add `--explain` to see selections and existing findings.

For a separate project, run the checker from a trusted folder. Change both paths below to the project's root. Replace the local main branch with the local reference you intend to review against.

```sh
base=$(git -C ../project merge-base refs/heads/main HEAD) &&
  node bin/betterreadme.mjs --base "$base" --only-new --format json ../project
```

Use full commit identifiers, `HEAD`, or full local names starting with `refs/heads/`, `refs/remotes/` or `refs/tags/`. A parent walk such as `HEAD^` selects an earlier commit. The head defaults to `HEAD`. Both endpoints are resolved before listing either tree. Parent walks from the same reference use one starting commit. A common ancestor isolates the work on a branch. The checker accepts a restricted set of simple reference names. For a name with special characters, use `git rev-parse --verify` in the subject to get a full identifier first.

The checker never fetches history or switches branches. Make sure both commits and all their objects are already present. Listing the tree requires the size of every tracked blob, including files the checker will never open. A shallow checkout can lack the base. Neither staged changes nor uncommitted drafts belong to this comparison. Use the ordinary directory check for those.

## Trace a result

Suppose the first commit declares a task and two pages tell users to run it. The next commit removes the task. One cause now has two new locations. Editing one page to use a valid task leaves one existing occurrence and resolves the other. Deleting the manifest instead loses the evidence needed to decide.

| Status | Meaning | What to review |
| --- | --- | --- |
| `new` | No previous occurrence matched, or a suppression was removed. | Check the cause and every location in the head. |
| `existing` | The cause persists, possibly after a move. | Plan a repair separately. Review any added suppression. |
| `resolved` | The earlier finding disappeared while its context remained available. | Confirm the correction in the new text or source. |
| `indeterminate` | A file, document role, scope or source needed for the decision became unavailable. | Restore coverage or review the gap manually. |

Use `comparison.changes` in JSON. Each group gives a rule, level, scope, status, reason, message and locations. Existing findings include the previous position. For unknown subcommands, each location gives the command number on that line in `invocation` so the report can omit the argument itself. Resolved and indeterminate locations refer to the base. The other locations refer to the head.

The checker matches the rule, level, target and context. It matches repeated identical lines in order when their count stays the same. When the count changes, it prefers the same position before looking for moves inside a file.

Cross-file moves generally require matching line content and context. A local anchor, repeated heading or broken code fence in another existing page counts separately. A symbolic link can change the reporting path while the same source remains under review. Duplicate paragraphs use the normalized text even when the first copy changes location. Each old occurrence can account for one new location. Changes to both the wording and file can look like a removal and an addition.

Read `comparison.counts` for occurrence counts. The top-level `counts` and `findings` describe the head after grouping and suppression. The totals can differ. The new-only gate counts a newly introduced occurrence even if a directive hides it in the ordinary report. Disabling an existing finding leaves it visible as existing.

## Inspect the evidence

- `configuration` shows changes to the proposed configuration and ignore files. The base configuration governs both runs by default. An explicit trusted `--config` overrides it for both.
- `selection` shows documents entering or leaving the check and selections unavailable on either side. Check `reclassified` for a change of role, such as a README becoming a guide. Read the head's full selection in the top-level report.
- `coverage` counts recognized task and command checks. Its `lost` list shows matched occurrences that went from assessed to skipped, even if they had passed. A single unmatched command and its single skipped replacement in the same file and context can count as a loss even when the line moves. Multiple simultaneous changes can remain ambiguous.
- `gate` gives the threshold and result. The exit code is 0 for a pass, 1 for findings at the chosen level and 2 for an unavailable comparison or invalid invocation.

Read `coverage.unread` for new or changed ranges the scanner could not read. Examples include an unsupported shell construct, an unclosed block or HTML comment, and a line too dense to parse. The report gives the file, first and last line, and type of range. An unreadable inline command after an instruction verb counts as a gap on that line. A lost check marked `content-unread` points to the gap and names the previous line.

The checker errs on the side of caution. A new unread range can leave unmatched findings in the same file indeterminate even if you fixed them elsewhere in that file. A shell gap affects only command checks. Inspect those locations yourself. Unchanged gaps are outside this list.

A passing gate can coexist with lost evidence. Check the missing selections, skipped commands and indeterminate results. Review changes to settings separately. For new document groups, trial the proposed policy in a trusted review before adopting it.

### Review an inventory upgrade

During development, we compared Better README 0.6.0 with the proposed 0.7.0. The gate passed, yet five previously checked command examples lost coverage. The base configuration still requested 0.6.0 and the newer manifest declared 0.7.0. The report showed a change to `interfaces` and five `version-mismatch` entries under `coverage.lost`.

Keep that first report. Review the proposed inventory, version source and configuration as data. Run a second check with a trusted copy of the updated policy using `--config`. This can reveal a removed option in an unchanged guide. The newer policy can also leave the older examples unchecked. Compare the coverage on both sides before drawing a conclusion.

## Run it in continuous integration

Start with the [read-only workflow example](../examples/compare.yml). Keep the workflow, checker and policy under trusted control. Pin the checker to a reviewed commit, use a read-only token and keep its directory outside the subject. Supply the actual base and head commit identifiers from the review event.

The example finds their common ancestor and takes its policy as the baseline. This isolates branch changes but may use an older policy. Supply a separate trusted configuration to enforce current settings. The job logs counts, including unavailable inventories and lost checks. It keeps file names and excerpts in a temporary report. Missing history, a failed comparison or unreadable JSON stops the job with exit code 2.

The temporary report disappears with the runner. To investigate locally, set `BASE_SHA` and `HEAD_SHA` to the two identifiers from the event. From outside the subject, reproduce the selected base and inspect all findings and coverage gaps.

```sh
base=$(git -C subject merge-base "$BASE_SHA" "$HEAD_SHA") &&
  node checker/bin/betterreadme.mjs --base "$base" --head "$HEAD_SHA" --only-new --explain subject
```

For another runner, prepare two local commits and set the variables below from trusted job inputs. Run this from the checker directory. The redirect writes a report where the runner can collect it.

```sh
node bin/betterreadme.mjs --base "$BASE_SHA" --head "$HEAD_SHA" \
  --only-new --format json "$SUBJECT" > comparison.json
```

Keep the command's exit status. Inspect the JSON even on failure. Treat messages, paths and examples as untrusted text. Keep raw reports private. Never pass report values to a shell. Review workflow changes before giving a job access to credentials. A workflow changed by a contributor cannot enforce its own trust boundary.

## Review a declaration after a change

Follow the badge to the review statement. Compare the edition shown in the image and its alternative text with the linked checklist. Confirm the document path and reviewed revision before carrying evidence forward. A separate translation or component may need its own review. The checker can find a missing local link but cannot decide whether a statement still applies. Revisit affected answers, including checks that were turned off.

## Know the limits

The comparison reads tracked blobs and directory entries. It never checks out either revision, loads checkout filters, follows a submodule or executes a documented command. It ignores external symbolic links.

A comparison takes the project identity only from the `repository` field of the root `package.json`. The field can also name the project as `owner/name`. The name of the working directory and its remote settings are irrelevant. Without this field, a host route to another revision may appear to be a missing local file. Check [the link rules](../RULES.md#links-and-images) before changing such a link.

Untracked build outputs, speculative inline path checks that depend on ignore rules and behavior at runtime need separate review. Relative links still receive checks. Unsupported command syntax can escape recognition altogether. A passing result says nothing about an untested instruction or [README conformity](../editions/0.2.0/README.md).

Each revision allows 200,000 tracked entries, a 32 MiB tree listing and 128 path components. The checker reads up to 8,192 distinct blobs and 64 MiB per revision. Identical contents are loaded once and count against both budgets when used in both revisions. The [document limits](./organization.md#check-the-coverage) apply too. Unsupported paths, missing objects and exhausted comparison budgets can prevent a result. Each call to Git has a 30-second limit. A timeout stops the check with exit code 2.
