# Better README changes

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
