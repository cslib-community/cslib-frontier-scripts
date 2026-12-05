// Pull requests as GitHub reports them. The cheap fields come from one paginated GraphQL
// query for the whole repository: it asks for comment and review counts and the overall
// check state, not for the comments or checks themselves, because asking for those across
// every open pull request makes GitHub answer 502. The details (comment bodies, individual
// checks, commits) are fetched per pull request, on first use.

import { gh, ghJson } from "./gh.ts";

export const DEFAULT_REPO = "cslib-community/cslib-frontier";

const NODE_FIELDS = `
  number title url state isDraft baseRefName headRefName headRefOid
  additions deletions changedFiles body createdAt updatedAt
  author { login }
  comments { totalCount }
  reviews { totalCount }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }`;

const LIST_QUERY = `
query($owner: String!, $name: String!, $endCursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, first: 50, after: $endCursor,
                 orderBy: {field: CREATED_AT, direction: ASC}) {
      pageInfo { hasNextPage endCursor }
      nodes {${NODE_FIELDS}
      }
    }
  }
}`;

const ONE_QUERY = `
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {${NODE_FIELDS}
    }
  }
}`;

export type State = "OPEN" | "MERGED" | "CLOSED";

interface ListNode {
  number: number;
  state: State;
  title: string;
  url: string;
  isDraft: boolean;
  baseRefName: string;
  headRefName: string;
  headRefOid: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  body: string;
  createdAt: string;
  updatedAt: string;
  author: { login: string } | null;
  comments: { totalCount: number };
  reviews: { totalCount: number };
  commits: { nodes: { commit: { statusCheckRollup: { state: string } | null } }[] };
}

/** One entry of `statusCheckRollup`: a check run or a commit status. */
export interface Check {
  __typename: string;
  name?: string;
  context?: string;
  status?: string;
  conclusion?: string;
  state?: string;
}

/** An issue comment or a submitted review. */
export interface Remark {
  author: string;
  /** When the comment was posted or the review submitted. */
  at: string;
  body: string;
  /** For a review: APPROVED, CHANGES_REQUESTED, COMMENTED or DISMISSED. Null for a comment. */
  state: string | null;
  /** For a review: the commit it was submitted on. Null for a comment. */
  commit: string | null;
}

export interface Commit {
  oid: string;
  committedDate: string;
}

/** What happened on a pull request: who said what and when, and when commits were made. */
export interface Activity {
  /** Issue comments and reviews, oldest first. */
  remarks: Remark[];
  commits: Commit[];
}

interface ActivityView {
  comments: { author: { login: string } | null; createdAt: string; body: string }[];
  reviews: {
    author: { login: string } | null;
    submittedAt: string;
    body: string;
    state: string;
    commit: { oid: string } | null;
  }[];
  commits: Commit[];
}

export class PullRequest {
  readonly repo: string;
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly author: string;
  /** Always OPEN for a pull request from `fetchOpenPullRequests`. */
  readonly state: State;
  readonly isDraft: boolean;
  readonly base: string;
  readonly headRef: string;
  readonly head: string;
  readonly additions: number;
  readonly deletions: number;
  readonly changedFiles: number;
  readonly body: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** Issue comments on the pull request. */
  readonly commentCount: number;
  /** Submitted reviews, which is where inline comments live. */
  readonly reviewCount: number;
  /**
   * GitHub's summary of the checks on the head commit: SUCCESS, FAILURE, PENDING, ERROR or
   * EXPECTED, or null when no check has reported (for example a workflow awaiting approval).
   */
  readonly checkState: string | null;

  private remarksPromise: Promise<string[]> | undefined;
  private checksPromise: Promise<Check[]> | undefined;
  private commitsPromise: Promise<string[]> | undefined;
  private activityPromise: Promise<Activity> | undefined;

  constructor(repo: string, n: ListNode) {
    this.repo = repo;
    this.number = n.number;
    this.title = n.title;
    this.url = n.url;
    this.author = n.author?.login ?? "ghost";
    this.state = n.state;
    this.isDraft = n.isDraft;
    this.base = n.baseRefName;
    this.headRef = n.headRefName;
    this.head = n.headRefOid;
    this.additions = n.additions;
    this.deletions = n.deletions;
    this.changedFiles = n.changedFiles;
    this.body = n.body ?? "";
    this.createdAt = n.createdAt;
    this.updatedAt = n.updatedAt;
    this.commentCount = n.comments.totalCount;
    this.reviewCount = n.reviews.totalCount;
    this.checkState = n.commits.nodes[0]?.commit.statusCheckRollup?.state ?? null;
  }

  private view<T>(fields: string): Promise<T> {
    return ghJson<T>(["pr", "view", String(this.number), "--repo", this.repo, "--json", fields]);
  }

  /** Bodies of every issue comment and review. Fetched once, on first use. */
  remarks(): Promise<string[]> {
    if (this.commentCount + this.reviewCount === 0) return Promise.resolve([]);
    this.remarksPromise ??= this.view<{
      comments: { body: string }[];
      reviews: { body: string }[];
    }>("comments,reviews").then((r) => [...r.comments, ...r.reviews].map((x) => x.body ?? ""));
    return this.remarksPromise;
  }

  /** The individual checks on the head commit. Fetched once, on first use. */
  checks(): Promise<Check[]> {
    this.checksPromise ??= this.view<{ statusCheckRollup: Check[] }>("statusCheckRollup").then(
      (r) => r.statusCheckRollup ?? [],
    );
    return this.checksPromise;
  }

  /** The SHAs of the commits the pull request adds to its base. Fetched once, on first use. */
  commits(): Promise<string[]> {
    this.commitsPromise ??= this.view<{ commits: { oid: string }[] }>("commits").then((r) =>
      r.commits.map((c) => c.oid),
    );
    return this.commitsPromise;
  }

  /** Comments and reviews with author and time, and commits with dates. Fetched once. */
  activity(): Promise<Activity> {
    this.activityPromise ??= this.view<ActivityView>("comments,reviews,commits").then((r) => ({
      remarks: [
        ...r.comments.map((c) => ({
          author: c.author?.login ?? "ghost",
          at: c.createdAt,
          body: c.body ?? "",
          state: null,
          commit: null,
        })),
        ...r.reviews.map((v) => ({
          author: v.author?.login ?? "ghost",
          at: v.submittedAt,
          body: v.body ?? "",
          state: v.state,
          commit: v.commit?.oid ?? null,
        })),
      ].sort((a, b) => a.at.localeCompare(b.at)),
      commits: r.commits.map((c) => ({ oid: c.oid, committedDate: c.committedDate })),
    }));
    return this.activityPromise;
  }
}

/** Every open pull request of `repo`, drafts included, oldest first. */
export async function fetchOpenPullRequests(repo = DEFAULT_REPO): Promise<PullRequest[]> {
  const [owner, name] = repo.split("/");
  // With --paginate and --slurp, gh prints one JSON array holding every page's response.
  const pages = JSON.parse(
    await gh([
      "api",
      "graphql",
      "--paginate",
      "--slurp",
      "-f",
      `query=${LIST_QUERY}`,
      "-f",
      `owner=${owner}`,
      "-f",
      `name=${name}`,
    ]),
  ) as { data: { repository: { pullRequests: { nodes: ListNode[] } } } }[];
  return pages
    .flatMap((p) => p.data.repository.pullRequests.nodes)
    .map((n) => new PullRequest(repo, n));
}

/** One pull request of `repo`, whatever its state. */
export async function fetchPullRequest(repo: string, number: number): Promise<PullRequest> {
  const [owner, name] = repo.split("/");
  const response = await ghJson<{ data: { repository: { pullRequest: ListNode } } }>([
    "api",
    "graphql",
    "-f",
    `query=${ONE_QUERY}`,
    "-f",
    `owner=${owner}`,
    "-f",
    `name=${name}`,
    "-F",
    `number=${number}`,
  ]);
  return new PullRequest(repo, response.data.repository.pullRequest);
}

/**
 * The numbers of the open pull requests of `repo` that `login` has commented on or reviewed.
 * Two searches, so that a criterion can tell without a call for each pull request.
 */
export async function fetchRemarkedNumbers(repo: string, login: string): Promise<Set<number>> {
  const search = (flag: string) =>
    ghJson<{ number: number }[]>([
      "search",
      "prs",
      "--repo",
      repo,
      "--state",
      "open",
      flag,
      login,
      "--json",
      "number",
      "--limit",
      "1000",
    ]);
  const found = await Promise.all([search("--commenter"), search("--reviewed-by")]);
  return new Set(found.flat().map((f) => f.number));
}
