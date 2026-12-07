#!/usr/bin/env node
// List pull requests that are waiting for my second look. Run `node re-review-pr.ts --help`.

import { parseArgs } from "node:util";
import {
  allOf,
  answeredSinceMyVerdict,
  authoredBy,
  checksGreen,
  type Criterion,
  headNotTaken,
  isOpen,
  notDraft,
  notMine,
  remarkedByMe,
  titleMatches,
} from "./lib/criteria.ts";
import { judgePullRequest, judgePullRequests, type Order } from "./lib/find.ts";
import { exitWithFailure } from "./lib/github.ts";
import { DEFAULT_REPO } from "./lib/pr.ts";
import { report, windowWarning } from "./lib/report.ts";

const HELP = `Usage: node re-review-pr.ts [options]

Lists open pull requests that are ready, not yours and green, on which you gave a verdict
(APPROVE or REQUEST_CHANGES), and where since your most recent verdict the head has moved
and the author has commented. A pull request is left out when anyone, you included, has a
verdict that covers its current head, or an unexpired claim on it. A verdict on an older
head does not count, whoever gave it.

  --pr N                judge only pull request N, by the same criteria, and say why; exit
                        status 0 if it qualifies, 1 if not and 2 when GitHub could not be
                        asked. Run it right before claiming.
  --repo OWNER/NAME     repository (default ${DEFAULT_REPO})
  --me LOGIN            your login (default: the account the token belongs to)
  --first               print only the first match
  --limit N             stop after N matches
  --order ORDER         oldest (default), newest, smallest or largest
  --author LOGIN        only this author; repeat for several
  --title REGEX         title must match (case-insensitive)
  --any-checks          do not require green checks
  --allow-taken         keep pull requests with a verdict or a claim on the current head
  --explain             also print the rejected pull requests you commented on, with the reason
  --json                print matches as JSON; with --pr, the number, verdict and reason
`;

const { values } = parseArgs({
  options: {
    repo: { type: "string" },
    me: { type: "string" },
    pr: { type: "string" },
    first: { type: "boolean" },
    limit: { type: "string" },
    order: { type: "string" },
    author: { type: "string", multiple: true },
    title: { type: "string" },
    "any-checks": { type: "boolean" },
    "allow-taken": { type: "boolean" },
    explain: { type: "boolean" },
    json: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  },
});

if (values.help) {
  process.stdout.write(HELP);
  process.exit(0);
}

// Cheap criteria first. The ones after `checksGreen` share one request for each pull
// request that gets that far.
const criteria: Criterion[] = [isOpen, notDraft, notMine];
if (values.author) {
  criteria.push(authoredBy(...values.author));
}

if (values.title) {
  criteria.push(titleMatches(new RegExp(values.title, "i")));
}

if (!values["any-checks"]) {
  criteria.push(checksGreen);
}

criteria.push(answeredSinceMyVerdict);

if (!values["allow-taken"]) {
  criteria.push(headNotTaken);
}

if (values.pr !== undefined) {
  const number = Number(values.pr.replace(/^#/, ""));
  if (!Number.isInteger(number) || number <= 0) {
    console.error(`--pr takes a pull request number, not "${values.pr}"`);
    process.exit(2);
  }
  const { pr, verdict } = await judgePullRequest(number, {
    repo: values.repo,
    me: values.me,
    criterion: allOf(...criteria),
  }).catch(exitWithFailure);
  if (values.json) {
    const fields = { number: pr.number, qualifies: verdict.pass, reason: verdict.reason };
    process.stdout.write(JSON.stringify(fields, null, 2) + "\n");
  } else {
    console.log(
      verdict.pass
        ? `#${pr.number} qualifies for re-review at ${pr.head.slice(0, 7)}`
        : `#${pr.number} does not qualify: ${verdict.reason}`,
    );
  }
  const warning = verdict.pass && windowWarning(pr);
  if (warning) console.error(warning);
  process.exit(verdict.pass ? 0 : 1);
}

// For the list, `remarkedByMe` leads, so that every other rejection is of a pull request I
// commented on; it costs two searches in all.
criteria.unshift(remarkedByMe);

const judged = await judgePullRequests({
  repo: values.repo,
  me: values.me,
  criterion: allOf(...criteria),
  order: values.order as Order | undefined,
  limit: values.first ? 1 : values.limit ? Number(values.limit) : undefined,
}).catch(exitWithFailure);

// Most open pull requests are ones I never commented on. Saying so for each is noise.
const relevant = judged.filter(
  (j) => j.verdict.pass || !j.verdict.reason.startsWith(remarkedByMe.name),
);
report(relevant, { json: values.json, explain: values.explain });
