Adds an optional `neutralNames` field to a project (`RepoView`): whether it keeps Infinitary's name out of what the app writes where it lives, and which of the app's names its own files were last read using, with the commit they were read at.
`inf:repos:configure` takes an optional `neutralNames`, on or off.
A batch hold takes an optional `notStarted`: the workflows that never started on the first batch whose branch is named the other way, that batch's branch and the start of the last one's.
A home without the change sends no `neutralNames`, so a view shows the switch off, as that home writes its own names.
A home without the change reads the patch strictly, so it refuses a view's `neutralNames` with its reason and changes nothing.
A view without the change ignores `neutralNames` and shows no switch for it.
It ignores `notStarted` too and shows the hold by its checks, among which each such workflow has a row of its own.
