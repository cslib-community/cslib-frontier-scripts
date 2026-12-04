# cslib-frontier-scripts

Personal tooling for reviewing pull requests in
[cslib-community/cslib-frontier](https://github.com/cslib-community/cslib-frontier).

## Requirements

- Node 24 or later, which runs the TypeScript files directly. There is no build step and
  there are no dependencies.
- The [`gh`](https://cli.github.com) CLI, signed in (`gh auth status`).

## Finding a pull request to review

```
node find-pr.ts
```

lists the open pull requests that are

- not drafts,
- not yours,
- targeting `main`,
- without any comment or review (so nobody has claimed them),
- not stacked on another open pull request, and
- green: every check finished without failing.

They are printed oldest first, as `#number`, author, size and title.

```
node find-pr.ts --first                      # just the one that has waited longest
node find-pr.ts --first --json               # the same, as JSON
node find-pr.ts --order smallest --limit 5   # the five smallest
node find-pr.ts --author schoppmp --max-additions 1500
node find-pr.ts --title 'Crypto/LWE'
node find-pr.ts --explain                    # also say why each other one was rejected
node find-pr.ts --help
```

`--allow-comments`, `--allow-stacked` and `--any-checks` relax the corresponding criterion.

Two of the criteria are stricter than they sound:

- **Not stacked** is three tests. A pull request can target `main` and still be stacked, so
  the finder also rejects a description that says "stacked on", "merge that first" or
  "depends on #N", and a branch that contains the head commit of another open pull request.
- **Green** requires that checks exist. A head with no checks at all, such as a workflow
  waiting for approval, is rejected.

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
  built-in criteria, and the presets `reviewable` and `notStacked`.
- `lib/find.ts`: `findPullRequests`, `pickPullRequest` and `judgePullRequests`, which also
  returns the rejected pull requests with the reason.
- `lib/pr.ts`: the `PullRequest` class and `fetchOpenPullRequests`.
- `lib/gh.ts`: the wrapper around `gh`.

A new criterion is a name and a function that returns a verdict:

```ts
import { Criterion } from "./lib/criteria.ts";

const touchesFewFiles = new Criterion("few files", (pr) => ({
  pass: pr.changedFiles <= 5,
  reason: `${pr.changedFiles} file(s)`,
}));
```

`allOf` stops at the first failure, so put cheap criteria first. A criterion that calls
`pr.remarks()`, `pr.checks()` or `pr.commits()` costs one `gh` call for each pull request it
is asked about.
