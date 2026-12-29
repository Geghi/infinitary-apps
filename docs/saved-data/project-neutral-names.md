# Whether a project keeps Infinitary's name out

The migration `src/core/storage/migration-steps/project-neutral-names.ts` adds the nullable `repos.neutral_names_json`:
whether the project keeps Infinitary's name out of what the app writes where it lives,
and which of the app's names its own files were last read using, with the commit they were read at (`docs/forge.md`, "Infinitary's name in a project").
`RepoRegistry` is its only writer: `configure` for the person's switch, which keeps the last reading while it is off, and `recordNamesRead`, which writes only while it is on.
Every existing row keeps null, which reads off, and every name stays as it was.

A project's batch record (`BatchRecord`) adds four optional fields, each absent until the setting is on:

- `OpenBatch.outsideLine` and `BatchPushing.outsideLine`: the line that batch's merge commits carry, where it is the neutral one.
- `BatchRecord.workflowsOn`: set where the last finished batch's branch had the neutral name.
- `BatchRecord.ownBranches`: the neutrally named branches this home was about to push, until the host was read without them.
- `BatchHold.notStarted`: the workflows that never started on the first batch named the other way.

A record without them reads as one whose names are all the app's own.
An older build refuses the profile, because its migration history names a migration it does not know (`docs/saved-data-compatibility.md`, "Before services start").
To undo it, drop the column and remove the migration's history row.
The older build then drops the four fields as it next saves a batch's record.
It reads a batch open on a `merge-batch/` branch by the name on its record, so that batch still finishes, and it removes no leftover branch of that name.
The format revision therefore stays at 1.
