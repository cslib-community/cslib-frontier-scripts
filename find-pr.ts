#!/usr/bin/env node
// List pull requests to review. Run `node find-pr.ts --help`.

import { parseArgs } from "node:util";
import {
  allOf,
  authoredBy,
  type Criterion,
  issueOpen,
  maxAdditions,
  noConflicts,
  notDraft,
  notMine,
  titleMatches,
} from "./lib/criteria.ts";
import { judgePullRequest, judgePullRequests, type Order } from "./lib/find.ts";
import { exitWithFailure } from "./lib/github.ts";
import { KIND_NAMES, type KindName, reviewKinds } from "./lib/kinds.ts";
import { DEFAULT_REPO } from "./lib/pr.ts";
import { matchWarnings, report } from "./lib/report.ts";

const HELP = `Usage: node find-pr.ts [options]

Lists the open pull requests for you to review, each with its kind. All are ready and not
yours. The kinds, in the order they are listed; a pull request is of the first it meets:

  re-review   You gave a verdict (APPROVE or REQUEST_CHANGES), and since your most recent
              one the head has moved and the author has commented. Checks are green, and
              nobody has a verdict that covers the current head or an unexpired claim on
              it. A verdict on an older head does not count, whoever gave it.
  fresh       Targets main, is not stacked on another open pull request, has green checks
              and a free head: no verdict covers it and no unexpired claim is on it. You
              have given no verdict, and no unexpired hold is in force. Pull requests
              without any comment or review come first.
  asked       Someone mentioned you in a comment or review and you have not commented
              since. Targets main and is not stacked. Verdicts, claims and holds by others
              do not rule it out, and neither does a head without checks, which gets a
              warning; failing or unfinished checks do.

  --kind KIND           only this kind; repeat for several
  --pr N                judge only pull request N, by the same criteria, and say why; exit
                        status 0 if it qualifies, 1 if not and 2 when GitHub could not be
                        asked. Run it right before claiming. It does not test whether the
                        branch contains the head of another open pull request.
  --repo OWNER/NAME     repository (default ${DEFAULT_REPO})
  --me LOGIN            your login (default: the account the token belongs to)
  --first               print only the first match
  --limit N             stop after N matches
  --order ORDER         oldest (default), newest, smallest or largest, within each kind
  --author LOGIN        only this author; repeat for several
  --max-additions N     at most N added lines
  --title REGEX         title must match (case-insensitive)
  --untouched           only fresh pull requests without any comment or review
  --allow-conflicts     keep pull requests that conflict with their base
  --allow-closed-issue  keep pull requests whose body names, on its first line, an issue
                        that is closed
  --allow-stacked       fresh and asked: do not reject stacked pull requests
  --any-checks          do not look at the checks
  --allow-held          fresh: keep pull requests under an unexpired hold
  --allow-taken         re-review and fresh: keep pull requests with a verdict or a claim
                        on the current head
  --explain             also print the rejected pull requests, with the reason of each kind
                        that is about them
  --json                print matches as JSON; with --pr, the number, verdict, kind and
                        reason
`;

const { values } = parseArgs({
  options: {
    kind: { type: "string", multiple: true },
    pr: { type: "string" },
    repo: { type: "string" },
    me: { type: "string" },
    first: { type: "boolean" },
    limit: { type: "string" },
    order: { type: "string" },
    author: { type: "string", multiple: true },
    "max-additions": { type: "string" },
    title: { type: "string" },
    untouched: { type: "boolean" },
    "allow-conflicts": { type: "boolean" },
    "allow-closed-issue": { type: "boolean" },
    "allow-stacked": { type: "boolean" },
    "any-checks": { type: "boolean" },
    "allow-held": { type: "boolean" },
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

const isKind = (name: string): name is KindName => KIND_NAMES.some((k) => k === name);
const unknown = values.kind?.find((k) => !isKind(k));
if (unknown !== undefined) {
  console.error(`--kind takes ${KIND_NAMES.join(", ")}, not "${unknown}"`);
  process.exit(2);
}

let number: number | undefined;
if (values.pr !== undefined) {
  number = Number(values.pr.replace(/^#/, ""));
  if (!Number.isInteger(number) || number <= 0) {
    console.error(`--pr takes a pull request number, not "${values.pr}"`);
    process.exit(2);
  }
}

// What every kind requires. All but the last read only what the list of pull requests
// returned.
const shared: Criterion[] = [notDraft, notMine];
if (!values["allow-conflicts"]) {
  shared.push(noConflicts);
}

if (values.author) {
  shared.push(authoredBy(...values.author));
}

if (values["max-additions"]) {
  shared.push(maxAdditions(Number(values["max-additions"])));
}

if (values.title) {
  shared.push(titleMatches(new RegExp(values.title, "i")));
}

// Last, because it makes a request for a pull request that names an issue.
if (!values["allow-closed-issue"]) {
  shared.push(issueOpen);
}

const kinds = reviewKinds({
  // An untouched pull request has no verdict of mine and no mention, so it can only be fresh.
  only: values.untouched ? ["fresh"] : values.kind?.filter(isKind),
  untouched: values.untouched,
  allowStacked: values["allow-stacked"],
  anyChecks: values["any-checks"],
  allowHeld: values["allow-held"],
  allowTaken: values["allow-taken"],
  single: number !== undefined,
});

if (number !== undefined) {
  const { pr, verdict, kind } = await judgePullRequest(number, {
    repo: values.repo,
    me: values.me,
    shared: allOf(...shared),
    kinds,
  }).catch(exitWithFailure);
  if (values.json) {
    const fields = { number: pr.number, qualifies: verdict.pass, kind, reason: verdict.reason };
    process.stdout.write(JSON.stringify(fields, null, 2) + "\n");
  } else {
    console.log(
      verdict.pass
        ? `#${pr.number} qualifies as ${kind} at ${pr.head.slice(0, 7)}`
        : `#${pr.number} does not qualify: ${verdict.reason}`,
    );
  }
  if (verdict.pass) {
    for (const warning of matchWarnings(pr)) console.error(warning);
  }
  process.exit(verdict.pass ? 0 : 1);
}

const judged = await judgePullRequests({
  repo: values.repo,
  me: values.me,
  shared: allOf(...shared),
  kinds,
  order: values.order as Order | undefined,
  limit: values.first ? 1 : values.limit ? Number(values.limit) : undefined,
}).catch(exitWithFailure);

report(judged, { json: values.json, explain: values.explain });
