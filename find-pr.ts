#!/usr/bin/env node
// List pull requests worth reviewing. Run `node find-pr.ts --help`.

import { parseArgs } from "node:util";
import {
  allOf, authoredBy, checksGreen, containsNoOpenHead, type Criterion, descriptionNotStacked,
  maxAdditions, noClaimOrVerdict, noComments, notDraft, notMine, targets, titleMatches,
} from "./lib/criteria.ts";
import { judgePullRequests, type Order } from "./lib/find.ts";
import { DEFAULT_REPO } from "./lib/pr.ts";

const HELP = `Usage: node find-pr.ts [options]

Lists open pull requests that are ready, not yours, target main, have no comments,
are not stacked on another open pull request, and have green checks.

  --repo OWNER/NAME     repository (default ${DEFAULT_REPO})
  --me LOGIN            your login (default: the account gh is signed in as)
  --first               print only the first match
  --limit N             stop after N matches
  --order ORDER         oldest (default), newest, smallest or largest
  --author LOGIN        only this author; repeat for several
  --max-additions N     at most N added lines
  --title REGEX         title must match (case-insensitive)
  --allow-comments      allow comments, as long as none is a claim or a verdict
  --allow-stacked       do not reject stacked pull requests
  --any-checks          do not require green checks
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
    "allow-comments": { type: "boolean" },
    "allow-stacked": { type: "boolean" },
    "any-checks": { type: "boolean" },
    explain: { type: "boolean" },
    json: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  },
});

if (values.help) {
  process.stdout.write(HELP);
  process.exit(0);
}

// Cheap criteria first; the ones that may cost a `gh` call per pull request go last.
const criteria: Criterion[] = [notDraft, notMine];
if (values.author) criteria.push(authoredBy(...values.author));
if (!values["allow-stacked"]) criteria.push(targets("main"), descriptionNotStacked);
criteria.push(values["allow-comments"] ? noClaimOrVerdict : noComments);
if (values["max-additions"]) criteria.push(maxAdditions(Number(values["max-additions"])));
if (values.title) criteria.push(titleMatches(new RegExp(values.title, "i")));
if (!values["any-checks"]) criteria.push(checksGreen);
if (!values["allow-stacked"]) criteria.push(containsNoOpenHead);

const judged = await judgePullRequests({
  repo: values.repo,
  me: values.me,
  criterion: allOf(...criteria),
  order: values.order as Order | undefined,
  limit: values.first ? 1 : values.limit ? Number(values.limit) : undefined,
});

const matches = judged.filter((j) => j.verdict.pass).map((j) => j.pr);

if (values.json) {
  const fields = matches.map((pr) => ({
    number: pr.number, title: pr.title, author: pr.author, url: pr.url,
    head: pr.head, additions: pr.additions, deletions: pr.deletions, createdAt: pr.createdAt,
  }));
  process.stdout.write(JSON.stringify(fields, null, 2) + "\n");
} else {
  for (const pr of matches) {
    const size = `+${pr.additions}/-${pr.deletions}`;
    console.log(`#${pr.number}\t${pr.author}\t${size}\t${pr.title}`);
  }
  if (matches.length === 0) console.log("No pull request meets the criteria.");
}

if (values.explain) {
  console.error("\nRejected:");
  for (const { pr, verdict } of judged) {
    if (!verdict.pass) console.error(`#${pr.number}\t${pr.author}\t${verdict.reason}`);
  }
}
