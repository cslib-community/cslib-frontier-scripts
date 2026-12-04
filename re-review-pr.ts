#!/usr/bin/env node
// List pull requests that are waiting for my second look. Run `node re-review-pr.ts --help`.

import { parseArgs } from "node:util";
import {
  allOf, answeredSinceMyFeedback, authoredBy, checksGreen, type Criterion, headNotTaken,
  notApprovedByMe, notDraft, notMine, remarkedByMe, titleMatches,
} from "./lib/criteria.ts";
import { judgePullRequests, type Order } from "./lib/find.ts";
import { DEFAULT_REPO } from "./lib/pr.ts";
import { report } from "./lib/report.ts";

const HELP = `Usage: node re-review-pr.ts [options]

Lists open pull requests that are ready, not yours and green, on which you gave feedback
without approving, and where since your most recent feedback there is a new commit and a
comment by the author. A pull request is left out when someone already has a verdict or
an unexpired claim on its current head.

  --repo OWNER/NAME     repository (default ${DEFAULT_REPO})
  --me LOGIN            your login (default: the account gh is signed in as)
  --first               print only the first match
  --limit N             stop after N matches
  --order ORDER         oldest (default), newest, smallest or largest
  --author LOGIN        only this author; repeat for several
  --title REGEX         title must match (case-insensitive)
  --any-checks          do not require green checks
  --allow-taken         keep pull requests with a verdict or a claim on the current head
  --explain             also print the rejected pull requests you commented on, with the reason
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

// Cheap criteria first. `remarkedByMe` leads, so that every other rejection is of a pull
// request I commented on; it costs two searches in all. The ones after `checksGreen` share
// one `gh` call for each pull request that gets that far.
const criteria: Criterion[] = [remarkedByMe, notDraft, notMine];
if (values.author) criteria.push(authoredBy(...values.author));
if (values.title) criteria.push(titleMatches(new RegExp(values.title, "i")));
if (!values["any-checks"]) criteria.push(checksGreen);
criteria.push(notApprovedByMe, answeredSinceMyFeedback);
if (!values["allow-taken"]) criteria.push(headNotTaken);

const judged = await judgePullRequests({
  repo: values.repo,
  me: values.me,
  criterion: allOf(...criteria),
  order: values.order as Order | undefined,
  limit: values.first ? 1 : values.limit ? Number(values.limit) : undefined,
});

// Most open pull requests are ones I never commented on. Saying so for each is noise.
const relevant = judged.filter((j) =>
  j.verdict.pass || !j.verdict.reason.startsWith(remarkedByMe.name));
report(relevant, { json: values.json, explain: values.explain });
