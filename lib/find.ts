// Find pull requests that meet a criterion.

import { createGitHub, fetchLogin, type GitHub } from "./github.ts";
import { DEFAULT_REPO, fetchOpenPullRequests, fetchPullRequest, PullRequest } from "./pr.ts";
import { type Context, type Criterion, reviewable, type Verdict } from "./criteria.ts";

export type Order = "oldest" | "newest" | "smallest" | "largest";

export interface FindOptions {
  repo?: string;
  /** Defaults to `reviewable`. */
  criterion?: Criterion;
  /** The reviewer's login. Defaults to the account the token belongs to. */
  me?: string;
  /** The client to ask GitHub with. Defaults to one built by `createGitHub`. */
  github?: GitHub;
  /** Defaults to `oldest`: the pull request that has waited longest comes first. */
  order?: Order;
  /**
   * Put pull requests without any comment or review ahead of the others; `order` applies
   * within each group.
   */
  untouchedFirst?: boolean;
  /** Stop after this many matches. */
  limit?: number;
}

export interface Judged {
  pr: PullRequest;
  verdict: Verdict;
}

const compare: Record<Order, (a: PullRequest, b: PullRequest) => number> = {
  oldest: (a, b) => a.createdAt.localeCompare(b.createdAt),
  newest: (a, b) => b.createdAt.localeCompare(a.createdAt),
  smallest: (a, b) => a.additions - b.additions,
  largest: (a, b) => b.additions - a.additions,
};

/**
 * Judge every open pull request, in the requested order, stopping once `limit` have passed.
 * Returns each pull request that was looked at with its verdict, so a caller can also say
 * why the others were rejected.
 */
export async function judgePullRequests(options: FindOptions = {}): Promise<Judged[]> {
  const repo = options.repo ?? DEFAULT_REPO;
  const criterion = options.criterion ?? reviewable;
  const github = options.github ?? (await createGitHub());
  const [me, open] = await Promise.all([
    options.me ?? fetchLogin(github),
    fetchOpenPullRequests(github, repo),
  ]);
  const ctx: Context = { repo, me, open };
  const byOrder = compare[options.order ?? "oldest"];
  const tier = (pr: PullRequest) =>
    options.untouchedFirst && pr.commentCount + pr.reviewCount > 0 ? 1 : 0;
  const sorted = [...open].sort((a, b) => tier(a) - tier(b) || byOrder(a, b));
  const judged: Judged[] = [];
  let passed = 0;
  // Judge a batch at a time, concurrently, so that criteria that make a request do not wait on
  // one another. The results stay in order, and nothing after the last wanted match is kept.
  for (let i = 0; i < sorted.length; i += BATCH) {
    const batch = sorted.slice(i, i + BATCH);
    const verdicts = await Promise.all(batch.map((pr) => criterion.check(pr, ctx)));
    for (const [j, verdict] of verdicts.entries()) {
      judged.push({ pr: batch[j], verdict });
      if (verdict.pass && ++passed === options.limit) return judged;
    }
  }
  return judged;
}

/**
 * Judge one pull request by number, whatever its state. Fetches only that pull request, so
 * the context has no list of the open ones: do not use a criterion that reads `ctx.open`.
 */
export async function judgePullRequest(
  number: number,
  options: Pick<FindOptions, "repo" | "criterion" | "me" | "github"> = {},
): Promise<Judged> {
  const repo = options.repo ?? DEFAULT_REPO;
  const github = options.github ?? (await createGitHub());
  const [me, pr] = await Promise.all([
    options.me ?? fetchLogin(github),
    fetchPullRequest(github, repo, number),
  ]);
  return { pr, verdict: await (options.criterion ?? reviewable).check(pr, { repo, me, open: [] }) };
}

/** How many pull requests are judged at once, and so the most requests in flight. */
const BATCH = 16;

/** The open pull requests that meet the criterion. */
export async function findPullRequests(options: FindOptions = {}): Promise<PullRequest[]> {
  return (await judgePullRequests(options)).filter((j) => j.verdict.pass).map((j) => j.pr);
}

/** The first pull request that meets the criterion, if there is one. */
export async function pickPullRequest(options: FindOptions = {}): Promise<PullRequest | undefined> {
  return (await findPullRequests({ ...options, limit: 1 }))[0];
}
