# Maintenance

Maintenance covers DeepSeek Harness (DSH) and Math Renderer, including the
repository paths they share. Readable Agent Activity is retired.

SuperGeo runs two enabled Orca automations for `geoqiao/paseo-stuff`.

- **paseo-stuff PR/Issue 事件速报** triages GitHub events such as new or updated
  pull requests, new issues, comments and reviews.
- **paseo-stuff 上游版本轻量巡检（周一/四）** runs at **09:00 Asia/Shanghai** on
  Mondays and Thursdays. It checks official Paseo and DSH versions and reviews
  open PRs, open issues and CI runs that require approval.

Both automations use read-only GitHub checks and record decisions for the user
in Orca Items. Obtain user authorization before posting on GitHub, approving CI
or reviews, pushing, merging or releasing. Check the configured automations
with `orca automations list` and their history with
`orca automations runs --id <automation-id>`.

The former **Paseo Stuff 每日维护** Pi automation at 08:00 Asia/Shanghai is
disabled. Its [archived prompt](prompt.md) documents the previous workflow.

## Maintenance scripts

```sh
node .github/maintenance/check.mjs check
node --test .github/maintenance/*.test.mjs
```

Runtime state, candidate snapshots, drafts and evidence are local under
`.scratch/upstream-compat-watch/` in the canonical checkout. Set
`PASEO_MAINTENANCE_STATE_DIR` to an absolute directory for an isolated detector
check. Preserve the production baseline when testing.

The detector compares official Paseo and DSH releases, npm channels and
integrity, both maintained plugins' registry activity and URLs tracked in
`state.json`. Repository PRs that touch maintained plugin or shared paths, their
CI approvals and related issue activity are in scope. Issues without a plugin
identifier can be triaged as shared reports. Activity specific to Readable Agent
Activity is skipped. Unchanged waiting items do not trigger more work.
A source error returns `ERROR`, never `NO_CHANGE`. After reviewing every detected
change and recording verification or a concrete pending item, run
`node .github/maintenance/check.mjs accept`. Never accept an error snapshot.

For a detector run under Orca, pass the actual session, run and automation IDs to
`lock.mjs acquire --agent-id ID --run-id ID --schedule-id ID`. Use a clearly
labeled manual run ID for manual investigations. Release with the returned
token after all writers finish. An occupied lock requires operator review if its
owner cannot release it.

## Operational boundaries

Follow the repository's [release and host safety rules](../../AGENTS.md#release-and-host-safety)
for approved maintenance work. Record public text and resulting URLs. Verify
the published package, version, dist-tag and workflow before recording a
release as complete. Documentation-only changes do not require a plugin release.
External-repository writes, issue closure, destructive changes, paid services
and main-daemon or plugin installation changes require separate authorization.
First npm publication and interactive authentication remain owner actions.

When using the detector, resume authorized pending work even when it reports
`NO_CHANGE`. Store evidence, external blockers and recovery steps in the
canonical checkout's state directory. After downtime, compare against the last
successful baseline to catch intervening changes.

A merged upstream fix stays pending until a released tag contains it and the
affected plugin behavior has been verified. A green unit suite is not a native
device check. Preserve each maintained plugin's recorded verification limits.
