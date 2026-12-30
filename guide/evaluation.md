# How to judge a documentation check

Start with a reader task. A reviewer may need to find a working example, check a claim against a specific version or understand the effect of an upgrade. Measure that task separately from the number of findings. The figures below describe development tests for Better README 0.7.0.

## Can a reader find an answer?

One coding agent familiar with this work started at the README for each of five tasks. The agent read the earlier material first for tasks 1, 3 and 5, and the proposed material first for tasks 2 and 4. A partial answer left at least one requested detail unresolved.

| Task | 0.1.0 | 0.7.0 candidate |
| --- | --- | --- |
| Identify a reader and one limit | Found both | Found both |
| Find a first run and tell if it succeeded | Found the exit code | Found the expected summary too |
| Propose a link repair and find the required checks | Found the check order, lacked a worked example | Found the short form, evidence and check order |
| Plan an option migration across releases | No worked example | Found the migration example |
| Explain what a versioned declaration covers | No versioned declaration found | Found the edition, review and limits |

This was a navigation exercise. There were no human participants or reliable time measurements. Familiarity and learning across tasks favor a good result. For a human trial, alternate the order between participants. Record completion, time, help, mistakes and disagreements. Ask a maintainer to prepare the [review statement](../editions/0.2.0/BETTER-README.md) and record the effort separately.

## What did a default check find?

We kept 30 source snapshots from different owners separate from the examples used to design the rules. We used regular tracked files, without repository history. We ran no build and applied no project-specific settings. We excluded links and unsupported entries during preparation. The sample reflects available projects and their languages. It is a convenience sample.

| Default check | Files | Errors | Warnings | Notes |
| --- | ---: | ---: | ---: | ---: |
| 0.1.0 | 68 | 23 | 242 | 379 |
| 0.7.0 after a correction | 68 | 22 | 242 | 382 |

We inspected all 23 initial errors against the text and file lists. Fifteen concerned a missing or repeated top-level title, five pointed to absent paths, one flagged an invisible character and one identified a missing introduction. These are formal observations. A maintainer can have good reasons for a particular structure.

We counted one unverified alert as a false positive. A link named a hosted file at a specific revision. Treating the whole route as a path in the current folder gave the wrong result. The revised check skips recognized routes to a named revision of the same repository. It makes no claim about the remote target.

The initial result was 22 supported alerts out of 23, or 96%. The approximate 95% Wilson interval of 79–99% assumes independent observations. Several links repeated the same target and one file contributed nine title findings. Only eight of the nine projects with errors had all their errors supported. The second run reused the sample and cannot establish accuracy on unseen projects. We did not adjudicate every warning or measure recall on unknown problems.

Five new notes on two snapshots came from recognizing short repository names in manifests. All five links pointed to files present in those snapshots. Two earlier notes disappeared because the checker now respects explicit file exclusions in those cases.

### How often was there enough evidence?

The default scan recognized 83 task references. Local definitions supported 31. The checker skipped 26 with incomplete definitions, 18 after a directory change, seven with unsupported arguments and one with no manifest. No missing task was established in this sample. Commands outside the recognized syntax are absent from this denominator. The [command pilot](./commands.md#what-the-pilot-found) used separate inventories and examples.

### Which checks can other tools provide?

We gave three specialized checkers and Better README the same short test page. The structure checker and Better README both found a skipped heading level, a second title and vague link text. The offline link checker and Better README both found a missing file and a missing section. Only the prose checker flagged a repeated word. Only Better README reported the absent task in the local manifest. The test exercised these specific settings. It gives no ranking across tools.

### How much did a check cost?

We used Node 26.15.1 on an ARM64 Mac. Each check ran in a fresh process. We alternated checker order across snapshots. The timer covered the check after loading the module. Memory is the process peak resident set.

We took the median for each snapshot across three measurement runs during development. All three produced identical reports for each checker on each snapshot. The table summarizes those 30 medians per checker. The 95th percentile is the second largest value in each set.

| Checker | Median time | 95th percentile | Median peak memory | 95th percentile |
| --- | ---: | ---: | ---: | ---: |
| 0.1.0 | 85 ms | 175 ms | 68 MiB | 72 MiB |
| 0.7.0 | 71 ms | 163 ms | 70 MiB | 73 MiB |

These figures exclude setup, configuration, comparing two revisions and the cost of a review. Caching, local load and file selection affect the figures. These local measurements cannot establish a general speed improvement.

## Can a change break an untouched guide?

We [compared two revisions](./comparison.md) for each of three historical changes under a fixed policy. Two changes came from the same project. We inspected task findings separately from other rules.

| Change | Observed task results |
| --- | --- |
| Three scripts disappeared | Ten new occurrences, including five in an unchanged contribution guide covering all three scripts |
| Documentation stopped referring to two missing scripts | Four resolved occurrences and no new ones |
| One reference was corrected | Five occurrences of the same missing task became four, still spread across three files |

The partial repair also had a new size note under a separate rule. Review the whole report before deciding a change is ready.

To repeat this exercise on your project, save two full local commit identifiers and a trusted policy. Record the expected causes and locations before the run. Count occurrences, causes and affected files separately. Remove a source in a test copy and confirm that lost evidence stays visible. Keep private reports local and publish only results that readers can interpret safely.
