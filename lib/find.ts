// Find pull requests to review: judge the open ones against the kinds, in priority order.

import { createGitHub, fetchLogin, type GitHub } from "./github.ts";
import { DEFAULT_REPO, fetchOpenPullRequests, fetchPullRequest, PullRequest } from "./pr.ts";
import {
  allOf,
  type Context,
  type Criterion,
  isOpen,
  notDraft,
  notMine,
  type Verdict,
} from "./criteria.ts";
import { type Kind, type KindName, reviewKinds } from "./kinds.ts";

export type Order = "oldest" | "newest" | "smallest" | "largest";

export interface FindOptions {
  repo?: string;
  /** What every kind requires. Defaults to `notDraft` and `notMine`. */
  shared?: Criterion;
  /** The kinds, in priority order. Defaults to `reviewKinds()`. */
  kinds?: Kind[];
  /** The reviewer's login. Defaults to the account the token belongs to. */
  me?: string;
  /** The client to ask GitHub with. Defaults to one built by `createGitHub`. */
  github?: GitHub;
  /**
   * The order within a kind. Defaults to `oldest`: the pull request that has waited longest
   * comes first.
   */
  order?: Order;
  /** Stop after this many matches. */
  limit?: number;
}

export interface Judged {
  pr: PullRequest;
  verdict: Verdict;
  /** The kind a match is of. Absent for a rejection. */
  kind?: KindName;
}

const compare: Record<Order, (a: PullRequest, b: PullRequest) => number> = {
  oldest: (a, b) => a.createdAt.localeCompare(b.createdAt),
  newest: (a, b) => b.createdAt.localeCompare(a.createdAt),
  smallest: (a, b) => a.additions - b.additions,
  largest: (a, b) => b.additions - a.additions,
};

const defaultShared = allOf(notDraft, notMine);

/** How many pull requests are judged at once, and so the most requests in flight. */
const BATCH = 16;

/** `fn` over `items`, a batch at a time, concurrently within a batch. Yields in order. */
async function* inBatches<T, R>(items: T[], fn: (item: T) => Promise<R>): AsyncGenerator<[T, R]> {
  for (let i = 0; i < items.length; i += BATCH) {
    const batch = items.slice(i, i + BATCH);
    const results = await Promise.all(batch.map(fn));
    for (const [j, result] of results.entries()) yield [batch[j], result];
  }
}

/**
 * Judge the open pull requests, one pass for each kind in priority order over the pull
 * requests no earlier kind matched, stopping once `limit` have matched. Returns the matches
 * in priority order and then the rejections, each with a reason from every kind that judged
 * it and whose gate it passed, so a caller can say why. A pull request that passed no gate
 * is left out. After an early stop, only the pull requests judged before the last match are
 * among the rejections, and the later kinds have not judged them.
 */
export async function judgePullRequests(options: FindOptions = {}): Promise<Judged[]> {
  const repo = options.repo ?? DEFAULT_REPO;
  const shared = options.shared ?? defaultShared;
  const kinds = options.kinds ?? reviewKinds();
  const github = options.github ?? (await createGitHub());
  const [me, open] = await Promise.all([
    options.me ?? fetchLogin(github),
    fetchOpenPullRequests(github, repo),
  ]);
  const ctx: Context = { repo, me, open };
  const byOrder = compare[options.order ?? "oldest"];
  const sorted = [...open].sort(byOrder);

  const matches: Judged[] = [];
  const rejections: Judged[] = [];
  /** The reasons the kinds gave so far, for each pull request that is still unmatched. */
  const reasons = new Map<PullRequest, string[]>();
  const rejected = (prs: Iterable<PullRequest>): Judged[] =>
    [...prs]
      .filter((pr) => reasons.get(pr)?.length)
      .map((pr) => ({ pr, verdict: { pass: false, reason: reasons.get(pr)!.join("; ") } }));

  // The shared criteria read only the list. A pull request they reject is reported when some
  // kind is about it: it passes a gate, or a kind has none.
  // A gate may make a request, so it is asked only when every kind has one.
  const gates = kinds.map((k) => k.gate);
  const aboutIt = async (pr: PullRequest) => {
    for (const gate of gates) {
      if (!gate || (await gate.check(pr, ctx)).pass) return true;
    }
    return false;
  };
  const judgeShared = async (pr: PullRequest) => {
    const verdict = await shared.check(pr, ctx);
    return { verdict, report: !verdict.pass && (gates.includes(undefined) || (await aboutIt(pr))) };
  };
  let remaining: PullRequest[] = [];
  for await (const [pr, { verdict, report }] of inBatches(sorted, judgeShared)) {
    if (verdict.pass) remaining.push(pr);
    else if (report) rejections.push({ pr, verdict });
  }

  for (const kind of kinds) {
    const tier = (pr: PullRequest) =>
      kind.untouchedFirst && pr.commentCount + pr.reviewCount > 0 ? 1 : 0;
    // The sort is stable, so within a tier the pull requests stay in the requested order.
    const candidates = [...remaining].sort((a, b) => tier(a) - tier(b));
    const judge = async (pr: PullRequest): Promise<Verdict | undefined> =>
      kind.gate && !(await kind.gate.check(pr, ctx)).pass
        ? undefined
        : kind.criterion.check(pr, ctx);
    const seen: PullRequest[] = [];
    const matched = new Set<PullRequest>();
    for await (const [pr, verdict] of inBatches(candidates, judge)) {
      seen.push(pr);
      if (verdict?.pass) {
        matches.push({ pr, verdict, kind: kind.name });
        matched.add(pr);
        if (matches.length === options.limit) {
          return [...matches, ...rejections, ...rejected(seen.filter((p) => !matched.has(p)))];
        }
      } else if (verdict) {
        reasons.set(pr, [...(reasons.get(pr) ?? []), `${kind.name}: ${verdict.reason}`]);
      }
    }
    remaining = remaining.filter((pr) => !matched.has(pr));
  }
  return [...matches, ...rejections, ...rejected(remaining)];
}

/**
 * Judge one pull request by number, whatever its state: it must be open and meet the shared
 * criteria, and it is of the first kind whose criterion it meets. Gates are not asked.
 * Fetches only that pull request, so the context has no list of the open ones: build the
 * kinds with `single`.
 */
export async function judgePullRequest(
  number: number,
  options: Pick<FindOptions, "repo" | "shared" | "kinds" | "me" | "github"> = {},
): Promise<Judged> {
  const repo = options.repo ?? DEFAULT_REPO;
  const github = options.github ?? (await createGitHub());
  const [me, pr] = await Promise.all([
    options.me ?? fetchLogin(github),
    fetchPullRequest(github, repo, number),
  ]);
  const ctx: Context = { repo, me, open: [] };
  const common = await allOf(isOpen, options.shared ?? defaultShared).check(pr, ctx);
  if (!common.pass) return { pr, verdict: common };
  const reasons: string[] = [];
  for (const kind of options.kinds ?? reviewKinds({ single: true })) {
    const verdict = await kind.criterion.check(pr, ctx);
    if (verdict.pass) return { pr, verdict, kind: kind.name };
    reasons.push(`${kind.name}: ${verdict.reason}`);
  }
  return { pr, verdict: { pass: false, reason: reasons.join("; ") } };
}

/** The open pull requests to review, in priority order. */
export async function findPullRequests(options: FindOptions = {}): Promise<PullRequest[]> {
  return (await judgePullRequests(options)).filter((j) => j.verdict.pass).map((j) => j.pr);
}

/** The first pull request to review, if there is one. */
export async function pickPullRequest(options: FindOptions = {}): Promise<PullRequest | undefined> {
  return (await findPullRequests({ ...options, limit: 1 }))[0];
}
