// Criteria for choosing a pull request. A criterion looks at one pull request and returns a
// verdict with a reason. Criteria combine with `and`, `or` and `not`, or with `allOf` and
// `anyOf`. `allOf` stops at the first failure, so list the cheap criteria first: the ones
// that need an extra request per pull request (comments, commits) then run only on
// the few pull requests that are still candidates.

import type { Activity, Check, PullRequest, Remark } from "./pr.ts";

export interface Verdict {
  pass: boolean;
  reason: string;
}

/** What a criterion may know beyond the pull request itself. */
export interface Context {
  repo: string;
  /** The reviewer's own login. */
  me: string;
  /** Every open pull request of the repository, this one included. */
  open: PullRequest[];
}

type Test = (pr: PullRequest, ctx: Context) => Verdict | Promise<Verdict>;

export class Criterion {
  readonly name: string;
  private readonly fn: Test;

  constructor(name: string, fn: Test) {
    this.name = name;
    this.fn = fn;
  }

  async check(pr: PullRequest, ctx: Context): Promise<Verdict> {
    return this.fn(pr, ctx);
  }

  and(...others: Criterion[]): Criterion {
    return allOf(this, ...others);
  }
  or(...others: Criterion[]): Criterion {
    return anyOf(this, ...others);
  }
  not(): Criterion {
    return not(this);
  }
}

const pass = (reason: string): Verdict => ({ pass: true, reason });
const fail = (reason: string): Verdict => ({ pass: false, reason });

/** Holds when every criterion holds. Stops at the first failure and reports it. */
export function allOf(...criteria: Criterion[]): Criterion {
  const name = criteria.map((c) => c.name).join(" and ");
  return new Criterion(name, async (pr, ctx) => {
    for (const c of criteria) {
      const v = await c.check(pr, ctx);
      if (!v.pass) return fail(`${c.name}: ${v.reason}`);
    }
    return pass("all hold");
  });
}

/** Holds when some criterion holds. Stops at the first success. */
export function anyOf(...criteria: Criterion[]): Criterion {
  const name = `(${criteria.map((c) => c.name).join(" or ")})`;
  return new Criterion(name, async (pr, ctx) => {
    const reasons: string[] = [];
    for (const c of criteria) {
      const v = await c.check(pr, ctx);
      if (v.pass) return pass(`${c.name}: ${v.reason}`);
      reasons.push(`${c.name}: ${v.reason}`);
    }
    return fail(reasons.join("; "));
  });
}

export function not(c: Criterion): Criterion {
  return new Criterion(`not ${c.name}`, async (pr, ctx) => {
    const v = await c.check(pr, ctx);
    return { pass: !v.pass, reason: v.reason };
  });
}

// Cheap criteria: they read only what the list query returned.

/** Still open. Only a pull request fetched by number can be anything else. */
export const isOpen = new Criterion("still open", (pr) =>
  pr.state === "OPEN" ? pass("open") : fail(`is ${pr.state.toLowerCase()}`),
);

export const notDraft = new Criterion("not a draft", (pr) =>
  pr.isDraft ? fail("is a draft") : pass("ready for review"),
);

/**
 * The head merges into the base without a conflict. A merge state GitHub has not computed
 * yet passes, and `lib/report.ts` warns about it: `find-pr.ts --pr N`, run before claiming,
 * asks again.
 */
export const noConflicts = new Criterion("no conflicts", (pr) => {
  if (pr.mergeable === "CONFLICTING") return fail(`conflicts with ${pr.base}`);
  return pr.mergeable === "MERGEABLE" ? pass("mergeable") : pass("merge state not computed yet");
});

/**
 * No issue named on the first line of the body is closed, whatever the reason it was closed
 * for. One request, and none when the line names no number, so it goes after the criteria
 * above. A closed umbrella tracker rejects too, although its pull requests may still be
 * wanted: `--allow-closed-issue` leaves this out.
 */
export const issueOpen = new Criterion("issue open", async (pr) => {
  const issues = await pr.namedIssues();
  const closed = issues.filter((i) => i.state === "CLOSED");
  if (closed.length > 0) {
    const reason = (r: string | null) => (r ? ` (${r.toLowerCase().replaceAll("_", " ")})` : "");
    return fail(
      closed.map((i) => `issue #${i.number} is closed${reason(i.stateReason)}`).join(", "),
    );
  }
  return issues.length === 0
    ? pass("names no issue")
    : pass(issues.map((i) => `issue #${i.number} is open`).join(", "));
});

/** Not written by the reviewer. */
export const notMine = new Criterion("not mine", (pr, ctx) =>
  pr.author === ctx.me ? fail(`authored by ${ctx.me}`) : pass(`authored by ${pr.author}`),
);

export function authoredBy(...logins: string[]): Criterion {
  return new Criterion(`authored by ${logins.join(" or ")}`, (pr) =>
    logins.includes(pr.author) ? pass(pr.author) : fail(`authored by ${pr.author}`),
  );
}

export function targets(base = "main"): Criterion {
  return new Criterion(`targets ${base}`, (pr) =>
    pr.base === base ? pass(base) : fail(`targets ${pr.base}`),
  );
}

/**
 * No issue comment and no review: nobody has claimed it or said anything about it. Stricter
 * than `headNotTaken`, which asks only that nobody is on the current head.
 */
export const noComments = new Criterion("no comments", (pr) => {
  const n = pr.commentCount + pr.reviewCount;
  return n === 0 ? pass("untouched") : fail(`${n} comment(s) or review(s)`);
});

const STACK_PHRASE = /stacked on|merge (that|those|it|them) first|depends on #\d+/i;

/** The description does not say that the pull request is stacked on another one. */
export const descriptionNotStacked = new Criterion("description not stacked", (pr) => {
  const line = pr.body.split("\n").find((l) => STACK_PHRASE.test(l));
  return line ? fail(`description says "${line.trim().slice(0, 80)}"`) : pass("no stack phrase");
});

export function maxAdditions(limit: number): Criterion {
  return new Criterion(`at most ${limit} added lines`, (pr) =>
    pr.additions <= limit ? pass(`+${pr.additions}`) : fail(`+${pr.additions}`),
  );
}

export function titleMatches(pattern: RegExp): Criterion {
  return new Criterion(`title matches ${pattern}`, (pr) =>
    pattern.test(pr.title) ? pass(pr.title) : fail("no match"),
  );
}

/**
 * The checks on the head commit all finished without failing. A head with no checks at all
 * fails: that is a workflow waiting for approval, not a pass. Reads the summary state from
 * the list, and asks for the individual checks only to name the one that is not green.
 */
export const checksGreen = new Criterion("checks green", async (pr) => {
  if (pr.checkState === "SUCCESS") return pass("all checks succeeded");
  if (pr.checkState === null) return fail("no checks reported");
  const outcome = (c: Check) => c.conclusion || c.state || c.status || "PENDING";
  const bad = (await pr.checks()).filter((c) => !GREEN.has(outcome(c)));
  if (bad.length === 0) return fail(`check state is ${pr.checkState}`);
  return fail(
    `${bad[0].name ?? bad[0].context}: ${outcome(bad[0])}` +
      (bad.length > 1 ? ` (and ${bad.length - 1} more)` : ""),
  );
});

const GREEN = new Set(["SUCCESS", "SKIPPED", "NEUTRAL"]);

/**
 * Like `checksGreen`, but a head with no checks at all passes. For a pull request the
 * reviewer was asked about by name: the request stands while the workflow waits for
 * approval, and `lib/report.ts` warns about the missing checks.
 */
export const checksGreenOrAbsent = new Criterion("checks green or absent", (pr, ctx) =>
  pr.checkState === null ? pass("no checks reported") : checksGreen.check(pr, ctx),
);

// Expensive criteria: one extra request per pull request they are asked about.

/** The branch does not contain the head of another open pull request. */
export const containsNoOpenHead = new Criterion("contains no other open head", async (pr, ctx) => {
  const commits = new Set(await pr.commits());
  const below = ctx.open.find((o) => o.number !== pr.number && commits.has(o.head));
  return below ? fail(`contains the head of #${below.number}`) : pass("independent");
});

/** Not stacked: targets `main`, does not say it is stacked, and contains no other open head. */
export const notStacked = allOf(targets("main"), descriptionNotStacked, containsNoOpenHead);

// Criteria for a second look: pull requests the reviewer gave a verdict on, where the head
// has since moved and the author has replied. They share one request for each pull request
// they are asked about.

/**
 * The reviewer has commented on or reviewed the pull request. Reads the comments. GitHub's
 * search (`commenter:`, `reviewed-by:`) would answer for all pull requests at once, but its
 * index runs days behind: on 2026-12-16 it knew none of the reviewer's comments of the two
 * days before, so every pull request reviewed in that time was invisible here.
 */
export const remarkedByMe = new Criterion("remarked by me", async (pr, ctx) => {
  if (pr.commentCount + pr.reviewCount === 0) return fail("no comments or reviews");
  const activity = await pr.activity();
  return activity.remarks.some((r) => r.author === ctx.me)
    ? pass(`${ctx.me} has commented`)
    : fail(`no comment or review by ${ctx.me}${windowNote(activity)}`);
});

const VERDICT_LINE =
  /^\s*(\*\*)?(APPROVE|REQUEST_CHANGES)\b(?:\*\*)?(?:\s+at\s+([0-9a-f]{7,40}))?/m;

type VerdictKind = "APPROVE" | "REQUEST_CHANGES";

interface GivenVerdict {
  kind: VerdictKind;
  by: string;
  at: string;
  /** The commit the verdict is about, when the remark says so. */
  sha?: string;
}

/**
 * The verdict a remark gives, from its verdict line or else from the state of the review.
 * The commit is the one the line names, or else the one the review was submitted on.
 */
function verdictOf(r: Remark): GivenVerdict | undefined {
  const m = VERDICT_LINE.exec(r.body);
  const kind: VerdictKind | undefined = m
    ? (m[2] as VerdictKind)
    : r.state === "APPROVED"
      ? "APPROVE"
      : r.state === "CHANGES_REQUESTED"
        ? "REQUEST_CHANGES"
        : undefined;
  if (!kind) return undefined;
  return { kind, by: r.author, at: r.at, sha: m?.[3] ?? r.commit ?? undefined };
}

const shortSha = (sha: string) => sha.slice(0, 7);
const sameCommit = (a: string, b: string) => a.startsWith(b) || b.startsWith(a);

/** The commit date of the head, or of the last commit listed if the head is not among them. */
function headDate(pr: PullRequest, activity: Activity): string {
  const head = activity.commits.find((c) => c.oid === pr.head) ?? activity.commits.at(-1);
  return head?.committedDate ?? "";
}

/**
 * Whether a verdict is about the current head: it names the head, or it names no commit
 * and was given after the head was committed. A verdict on an older head does not cover.
 */
function coversHead(v: GivenVerdict, pr: PullRequest, activity: Activity): boolean {
  return v.sha ? sameCommit(v.sha, pr.head) : v.at > headDate(pr, activity);
}

/**
 * A note for a reason that rests on not finding something among the comments and reviews,
 * when only the newest 100 of each were read. Empty when all of them were.
 */
function windowNote(activity: Activity): string {
  return activity.truncated ? " (only the newest 100 comments and reviews read)" : "";
}

/**
 * Whether the reviewer's latest verdict is due for a second look: the head has moved past
 * it and the author has commented since. The reviewer's other comments and claim lines do
 * not count and do not reset anything. The head has moved when it is not the commit the
 * verdict names; for a verdict that names no commit, when a commit is dated after it.
 * Returns `undefined` when the reviewer has given no verdict.
 */
async function secondLook(pr: PullRequest, ctx: Context): Promise<Verdict | undefined> {
  const activity = await pr.activity();
  const mine = activity.remarks
    .filter((r) => r.author === ctx.me)
    .map(verdictOf)
    .findLast((v) => v !== undefined);
  if (!mine) return undefined;
  if (mine.sha) {
    if (sameCommit(mine.sha, pr.head)) {
      return fail(`my ${mine.kind} is at the current head ${shortSha(pr.head)}`);
    }
  } else if (!activity.commits.some((c) => c.committedDate > mine.at)) {
    return fail(`no commit since my ${mine.kind} of ${mine.at}`);
  }
  const reply = activity.remarks.findLast((r) => r.author === pr.author && r.at > mine.at);
  if (!reply) {
    return fail(`new head but no comment by ${pr.author} since my ${mine.kind} of ${mine.at}`);
  }
  const from = mine.sha ? ` at ${shortSha(mine.sha)}` : "";
  return pass(`head moved past my ${mine.kind}${from}, and ${pr.author} commented at ${reply.at}`);
}

/** The reviewer has given a verdict and a second look is due: see `secondLook`. */
export const answeredSinceMyVerdict = new Criterion(
  "answered since my verdict",
  async (pr, ctx) =>
    (await secondLook(pr, ctx)) ??
    // Cached by `secondLook`, so this costs no request.
    fail(`no verdict by ${ctx.me}${windowNote(await pr.activity())}`),
);

const CLAIM = /^\s*(?:\*\*)?CLAIM\b.*?\bhead=([0-9a-f]{7,40}).*?\bby=(\S+).*?\buntil=(\S+)/m;
const RELEASE = /^\s*(?:\*\*)?CLAIM-RELEASED\b.*?\bhead=([0-9a-f]{7,40}).*?\bby=(\S+)/m;

/**
 * The reviewer has given no verdict on the pull request, on any head. Once there is one, the
 * pull request is one for a second look, and the reason says where it stands: the verdict
 * is on the current head, there is no new commit, the author has not answered, or a second
 * look is due.
 */
export const noVerdictByMe = new Criterion("no verdict by me", async (pr, ctx) => {
  if (pr.commentCount + pr.reviewCount === 0) return pass("untouched");
  const second = await secondLook(pr, ctx);
  // The activity is cached by `secondLook`, so this costs no request.
  if (!second) return pass(`no verdict by ${ctx.me}${windowNote(await pr.activity())}`);
  return fail(second.pass ? `${second.reason}: due for re-review` : second.reason);
});

/**
 * Nobody, the reviewer included, has given a verdict that covers the current head, and
 * nobody holds an unexpired claim on it. Otherwise the pull request is approved and about
 * to merge, or the next move is the author's, or the review is already under way.
 */
export const headNotTaken = new Criterion("head not taken", async (pr) => {
  if (pr.commentCount + pr.reviewCount === 0) return pass("untouched");
  const activity = await pr.activity();
  const { remarks } = activity;
  for (const r of remarks) {
    const v = verdictOf(r);
    if (v && coversHead(v, pr, activity)) {
      return fail(`${v.by} gave ${v.kind} on the current head ${shortSha(pr.head)}`);
    }
  }
  const released = new Set<string>();
  for (const r of remarks) {
    const m = RELEASE.exec(r.body);
    if (m && sameCommit(m[1], pr.head)) released.add(m[2]);
  }
  for (const r of remarks) {
    const m = CLAIM.exec(r.body);
    if (!m || !sameCommit(m[1], pr.head) || released.has(m[2])) continue;
    if (Date.parse(m[3]) > Date.now()) return fail(`${r.author} holds a claim until ${m[3]}`);
  }
  return pass(`no verdict or live claim at ${shortSha(pr.head)}${windowNote(activity)}`);
});

const HOLD = /^\s*(?:\*\*)?HOLD\b.*?\bowner=(\S+).*?\buntil=(\S+)/gm;
const HOLD_RELEASE = /^\s*(?:\*\*)?HOLD-RELEASED\b.*?\bby=(\S+)/gm;

/**
 * No hold is in force: no `HOLD` line whose `until` is still ahead and whose owner has not
 * posted `HOLD-RELEASED` in a later comment or review. A hold stops queueing, not review,
 * but what a held pull request waits for is usually not a review, and an approval of it
 * cannot be queued. A hold is on the pull request, not on a head, so a push does not end
 * it. Whether the account that posted a line has write access is not checked.
 */
export const notHeld = new Criterion("not held", async (pr) => {
  if (pr.commentCount + pr.reviewCount === 0) return pass("untouched");
  const activity = await pr.activity();
  const releasedAt = new Map<string, string>();
  for (const r of activity.remarks) {
    for (const m of r.body.matchAll(HOLD_RELEASE)) {
      if (r.at > (releasedAt.get(m[1]) ?? "")) releasedAt.set(m[1], r.at);
    }
  }
  for (const r of activity.remarks) {
    for (const [, owner, until] of r.body.matchAll(HOLD)) {
      if (Date.parse(until) > Date.now() && !((releasedAt.get(owner) ?? "") > r.at)) {
        return fail(`${owner} holds it until ${until}`);
      }
    }
  }
  return pass(`no hold in force${windowNote(activity)}`);
});

/** A pattern for `@login` that does not match a longer login. */
const mentionOf = (login: string) =>
  new RegExp(`@${login.replace(/[^\w-]/g, "\\$&")}(?![\\w-])`, "i");

/**
 * Someone else mentions the reviewer in a comment or review. Reads the comments and not
 * GitHub's search, for the reason given at `remarkedByMe`.
 */
export const mentionsMe = new Criterion("mentions me", async (pr, ctx) => {
  if (pr.commentCount + pr.reviewCount === 0) return fail("no comments or reviews");
  const activity = await pr.activity();
  const mention = mentionOf(ctx.me);
  return activity.remarks.some((r) => r.author !== ctx.me && mention.test(r.body))
    ? pass(`mentions @${ctx.me}`)
    : fail(`no comment mentions @${ctx.me}${windowNote(activity)}`);
});

/**
 * Someone else has asked the reviewer by name and the reviewer has not answered: a comment
 * or review by another account mentions `@me`, and the reviewer has posted nothing on the
 * pull request since. Any later comment or review by the reviewer answers it, a claim line
 * included. A mention counts as a request for a review whatever its wording, and it stands
 * whatever verdicts or holds others have on the pull request. A mention in the description
 * alone does not count.
 */
export const askedOfMe = new Criterion("asked of me", async (pr, ctx) => {
  if (pr.commentCount + pr.reviewCount === 0) return fail("no comments or reviews");
  const activity = await pr.activity();
  const mention = mentionOf(ctx.me);
  const ask = activity.remarks.findLast((r) => r.author !== ctx.me && mention.test(r.body));
  if (!ask) return fail(`no comment mentions @${ctx.me}${windowNote(activity)}`);
  const answer = activity.remarks.findLast((r) => r.author === ctx.me && r.at > ask.at);
  return answer
    ? fail(`${ctx.me} answered at ${answer.at} the mention by ${ask.author} of ${ask.at}`)
    : pass(`${ask.author} mentioned @${ctx.me} at ${ask.at}, unanswered`);
});
