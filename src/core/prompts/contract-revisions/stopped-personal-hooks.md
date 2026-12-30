# A captain's hook that stops every call

A hook the captain turned on while no copy was kept of the script it names now stops every call it covers (docs/hooks.md, "A script named with no folder").
The first mate read it as `not-run` or `changed`, which said it never runs or runs its approved copy.

What changed for the first mate:

- The `hooks` catalog line names a state `stops-every-call` for such a hook and says why it stops calls, and that `removed` runs the approved copy.

Homes: the catalog line in `src/shared/crewActionsActions.ts`.
The fixed context grows by about 50 tokens (characters / 4).
