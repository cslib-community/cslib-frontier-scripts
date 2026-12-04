// Criteria for choosing a pull request. A criterion looks at one pull request and returns a
// verdict with a reason. Criteria combine with `and`, `or` and `not`, or with `allOf` and
// `anyOf`. `allOf` stops at the first failure, so list the cheap criteria first: the ones
// that need an extra `gh` call per pull request (comment bodies, commits) then run only on
// the few pull requests that are still candidates.

import type { Check, PullRequest } from "./pr.ts";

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

  and(...others: Criterion[]): Criterion { return allOf(this, ...others); }
  or(...others: Criterion[]): Criterion { return anyOf(this, ...others); }
  not(): Criterion { return not(this); }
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

// Cheap criteria: they read only what `gh pr list` returned.

export const notDraft = new Criterion("not a draft", (pr) =>
  pr.isDraft ? fail("is a draft") : pass("ready for review"));

/** Not written by the reviewer. */
export const notMine = new Criterion("not mine", (pr, ctx) =>
  pr.author === ctx.me ? fail(`authored by ${ctx.me}`) : pass(`authored by ${pr.author}`));

export function authoredBy(...logins: string[]): Criterion {
  return new Criterion(`authored by ${logins.join(" or ")}`, (pr) =>
    logins.includes(pr.author) ? pass(pr.author) : fail(`authored by ${pr.author}`));
}

export function targets(base = "main"): Criterion {
  return new Criterion(`targets ${base}`, (pr) =>
    pr.base === base ? pass(base) : fail(`targets ${pr.base}`));
}

/** No issue comment and no review: nobody has claimed it or said anything about it. */
export const noComments = new Criterion("no comments", (pr) => {
  const n = pr.commentCount + pr.reviewCount;
  return n === 0 ? pass("untouched") : fail(`${n} comment(s) or review(s)`);
});

const REVIEW_LINE = /^\s*(\*\*)?(CLAIM|CLAIM-RELEASED|APPROVE|REQUEST_CHANGES)\b/m;

/**
 * No claim or verdict line, though other comments are allowed. Weaker than `noComments`, and
 * it costs a `gh` call for each pull request that has comments.
 */
export const noClaimOrVerdict = new Criterion("no claim or verdict", async (pr) => {
  const hit = (await pr.remarks()).find((body) => REVIEW_LINE.test(body));
  return hit ? fail(`has "${hit.split("\n")[0].slice(0, 60)}"`) : pass("no review lines");
});

const STACK_PHRASE = /stacked on|merge (that|those|it|them) first|depends on #\d+/i;

/** The description does not say that the pull request is stacked on another one. */
export const descriptionNotStacked = new Criterion("description not stacked", (pr) => {
  const line = pr.body.split("\n").find((l) => STACK_PHRASE.test(l));
  return line ? fail(`description says "${line.trim().slice(0, 80)}"`) : pass("no stack phrase");
});

export function maxAdditions(limit: number): Criterion {
  return new Criterion(`at most ${limit} added lines`, (pr) =>
    pr.additions <= limit ? pass(`+${pr.additions}`) : fail(`+${pr.additions}`));
}

export function titleMatches(pattern: RegExp): Criterion {
  return new Criterion(`title matches ${pattern}`, (pr) =>
    pattern.test(pr.title) ? pass(pr.title) : fail("no match"));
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
  return fail(`${bad[0].name ?? bad[0].context}: ${outcome(bad[0])}` +
    (bad.length > 1 ? ` (and ${bad.length - 1} more)` : ""));
});

const GREEN = new Set(["SUCCESS", "SKIPPED", "NEUTRAL"]);

// Expensive criteria: one extra `gh` call per pull request they are asked about.

/** The branch does not contain the head of another open pull request. */
export const containsNoOpenHead = new Criterion("contains no other open head", async (pr, ctx) => {
  const commits = new Set(await pr.commits());
  const below = ctx.open.find((o) => o.number !== pr.number && commits.has(o.head));
  return below ? fail(`contains the head of #${below.number}`) : pass("independent");
});

/** Not stacked: targets `main`, does not say it is stacked, and contains no other open head. */
export const notStacked = allOf(targets("main"), descriptionNotStacked, containsNoOpenHead);

/**
 * The default for picking a pull request to review: ready, someone else's, untouched,
 * unstacked and green. Ordered cheapest first.
 */
export const reviewable = allOf(
  notDraft, notMine, targets("main"), noComments, descriptionNotStacked,
  checksGreen, containsNoOpenHead,
);
