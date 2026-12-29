import { describe, expect, it } from "vitest";
import {
  APP_NAMES,
  BATCH_STORIES_MARKS,
  batchBranchForm,
  batchBranchName,
  batchBranchStart,
  batchStoriesMark,
  holdsStory,
  isWaitingRef,
  NAME_PLACES,
  NAMES_IN_FILES,
  type NameForm,
  type NamePlace,
  namesOf,
  opensWithMark,
  outsideLine,
  outsideLineForm,
  practiceRef,
  storyMarks,
  waitingRefStart,
} from "./projectNames";

// Intent: INF-23041, "One owner gives each project's names and recognizes both forms", "New
// names apply only where it is on; there, an old name stays only where the project's own files on
// its main branch use it", and "with it off, batch, ref, merge line and comment names stay as
// today".

const FORMS: NameForm[] = ["app", "neutral"];

// Every name exactly as it is written where a project lives: a person's rules, checks and
// history hold these words, so none may move.
const WRITTEN: Record<NameForm, Record<string, string>> = {
  app: {
    branch: "infinitary-batch/3fa9c1d2",
    practice: "refs/infinitary/practice/3fa9c1d2",
    waiting: "refs/infinitary/waiting/",
    line: "Infinitary-Outside-Pull-Request: lin/meter#7",
    stories: "<!-- infinitary-batch-stories -->",
    start: "<!-- infinitary-story:t-parser:start -->",
    end: "<!-- infinitary-story:t-parser:end -->",
  },
  neutral: {
    branch: "merge-batch/3fa9c1d2",
    practice: "refs/merge-batch/practice/3fa9c1d2",
    waiting: "refs/merge-batch/waiting/",
    line: "Outside-Pull-Request: lin/meter#7",
    stories: "<!-- batch-stories -->",
    start: "<!-- change-story:t-parser:start -->",
    end: "<!-- change-story:t-parser:end -->",
  },
};

describe("the names written where a project lives", () => {
  // Bounded check: every written name, in both forms.
  it("writes each name in both forms, and recognizes every one it writes", () => {
    for (const form of FORMS) {
      const story = storyMarks(form, "t-parser");
      const written = {
        branch: batchBranchName(form, "3fa9c1d2"),
        practice: practiceRef(form, "3fa9c1d2"),
        waiting: waitingRefStart(form),
        line: outsideLine(form, "lin/meter", 7),
        stories: batchStoriesMark(form),
        ...story,
      };
      expect(written).toEqual(WRITTEN[form]);
      expect(batchBranchForm(written.branch)).toBe(form);
      expect(isWaitingRef(`${written.waiting}1a2b3c4d-0`)).toBe(true);
      expect(outsideLineForm(`feat: a total row\n\n- It adds up.\n\n${written.line}\n`)).toBe(form);
      expect(opensWithMark(`${written.stories}\n\nStories`, BATCH_STORIES_MARKS)).toBe(true);
      expect(holdsStory(`Hello\n${story.start}\nWhy\n${story.end}`)).toBe(true);
    }
  });

  it("reads a teammate's branch under the same plain words as no batch of the app's", () => {
    for (const branch of [
      "merge-batch/spring-cleanup",
      "merge-batch/3fa9c1d",
      "merge-batch/3fa9c1d2-again",
      "team/merge-batch/3fa9c1d2",
      "merge-batches/3fa9c1d2",
    ])
      expect(batchBranchForm(branch)).toBeUndefined();
  });

  it("keeps a task's branch from starting as a batch's in either form", () => {
    expect(batchBranchStart("infinitary-batch/fix-dates")).toBe("infinitary-batch/");
    expect(batchBranchStart("merge-batch/fix-dates")).toBe("merge-batch/");
    expect(batchBranchStart("merge-batch")).toBe("merge-batch/");
    expect(batchBranchStart("fix/merge-batch-names")).toBeUndefined();
  });

  it("names the outside pull request only from a whole line", () => {
    expect(outsideLineForm("feat: Outside-Pull-Request: lin/meter#7")).toBeUndefined();
    expect(outsideLineForm("feat: x\n\nOutside-Pull-Request: a word")).toBeUndefined();
  });
});

describe("a project's names", () => {
  // Bounded check: the setting off, on before the files were read, and on with every set of the
  // four names its files may use.
  it("are neutral only with the setting on, but for each name its own files use", () => {
    const sets = Array.from({ length: 16 }, (_, bits) =>
      NAME_PLACES.filter((_place, index) => bits & (1 << index)),
    );
    for (const kept of sets) {
      const read = { commit: "9d1c7e2a4b6f8091a3c5e7d9f1b3a5c7e9d1f3b5", kept };
      expect(namesOf({ neutralNames: { on: false, read } })).toEqual(APP_NAMES);
      const names = namesOf({ neutralNames: { on: true, read } });
      for (const place of NAME_PLACES)
        expect(names[place], `${place} of ${kept.join(", ")}`).toBe(
          kept.includes(place) ? "app" : "neutral",
        );
    }
    expect(namesOf({ neutralNames: { on: true } })).toEqual(APP_NAMES);
    expect(namesOf({})).toEqual(APP_NAMES);
  });

  it("finds each old name as a project's check files write it, and not another word like it", () => {
    const uses: Record<NamePlace, { yes: string[]; no: string[] }> = {
      batchBranch: {
        yes: [
          "      - 'infinitary-batch/**'",
          "if: startsWith(github.head_ref, 'infinitary-batch/')",
          "expression { env.BRANCH_NAME ==~ /infinitary-batch.*/ }",
        ],
        no: ["infinitary-batch-stories", "merge-batch/**"],
      },
      refs: {
        yes: ["git fetch origin '+refs/infinitary/practice/*:refs/practice/*'"],
        no: ["refs/infinitary-tools/x", "refs/merge-batch/practice"],
      },
      outsideLine: {
        yes: ["grep -q '^Infinitary-Outside-Pull-Request:'"],
        no: ["grep -q '^Outside-Pull-Request:'"],
      },
      marks: {
        yes: ["body.includes('<!-- infinitary-story:')", "/infinitary-batch-stories/"],
        no: ["infinitary-history", "<!-- change-story:"],
      },
    };
    for (const place of NAME_PLACES) {
      // The same syntax git grep reads with -E, but for its bracket class, which JavaScript lacks.
      const pattern = new RegExp(NAMES_IN_FILES[place].replace("[:alnum:]", "A-Za-z0-9"));
      for (const line of uses[place].yes) expect(line, place).toMatch(pattern);
      for (const line of uses[place].no) expect(line, place).not.toMatch(pattern);
    }
  });
});
