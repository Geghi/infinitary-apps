# Main's checks over a stranger's change

`tests/outside-review-checks.integration.test.ts` runs git and Node over a small main of its own and changes made to it:
it lays each change over that main and starts the small checks there, each in a process of its own,
to see which refuse the change and that none loads a file of it.
Its two tests that run every check have 60 s each, since each check is a new process and some run twice.
