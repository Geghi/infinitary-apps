import type { ProtocolPage } from "./pageProtocol";

/**
 * A page's question before it is left (docs/task-browser.md, "A page's
 * dialog"). A task's page is always let go, so the browser never draws the
 * question: on a Mac, Chrome raises the page's window to draw it, which takes
 * the person's typing (outside issue #1925).
 *
 * The page's own leave code runs as it would have, for a `beforeunload` of
 * the guard's that nothing waits on, while the browser's stops at the guard.
 * So every way to ask ends the same, the page still saves what it saves on
 * leaving, and what it asked is known. A page can tell that event from the
 * browser's (`isTrusted` is false, `target` the window), and that the calls
 * here are wrapped; neither leads it to the browser's own event.
 *
 * The guard's listener has to come before the page's, and goes in just ahead
 * of the page's first one, never sooner: with any listener for leaving, the
 * browser waits for the page's answer, so a page whose script never ends
 * could no longer be left. A document opened again loses its listeners, the
 * guard's too, and the page's next one brings it back. The browser itself
 * puts a handler in the body's tag in place, so that one is moved behind the
 * guard's.
 *
 * Part of `pickerGuard`, whose `answerName`, `apply`, `define`, `dispatch`,
 * `documentOf`, `getter`, `replace` and `say` it uses, and which
 * calls `leaveFirst` for a call borrowed from another frame of the page.
 */
export function leaveGuard(answerName: string): string {
  return `const leaveFirst = (() => {
    const page = window;
    const listen = EventTarget.prototype.addEventListener;
    const createEvent = Document.prototype.createEvent;
    const initEvent = Event.prototype.initEvent;
    const halt = Event.prototype.stopImmediatePropagation;
    const isCanceled = getter(Event.prototype, "defaultPrevented");
    const wordsOf = getter(BeforeUnloadEvent.prototype, "returnValue");
    const activation = navigator.userActivation;
    const wasTouched = getter(UserActivation.prototype, "hasBeenActive");
    const rootOf = getter(Document.prototype, "documentElement");
    const bodyOf = getter(Document.prototype, "body");
    const viewOf = getter(Document.prototype, "defaultView");
    const has = Element.prototype.hasAttribute;
    const observe = MutationObserver.prototype.observe;
    const describe = Object.getOwnPropertyDescriptor;
    const handler = describe(page, "onbeforeunload");
    const leaving = (event) => {
      if (!event.isTrusted) return;
      apply(halt, event, []);
      const own = apply(createEvent, document, ["BeforeUnloadEvent"]);
      apply(initEvent, own, ["beforeunload", false, true]);
      apply(dispatch, page, [own]);
      const stays = apply(isCanceled, own, []) || apply(wordsOf, own, []) !== "";
      // The browser asks nothing for a page no one ever pressed or typed in.
      if (stays && apply(wasTouched, activation, [])) say("leaving");
    };
    // The tag's handler last seen behind the guard's listener.
    let behind = null;
    const goFirst = () => {
      const body = apply(bodyOf, document, []);
      const written = body && apply(has, body, ["onbeforeunload"]) ? apply(handler.get, page, []) : null;
      const early = written !== behind && written;
      if (early) apply(handler.set, page, [null]);
      // Adding a listener that is there already changes nothing.
      apply(listen, page, ["beforeunload", leaving, true]);
      if (early) apply(handler.set, page, [written]);
      behind = written;
    };
    // A page may borrow these calls from another of its frames, which may be
    // gone by the time the page is left, so the window named goes first by
    // its own guard.
    const goFirstIn = (target) => {
      try { (target || page)[${JSON.stringify(answerName)}]("leaving"); } catch { goFirst(); }
    };
    // The browser runs no handler that a removed frame's script put in place,
    // so a call borrowed from a frame since removed goes through the same call
    // of the window around it.
    const around = page.parent;
    const lent = (name, use, ownerIn) => {
      if (around === page || apply(viewOf, document, [])) return undefined;
      try { return describe(ownerIn(around), name)[use]; } catch { return undefined; }
    };
    // A proxy, so what a page reads of the call is the browser's own.
    replace(EventTarget.prototype, "addEventListener", (own) => new Proxy(own, {
      __proto__: null,
      apply(_own, self, args) {
        const theirs = lent("addEventListener", "value", (from) => from.EventTarget.prototype);
        if (theirs) return apply(theirs, self, args);
        // Read once, as the browser converts it.
        if (args.length > 1 && typeof args[0] !== "string") args[0] = \`\${args[0]}\`;
        if (args[0] === "beforeunload") goFirstIn(self);
        return apply(own, self, args);
      },
    }));
    const guardHandler = (ownerIn, windowOf) => {
      const owner = ownerIn(page), own = describe(owner, "onbeforeunload");
      const set = new Proxy(own.set, {
        __proto__: null,
        apply(_own, self, args) {
          const theirs = lent("onbeforeunload", "set", ownerIn);
          if (theirs) return apply(theirs, self, args);
          if (args[0]) goFirstIn(windowOf(self));
          return apply(own.set, self, args);
        },
      });
      define(owner, "onbeforeunload", { __proto__: null, get: own.get, set, enumerable: own.enumerable, configurable: true });
    };
    const ownerWindow = (element) => {
      try { return apply(viewOf, apply(documentOf, element, []), []); } catch { return page; }
    };
    guardHandler((from) => from, (self) => self);
    guardHandler((from) => from.HTMLBodyElement.prototype, ownerWindow);
    guardHandler((from) => from.HTMLFrameSetElement.prototype, ownerWindow);
    const children = { __proto__: null, childList: true };
    const tag = { __proto__: null, attributes: true, attributeFilter: ["onbeforeunload"] };
    const watch = new MutationObserver(() => {
      const root = apply(rootOf, document, []), body = apply(bodyOf, document, []);
      if (root) apply(observe, watch, [root, children]);
      if (!body) return;
      apply(observe, watch, [body, tag]);
      if (apply(has, body, ["onbeforeunload"])) goFirst();
    });
    apply(observe, watch, [document, children]);
    return goFirst;
  })();`;
}

/** The page asked before it was left: the core hears it as the dialog the browser would have shown, already gone. */
export function leaveAsked(page: ProtocolPage): void {
  void page.events
    .onDialog({
      kind: "beforeunload",
      message: "",
      url: page.url(),
      text: "",
      ended: Promise.resolve(),
    })
    .catch(() => undefined);
}
