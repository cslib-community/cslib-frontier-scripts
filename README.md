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

lists the open pull requests for you to review. None is a draft and none is yours. Each is
printed as `#number`, kind, author, size and title. There are three kinds, listed in this
order, and a pull request is of the first kind it meets:

1. **`re-review`**: waiting for your second look. It is
   - one you gave a verdict on,
   - answered: since your most recent verdict the head has moved and the author has
     commented,
   - green: every check finished without failing, and
   - not taken: nobody, you included, has a verdict that covers the current head, and
     nobody holds an unexpired claim on it.
2. **`fresh`**: nobody is on it. It is
   - targeting `main` and not stacked on another open pull request,
   - green,
   - not one you gave a verdict on,
   - free at the current head: nobody has a verdict that covers it, and nobody holds an
     unexpired claim on it, and
   - not held: no `HOLD` line is in force.

   The pull requests without any comment or review come first, and after them the ones
   that have been commented on, claimed or reviewed but whose current head is free.

3. **`asked`**: someone else mentioned you (`@login`) in a comment or review and you have
   posted nothing there since. A mention counts as a request for a review, whatever its
   wording. The pull request targets `main` and is not stacked. Verdicts, claims and holds
   by others do not rule it out: a request by name stands when others have approved the
   current head or hold the pull request for your answer. Any later comment or review of
   yours, a claim line included, answers the mention. A mention in the description alone
   does not count. A head without checks does not rule it out either, and gets a warning
   on standard error; failing or unfinished checks do.

Because a pull request is of the first kind it meets, one that is free and also mentions
you is listed as `fresh`. Each kind is printed oldest first.

```
node find-pr.ts --first                      # the one to review next
node find-pr.ts --first --json               # the same, as JSON
node find-pr.ts --kind re-review             # only one kind; repeat --kind for several
node find-pr.ts --order smallest --limit 5
node find-pr.ts --author schoppmp --max-additions 1500
node find-pr.ts --title 'Crypto/LWE'
node find-pr.ts --untouched                  # only fresh ones without any comment or review
node find-pr.ts --allow-conflicts            # also ones that conflict with their base
node find-pr.ts --allow-closed-issue         # also ones whose issue is closed
node find-pr.ts --explain                    # also say why each other one was rejected
node find-pr.ts --help
```

`--first` and `--limit` count along the list, so `--first` prints a `re-review` when there
is one, else a `fresh` one, else an `asked` one. `--order` applies within each kind. The
JSON has `number`, `kind`, `title`, `author`, `url`, `head`, `additions`, `deletions` and
`createdAt`.

`--allow-stacked` (fresh and asked), `--any-checks`, `--allow-held` (fresh) and
`--allow-taken` (re-review and fresh) relax the corresponding criterion.

A pull request that conflicts with its base is left out, whatever its kind: it can be
reviewed, but it cannot be queued until the author merges the base in. `--allow-conflicts`
lists such pull requests too. When GitHub has not worked out yet whether a pull request
conflicts, it is listed with a warning on standard error; `--pr` right before claiming asks
again.

A pull request whose issue is closed is left out too, whatever its kind and whatever the
reason the issue was closed for. Its issues are the ones the first line of its body names
(`Part of #17987.`); a number there that is a pull request does not count, and neither does
a number further down. `--allow-closed-issue` lists such pull requests too. Use it when a
maintainer has closed an umbrella issue and said that its open pull requests still stand.

`--explain` prints each rejected pull request with the reason of every kind that is about
it. A kind is not about a pull request you never commented on (`re-review`) or that does
not mention you (`asked`), so `--kind re-review --explain` lists only the pull requests you
commented on.

The repository moves fast, so a pull request that was listed can be approved or merged a
few minutes later. Check again right before you claim one:

```
node find-pr.ts --pr 10095
```

judges that one pull request by the same criteria and says which kind it is, or why it is
none. Its exit status is 0 when the pull request qualifies and 1 when it does not, which
includes a pull request that has been merged or closed. It is 2 when GitHub could not be
asked, which includes a number that is not a pull request: do not read that as "does not
qualify". With `--json` it prints `number`, `qualifies`, `kind` and `reason`. It takes
`--kind` and the other options too. It does not test whether the branch contains the head
of another open pull request, which needs the list of all of them.

Some of the criteria need a closer look:

- **Not stacked** is three tests. A pull request can target `main` and still be stacked, so
  the finder also rejects a description that says "stacked on", "merge that first" or
  "depends on #N", and a branch that contains the head commit of another open pull request.
  A `re-review` is not tested for stacking or for its base branch.
- **Green** requires that checks exist. A head with no checks at all, such as a workflow
  waiting for approval, is rejected, except for an `asked` pull request.
- **Free at the current head** does not mean untouched. A pull request qualifies when its
  only claim has expired or was released without a verdict, when every verdict is about an
  older head, or when the comments are plain discussion. It costs one request for each
  pull request that has comments and passed everything before.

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
import { allOf, authoredBy, maxAdditions, notDraft, notMine } from "./lib/criteria.ts";
import { pickPullRequest } from "./lib/find.ts";
import { reviewKinds } from "./lib/kinds.ts";

const small = allOf(notDraft, notMine, maxAdditions(1000), authoredBy("schoppmp").not());
const pr = await pickPullRequest({
  shared: small,
  kinds: reviewKinds({ only: ["fresh"] }),
  order: "smallest",
});
console.log(pr?.number, pr?.title);
```

- `lib/criteria.ts`: the `Criterion` class, the combinators `allOf`, `anyOf` and `not`, the
  built-in criteria, and the preset `notStacked`.
- `lib/kinds.ts`: `reviewKinds`, which builds the three kinds, each a name, an optional
  cheap gate and a criterion.
- `lib/find.ts`: `findPullRequests`, `pickPullRequest` and `judgePullRequests`, which also
  returns the kind of each match and the rejected pull requests with the reason, and
  `judgePullRequest` for one pull request by number. They take `shared`, the criterion
  every kind requires, and `kinds`.
- `lib/pr.ts`: the `PullRequest` class, `fetchOpenPullRequests` and `fetchPullRequest`.
- `lib/report.ts`: prints matches and rejections for the script, and the warnings for a
  match with more than 100 comments or reviews or without checks.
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
