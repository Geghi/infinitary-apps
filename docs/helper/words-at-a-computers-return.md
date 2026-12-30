# Words sent as a computer returns

What happens to a message for a task while the app on its computer has just restarted ("That computer restarts" in `docs/helper.md`).

From the moment the home stores that computer's roster,
a prompt or steer for a conversation it is opening again waits for that open;
only the open itself waits for the personal set sent first (`PlacedSessions.reach`).
The words then go at once, with no wait for the minute's sweep.

A prompt or steer that computer refuses because no conversation is open there goes back to the lane unspent (`NotOpenThere`).
The home lets its session go, and the task's next turn, started at once, opens the conversation.
The refusal says so by type (`src/shared/contract-changes/conversation-not-open.md`);
from a computer before that change the home knows it by its exact words (`src/core/connection/conversationNotOpen.ts`).

A prompt that computer refuses for any other reason closes the task, and the timeline says the message was never delivered, since no model read it.

`src/core/placed/placedReturnWords.bounded.test.ts` holds this with that computer, its connection and Pi real:

- a message reaches its conversation once and the task stays open at each step of the computer's return, whether the message itself, the minute's sweep or another task's last events send it;
- a message goes at once, not at the minute's sweep, when the computer came back before its loss was noticed, so no drop was heard between the two contacts;
- one refused because no conversation is open there goes back with no attempt spent, from this version and from one before the typed refusal;
- one refused as its task closes is said on the timeline as never delivered.
