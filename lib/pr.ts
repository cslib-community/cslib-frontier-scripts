// Pull requests as GitHub reports them. The cheap fields come from one paginated GraphQL
// query for the whole repository: it asks for comment and review counts and the overall
// check state, not for the comments or checks themselves, because asking for those across
// every open pull request makes GitHub answer 502. The details (comments and reviews,
// individual checks, commits) are fetched per pull request, on first use.

import type { GitHub } from "./github.ts";

export const DEFAULT_REPO = "cslib-community/cslib-frontier";

const NODE_FIELDS = `
  number title url state isDraft mergeable baseRefName headRefName headRefOid
  additions deletions changedFiles body createdAt updatedAt
  author { login }
  comments { totalCount }
  reviews { totalCount }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }`;

const LIST_QUERY = `
query($owner: String!, $name: String!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, first: 50, after: $cursor,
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

// The newest 100 comments, reviews and commits of one pull request. `hasPreviousPage` says
// whether older comments or reviews were left out.
const ACTIVITY_QUERY = `
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      comments(last: 100) {
        pageInfo { hasPreviousPage }
        nodes { author { login } createdAt body }
      }
      reviews(last: 100) {
        pageInfo { hasPreviousPage }
        nodes { author { login } submittedAt body state commit { oid } }
      }
      commits(last: 100) { nodes { commit { oid committedDate } } }
    }
  }
}`;

const COMMITS_QUERY = `
query($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      commits(first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes { commit { oid } }
      }
    }
  }
}`;

const CHECKS_QUERY = `
query($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      statusCheckRollup {
        contexts(first: 100, after: $cursor) {
          pageInfo { hasNextPage endCursor }
          nodes {
            __typename
            ... on CheckRun { name status conclusion }
            ... on StatusContext { context state }
          }
        }
      }
    }
  }
}`;

// The numbers a pull request names, each asked for under its own alias. A number that is a
// pull request answers with its type alone.
const namedQuery = (numbers: number[]) => `
query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    ${numbers
      .map(
        (n) =>
          `i${n}: issueOrPullRequest(number: ${n}) { __typename ... on Issue { number state stateReason } }`,
      )
      .join("\n    ")}
  }
}`;

export type State = "OPEN" | "MERGED" | "CLOSED";

/** An issue a pull request names on the first line of its body. */
export interface NamedIssue {
  number: number;
  state: "OPEN" | "CLOSED";
  /** For a closed issue: COMPLETED, NOT_PLANNED or DUPLICATE. Null for an open one. */
  stateReason: string | null;
}

/**
 * The numbers written as `#N` on the first line of `body`, each once, in order. That line
 * is where a pull request says what it belongs to (`Part of #N.`); `#N` further down is
 * context. Pull requests here do not use closing keywords, so GitHub's own
 * `closingIssuesReferences` is empty.
 */
export function namedNumbers(body: string): number[] {
  const firstLine = body.split("\n", 1)[0];
  return [...new Set([...firstLine.matchAll(/#(\d+)\b/g)].map((m) => Number(m[1])))];
}

/** What `namedQuery` answers with: null for a number that does not exist. */
interface NamedView {
  repository: Record<string, ({ __typename: string } & Partial<NamedIssue>) | null>;
}

/** Whether the head merges into the base. UNKNOWN: GitHub has not computed it yet. */
export type Mergeable = "MERGEABLE" | "CONFLICTING" | "UNKNOWN";

interface ListNode {
  number: number;
  state: State;
  title: string;
  url: string;
  isDraft: boolean;
  mergeable: Mergeable;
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
  name?: string | null;
  context?: string | null;
  status?: string | null;
  conclusion?: string | null;
  state?: string | null;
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
  /** The newest 100 commits, oldest first. */
  commits: Commit[];
  /**
   * Whether the pull request has more than 100 comments or more than 100 reviews, so that
   * `remarks` holds only the newest 100 of each.
   */
  truncated: boolean;
}

interface ActivityView {
  comments: {
    pageInfo: { hasPreviousPage: boolean };
    nodes: { author: { login: string } | null; createdAt: string; body: string }[];
  };
  reviews: {
    pageInfo: { hasPreviousPage: boolean };
    nodes: {
      author: { login: string } | null;
      /** Null for a review that is not submitted yet: the reviewer's own pending one. */
      submittedAt: string | null;
      body: string;
      state: string;
      commit: { oid: string } | null;
    }[];
  };
  commits: { nodes: { commit: Commit }[] };
}

/** What a query for one pull request answers with. */
interface One<T> {
  repository: { pullRequest: T };
}

export class PullRequest {
  /** The client the details are fetched with. */
  readonly github: GitHub;
  readonly repo: string;
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly author: string;
  /** Always OPEN for a pull request from `fetchOpenPullRequests`. */
  readonly state: State;
  readonly isDraft: boolean;
  /**
   * Whether the head merges into the base without a conflict. UNKNOWN when GitHub has not
   * computed the answer yet, which asking starts.
   */
  readonly mergeable: Mergeable;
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

  private checksPromise: Promise<Check[]> | undefined;
  private commitsPromise: Promise<string[]> | undefined;
  private activityPromise: Promise<Activity> | undefined;
  private namedIssuesPromise: Promise<NamedIssue[]> | undefined;

  constructor(github: GitHub, repo: string, n: ListNode) {
    this.github = github;
    this.repo = repo;
    this.number = n.number;
    this.title = n.title;
    this.url = n.url;
    this.author = n.author?.login ?? "ghost";
    this.state = n.state;
    this.isDraft = n.isDraft;
    this.mergeable = n.mergeable;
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

  private variables() {
    const [owner, name] = this.repo.split("/");
    return { owner, name, number: this.number };
  }

  /** The individual checks on the head commit. Fetched once, on first use. */
  checks(): Promise<Check[]> {
    // Without a rollup the answer has no page information, which the paginator needs.
    this.checksPromise ??=
      this.checkState === null
        ? Promise.resolve([])
        : this.github.graphql
            .paginate<One<{ statusCheckRollup: { contexts: { nodes: Check[] } } | null }>>(
              CHECKS_QUERY,
              this.variables(),
            )
            .then(
              (r) => r.repository.pullRequest.statusCheckRollup?.contexts.nodes ?? [],
              // The head moved since the list was fetched and the new one has no rollup yet.
              (error: unknown) => {
                if ((error as { name?: unknown }).name === "MissingPageInfo") return [];
                throw error;
              },
            );
    return this.checksPromise;
  }

  /** The SHAs of the commits the pull request adds to its base. Fetched once, on first use. */
  commits(): Promise<string[]> {
    this.commitsPromise ??= this.github.graphql
      .paginate<One<{ commits: { nodes: { commit: { oid: string } }[] } }>>(
        COMMITS_QUERY,
        this.variables(),
      )
      .then((r) => r.repository.pullRequest.commits.nodes.map((n) => n.commit.oid));
    return this.commitsPromise;
  }

  /**
   * Comments and reviews with author and time, and commits with dates: the newest 100 of
   * each, in one request. Fetched once.
   */
  activity(): Promise<Activity> {
    this.activityPromise ??= this.github
      .graphql<One<ActivityView>>(ACTIVITY_QUERY, this.variables())
      .then(({ repository: { pullRequest: r } }) => ({
        remarks: [
          ...r.comments.nodes.map((c) => ({
            author: c.author?.login ?? "ghost",
            at: c.createdAt,
            body: c.body ?? "",
            state: null,
            commit: null,
          })),
          // A review without a submission time is the reviewer's own pending one: skip it.
          ...r.reviews.nodes.flatMap((v) =>
            v.submittedAt === null
              ? []
              : [
                  {
                    author: v.author?.login ?? "ghost",
                    at: v.submittedAt,
                    body: v.body ?? "",
                    state: v.state,
                    commit: v.commit?.oid ?? null,
                  },
                ],
          ),
        ].sort((a, b) => a.at.localeCompare(b.at)),
        commits: r.commits.nodes.map((n) => ({
          oid: n.commit.oid,
          committedDate: n.commit.committedDate,
        })),
        truncated: r.comments.pageInfo.hasPreviousPage || r.reviews.pageInfo.hasPreviousPage,
      }));
    return this.activityPromise;
  }

  /**
   * The issues named on the first line of the body, with their state, in one request.
   * A number that is a pull request or does not exist is left out. Fetched once; without a
   * number there is no request.
   */
  namedIssues(): Promise<NamedIssue[]> {
    const numbers = namedNumbers(this.body);
    const [owner, name] = this.repo.split("/");
    this.namedIssuesPromise ??=
      numbers.length === 0
        ? Promise.resolve([])
        : this.github
            .graphql<NamedView>(namedQuery(numbers), { owner, name })
            // GitHub reports a number that does not exist as an error next to the rest of
            // the answer. Only that error is tolerated.
            .catch((error: unknown) => {
              const e = error as { errors?: { type?: string }[]; data?: NamedView | null };
              const missing = e.errors?.every((x) => x.type === "NOT_FOUND");
              if (missing && e.data?.repository) return e.data;
              throw error;
            })
            .then((r) =>
              Object.values(r.repository).flatMap((n) =>
                n?.__typename === "Issue"
                  ? [{ number: n.number!, state: n.state!, stateReason: n.stateReason ?? null }]
                  : [],
              ),
            );
    return this.namedIssuesPromise;
  }
}

/** Every open pull request of `repo`, drafts included, oldest first. */
export async function fetchOpenPullRequests(
  github: GitHub,
  repo = DEFAULT_REPO,
): Promise<PullRequest[]> {
  const [owner, name] = repo.split("/");
  const all = await github.graphql.paginate<{
    repository: { pullRequests: { nodes: ListNode[] } };
  }>(LIST_QUERY, { owner, name });
  return all.repository.pullRequests.nodes.map((n) => new PullRequest(github, repo, n));
}

/** One pull request of `repo`, whatever its state. */
export async function fetchPullRequest(
  github: GitHub,
  repo: string,
  number: number,
): Promise<PullRequest> {
  const [owner, name] = repo.split("/");
  const response = await github.graphql<One<ListNode>>(ONE_QUERY, { owner, name, number });
  return new PullRequest(github, repo, response.repository.pullRequest);
}
