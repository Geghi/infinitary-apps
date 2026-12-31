# Runs on names a cloud sandbox

`cloud` in a project's `repos.runs_on`, or in a task's `runs_on_ask`, names a cloud sandbox:
the task's commands run in a machine at a provider while its conversation stays on the first mate's computer,
which keeps the provider's key ([Worker environments](../worker-environments.md#cloud-sandboxes)).
Automatic never picks it.

A project saved with Cloud sandbox in Runs in reads as this one,
and a window or phone from before is still shown it in Runs in (`src/shared/contract-changes/runs-on-cloud.md`).

A task whose Runs on names a cloud sandbox that cannot take it now waits as one whose computer is out of reach does,
says why,
and never runs on a computer instead.
