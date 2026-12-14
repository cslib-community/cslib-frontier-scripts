#!/usr/bin/env node
// List pull requests worth reviewing. Run `node find-pr.ts --help`.

import { parseArgs } from "node:util";
import {
  allOf,
  askedOfMe,
  authoredBy,
  checksGreen,
  containsNoOpenHead,
  type Criterion,
  descriptionNotStacked,
  headNotTaken,
  maxAdditions,
  noComments,
  notDraft,
  notHeld,
  notMine,
  noVerdictByMe,
  targets,
  titleMatches,
} from "./lib/criteria.ts";
import { judgePullRequests, type Order } from "./lib/find.ts";
import { exitWithFailure } from "./lib/github.ts";
import { DEFAULT_REPO } from "./lib/pr.ts";
import { report } from "./lib/report.ts";

const HELP = `Usage: node find-pr.ts [options]

Lists open pull requests that are ready, not yours, target main, are not stacked on
another open pull request, have green checks, and whose current head is free: nobody
has a verdict that covers it or an unexpired claim on it. Pull requests under an
unexpired hold are left out, and those you gave a verdict on are left to
re-review-pr.ts. Those without any comment or review come first.

  --repo OWNER/NAME     repository (default ${DEFAULT_REPO})
  --me LOGIN            your login (default: the account the token belongs to)
  --first               print only the first match
  --limit N             stop after N matches
  --order ORDER         oldest (default), newest, smallest or largest, within each group
  --author LOGIN        only this author; repeat for several
  --max-additions N     at most N added lines
  --title REGEX         title must match (case-insensitive)
  --untouched           only pull requests without any comment or review
  --asked               only pull requests where someone mentioned you in a comment or
                        review and you have not commented since; verdicts and holds by
                        others, and a verdict of yours, do not rule one out
  --allow-stacked       do not reject stacked pull requests
  --any-checks          do not require green checks
  --allow-held          keep pull requests under an unexpired hold
  --explain             also print the rejected pull requests, with the reason
  --json                print matches as JSON
`;

const { values } = parseArgs({
  options: {
    repo: { type: "string" },
    me: { type: "string" },
    first: { type: "boolean" },
    limit: { type: "string" },
    order: { type: "string" },
    author: { type: "string", multiple: true },
    "max-additions": { type: "string" },
    title: { type: "string" },
    untouched: { type: "boolean" },
    asked: { type: "boolean" },
    "allow-stacked": { type: "boolean" },
    "any-checks": { type: "boolean" },
    "allow-held": { type: "boolean" },
    explain: { type: "boolean" },
    json: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  },
});

if (values.help) {
  process.stdout.write(HELP);
  process.exit(0);
}

// Cheap criteria first; the ones that may cost a request per pull request go last. The
// two that read the comments cost nothing for a pull request that has none.
const criteria: Criterion[] = [notDraft, notMine];

if (values.author) {
  criteria.push(authoredBy(...values.author));
}

if (!values["allow-stacked"]) {
  criteria.push(targets("main"), descriptionNotStacked);
}

if (values.untouched) {
  criteria.push(noComments);
}

if (values["max-additions"]) {
  criteria.push(maxAdditions(Number(values["max-additions"])));
}

if (values.title) {
  criteria.push(titleMatches(new RegExp(values.title, "i")));
}

if (!values["any-checks"]) {
  criteria.push(checksGreen);
}

// A request by name stands whoever else has a verdict, a claim or a hold on the pull
// request, so `--asked` takes the place of the three criteria that read those.
if (values.asked) {
  criteria.push(askedOfMe);
} else if (!values.untouched) {
  criteria.push(noVerdictByMe, headNotTaken);
}

// Costs nothing for a pull request without comments, so it needs no `--untouched` case.
if (!values["allow-held"] && !values.asked) {
  criteria.push(notHeld);
}

if (!values["allow-stacked"]) {
  criteria.push(containsNoOpenHead);
}

const judged = await judgePullRequests({
  repo: values.repo,
  me: values.me,
  criterion: allOf(...criteria),
  order: values.order as Order | undefined,
  untouchedFirst: true,
  limit: values.first ? 1 : values.limit ? Number(values.limit) : undefined,
}).catch(exitWithFailure);

report(judged, { json: values.json, explain: values.explain });
