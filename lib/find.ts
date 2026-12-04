// Find pull requests that meet a criterion.

import { currentLogin } from "./gh.ts";
import { DEFAULT_REPO, fetchOpenPullRequests, PullRequest } from "./pr.ts";
import { type Context, type Criterion, reviewable, type Verdict } from "./criteria.ts";

export type Order = "oldest" | "newest" | "smallest" | "largest";

export interface FindOptions {
  repo?: string;
  /** Defaults to `reviewable`. */
  criterion?: Criterion;
  /** The reviewer's login. Defaults to the account `gh` is signed in as. */
  me?: string;
  /** Defaults to `oldest`: the pull request that has waited longest comes first. */
  order?: Order;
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
  const [me, open] = await Promise.all([
    options.me ?? currentLogin(),
    fetchOpenPullRequests(repo),
  ]);
  const ctx: Context = { repo, me, open };
  const judged: Judged[] = [];
  let passed = 0;
  for (const pr of [...open].sort(compare[options.order ?? "oldest"])) {
    const verdict = await criterion.check(pr, ctx);
    judged.push({ pr, verdict });
    if (verdict.pass && ++passed === options.limit) break;
  }
  return judged;
}

/** The open pull requests that meet the criterion. */
export async function findPullRequests(options: FindOptions = {}): Promise<PullRequest[]> {
  return (await judgePullRequests(options)).filter((j) => j.verdict.pass).map((j) => j.pr);
}

/** The first pull request that meets the criterion, if there is one. */
export async function pickPullRequest(options: FindOptions = {}): Promise<PullRequest | undefined> {
  return (await findPullRequests({ ...options, limit: 1 }))[0];
}
