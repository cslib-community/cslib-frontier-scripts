# cslib-frontier-scripts

Personal tooling for reviewing pull requests in
[cslib-community/cslib-frontier](https://github.com/cslib-community/cslib-frontier).

## Requirements

- Node 26 or later, which runs the TypeScript files directly. There is no build step.
- `npm ci`, run once in this directory. It installs
  [`octokit`](https://github.com/octokit/octokit.js), the one runtime dependency, and the
  development tools, [Prettier](https://prettier.io) and TypeScript. Only `--help` works
  without it.
- A GitHub token. The scripts take `GH_TOKEN`, else `GITHUB_TOKEN`, else the token of a
  signed-in [`gh`](https://cli.github.com) CLI (`gh auth token`). `gh` is optional: with
  one of the variables set it is never run. The token is read, never stored.

When GitHub cannot be asked (no token, a refused or failed request), a script prints one
line to standard error and exits with status 2. A 5xx answer is retried first. A rate-limit
answer is not waited out: it is reported as a failure.

Before committing a change to the scripts, format with `npm run format` and check types
with `npm run typecheck`. CI checks both.

## Finding a pull request to review

```
node find-pr.ts
```

lists the open pull requests that are

- not drafts,
- not yours,
- targeting `main`,
- not stacked on another open pull request,
- green: every check finished without failing,
- not ones you gave a verdict on (those are for `re-review-pr.ts`, below),
- free at the current head: nobody has a verdict that covers it, and nobody holds an
  unexpired claim on it, and
- not held: no `HOLD` line is in force.

They are printed as `#number`, author, size and title. The pull requests without any
comment or review come first, and after them the ones that have been commented on,
claimed or reviewed but whose current head is free. Each group is printed oldest first.

```
node find-pr.ts --first                      # just the one that has waited longest
node find-pr.ts --first --json               # the same, as JSON
node find-pr.ts --order smallest --limit 5   # the five smallest
node find-pr.ts --author schoppmp --max-additions 1500
node find-pr.ts --title 'Crypto/LWE'
node find-pr.ts --untouched                  # only those without any comment or review
node find-pr.ts --asked                      # only those where you were asked by name
node find-pr.ts --explain                    # also say why each other one was rejected
node find-pr.ts --help
```

`--allow-stacked`, `--any-checks` and `--allow-held` relax the corresponding criterion.
`--untouched` tightens the verdict and claim criteria into one: no comment and no review at
all.

`--asked` lists the pull requests where someone else mentioned you (`@login`) in a comment or
review and you have posted nothing there since. It takes the place of the verdict, claim and
hold criteria: a request by name stands when others have approved the current head or hold
the pull request for your answer, and neither this default listing nor `re-review-pr.ts`
shows such a pull request. Any later comment or review of yours, a claim line included,
answers the mention. A mention in the description alone does not count. It costs one search,
and one request for each pull request that mentions you.

Some of the criteria need a closer look:

- **Not stacked** is three tests. A pull request can target `main` and still be stacked, so
  the finder also rejects a description that says "stacked on", "merge that first" or
  "depends on #N", and a branch that contains the head commit of another open pull request.
- **Green** requires that checks exist. A head with no checks at all, such as a workflow
  waiting for approval, is rejected.
- **Free at the current head** does not mean untouched. A pull request qualifies when its
  only claim has expired or was released without a verdict, when every verdict is about an
  older head, or when the comments are plain discussion. "How the terms are read" below
  says what a verdict is and when it covers the head. It costs one request for each
  pull request that has comments and passed everything before.

## Finding a pull request to review again

```
node re-review-pr.ts
```

lists the open pull requests that are waiting for your second look. Each one is

- not a draft and not yours,
- one you gave a verdict on,
- answered: since your most recent verdict the head has moved and the author has commented,
- green, and
- not taken: nobody, you included, has a verdict that covers the current head, and nobody
  holds an unexpired claim on it.

It takes `--first`, `--limit`, `--order`, `--author`, `--title`, `--json`, `--explain` and
`--any-checks` as `find-pr.ts` does, and `--allow-taken` to relax the last criterion.
`--explain` lists only the rejected pull requests you commented on.

The repository moves fast, so a pull request that was listed can be approved or merged a
few minutes later. Check again right before you claim one:

```
node re-review-pr.ts --pr 10095
```

judges that one pull request by the same criteria and says why. Its exit status is 0 when
the pull request qualifies and 1 when it does not, which includes a pull request that has
been merged or closed. It is 2 when GitHub could not be asked, which includes a number
that is not a pull request: do not read that as "does not qualify". With `--json` it prints
`number`, `qualifies` and `reason`.

How the terms are read:

- **A verdict** is a line that starts with `APPROVE` or `REQUEST_CHANGES` (bold or not), or
  a GitHub review that approves or requests changes. It is about the commit that `at <sha>`
  on that line names, or else the commit the GitHub review was submitted on.
- **Your most recent verdict** is the anchor. Your other comments and your `CLAIM` lines do
  not make a pull request qualify, and commenting after the author's fix does not take it
  off the list.
- **The head has moved** when the current head is not the commit your verdict is about. A
  verdict that names no commit falls back to dates: some commit must be dated after it.
- **A verdict covers the current head** when it is about the head commit, or names no
  commit and was given after the head was committed. An approval of an older head covers
  nothing, whoever gave it: a pull request you approved comes back when the author pushes
  and comments again.
- **A hold is in force** when a `HOLD owner=<id> until=<time>` line has an `until` that is
  still ahead and its owner has not posted `HOLD-RELEASED by=<id>` in a later comment or
  review. A hold stops queueing, not review, but a held pull request is usually waiting for
  something a review does not supply, such as a lower pull request or a source check, and
  an approval of it cannot be queued. A hold does not name a head, so it outlasts a push.
  Whether the account that posted the line has write access is not checked.
- **Only the newest 100 comments and the newest 100 reviews** of a pull request are read.
  When a pull request has more and the answer rests on not finding something (no verdict by
  you, no verdict or live claim at the head, no hold in force), an older verdict, claim or
  hold may have been missed. A rejection's reason then ends with "(only the newest 100
  comments and reviews read)", and a match is followed by a warning on standard error that
  names the pull request.

## Using the library

Criteria are values that combine:

```ts
import { allOf, authoredBy, maxAdditions, reviewable } from "./lib/criteria.ts";
import { pickPullRequest } from "./lib/find.ts";

const small = reviewable.and(maxAdditions(1000), authoredBy("schoppmp").not());
const pr = await pickPullRequest({ criterion: small, order: "smallest" });
console.log(pr?.number, pr?.title);
```

- `lib/criteria.ts`: the `Criterion` class, the combinators `allOf`, `anyOf` and `not`, the
  built-in criteria, and the presets `reviewable`, `notStacked` and `awaitingReReview`.
- `lib/find.ts`: `findPullRequests`, `pickPullRequest` and `judgePullRequests`, which also
  returns the rejected pull requests with the reason, and `judgePullRequest` for one
  pull request by number.
- `lib/pr.ts`: the `PullRequest` class, `fetchOpenPullRequests` and `fetchPullRequest`.
- `lib/report.ts`: prints matches and rejections for the scripts, and the warning for a
  match with more than 100 comments or reviews.
- `lib/github.ts`: the Octokit client, token resolution and failure reporting
  (`createGitHub`, `fetchLogin`, `exitWithFailure`). The functions in `lib/find.ts` build a
  client themselves; pass your own as `github` in their options to reuse one.

A new criterion is a name and a function that returns a verdict:

```ts
import { Criterion } from "./lib/criteria.ts";

const touchesFewFiles = new Criterion("few files", (pr) => ({
  pass: pr.changedFiles <= 5,
  reason: `${pr.changedFiles} file(s)`,
}));
```

`allOf` stops at the first failure, so put cheap criteria first. A criterion that calls
`pr.checks()`, `pr.commits()` or `pr.activity()` costs one request for each
pull request it is asked about.
