# Better README changes

## 0.6.0

Check example options against [reviewed command data](./guide/commands.md). Read `interfaceChecks` in JSON for valid, deprecated, invalid and skipped examples. The checker uses its own argument definitions for the examples in this repository.

Upgrade local and CI checkers before adding `interfaces`. Earlier versions reject this key. Remove it before reverting. Refresh command data in a separate trusted build whenever the interface changes.

Try the new checker before applying existing thresholds. Continued prompts can expose previously missed tasks. A shared file now gets one task check per working directory and requested version. A heading with a linked component name can leave a release comparison open.

## 0.5.0

Use the [documentation map](./guide/organization.md) to choose between a tutorial, procedure, reference and explanation. Check groups of guides or skills against a local component. Run with `--explain` to see selections and exclusions. Existing `include` entries remain supported.

Update local and CI checkers before adding `groups`. Older versions reject that key. Keep the default configuration in a regular file of at most 1 MiB. Check the [file limits](./guide/organization.md#check-the-coverage) if you scan large collections.

Before updating CI, try the new checker locally. Selected instruction names now receive safety checks regardless of case. An explicit shared scope can reveal repeated paragraphs in nested instructions. Competing task definitions can leave additional checks open.

An `AGENTS.md` in a hidden folder such as `.github/AGENTS.md` now needs an explicit group `scope` to check its tasks and inline paths. Choose `.` if the root is the right working directory. Histories with linked prefixes or named major releases at mixed levels can now require manual version review.

## 0.4.0

Authors can [describe an upgrade](./guide/releases.md) and check selected release histories for duplicate entries. A project can compare a release with a manifest. Mark historical material explicitly to keep retired tasks out of current checks.

Existing configurations still work. Run the new checker locally before updating CI. Reference links in headings now get checked. The first definition of a repeated link label wins. Shared rule folders included by their physical path retain root task and path checks. These changes can reveal new findings.

Before sharing a configuration that uses `history` or `archive`, upgrade the checker locally and in CI. Earlier versions reject the new kinds. Run with `--format json` and inspect `histories`. If a version comparison was requested, look for `match` in `current.status`. To roll back, remove those selections before switching back to the older checker.

## 0.3.0

Contributors can [prepare a report or patch](./guide/contributions.md), check local templates and add a draft for one run. Keep personal draft paths out of shared configuration. Upgrade the checker before adding `documents`.

Automatic discovery now limits links to the checked folder. Look for unavailable paths in the report. When a component shares terms or instructions with a parent project, review those sources separately.

## 0.2.0

Maintainers can use a [writing guide](./guide/readme.md) and share a [review of their README](./editions/0.2.0/README.md) with a local badge. The checker distinguishes more literal task invocations from quoted examples and reports reasons for skipping a recognized task.

## 0.1.0

The first public release provides the rule catalog, checker, writing outlines and authoring skill.
