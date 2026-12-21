// Print what the finder found: the matches on standard output with their kind, as lines or
// as JSON, and on request the rejected pull requests with the reason on standard error.

import type { Judged } from "./find.ts";
import type { PullRequest } from "./pr.ts";

/**
 * A warning for a match with more than 100 comments or more than 100 reviews: only the
 * newest 100 of each are read, so an older verdict or claim may have been missed. A match
 * has no reason to carry the note that a rejection's reason ends with. Reads the counts
 * from the list, so it costs no request.
 */
export function windowWarning(pr: PullRequest): string | undefined {
  return pr.commentCount > 100 || pr.reviewCount > 100
    ? `#${pr.number} has ${pr.commentCount} comments and ${pr.reviewCount} reviews: ` +
        "only the newest 100 of each were read, so an older verdict or claim may have been missed"
    : undefined;
}

/**
 * The warnings for a match: `windowWarning`, that its head has no checks, which only a
 * pull request the reviewer was asked about, or `--any-checks`, lets through, and that
 * GitHub has not computed its merge state, which `noConflicts` lets through.
 */
export function matchWarnings(pr: PullRequest): string[] {
  const warnings = [windowWarning(pr)];
  if (pr.checkState === null) warnings.push(`#${pr.number} has no checks reported on its head`);
  if (pr.mergeable === "UNKNOWN") {
    warnings.push(`#${pr.number}: GitHub has not computed the merge state yet; it may conflict`);
  }
  return warnings.filter((w) => w !== undefined);
}

export interface ReportOptions {
  json?: boolean;
  explain?: boolean;
}

export function report(judged: Judged[], options: ReportOptions = {}): void {
  const matches = judged.filter((j) => j.verdict.pass);

  if (options.json) {
    const fields = matches.map(({ pr, kind }) => ({
      number: pr.number,
      kind,
      title: pr.title,
      author: pr.author,
      url: pr.url,
      head: pr.head,
      additions: pr.additions,
      deletions: pr.deletions,
      createdAt: pr.createdAt,
    }));
    process.stdout.write(JSON.stringify(fields, null, 2) + "\n");
  } else {
    for (const { pr, kind } of matches) {
      const size = `+${pr.additions}/-${pr.deletions}`;
      console.log(`#${pr.number}\t${kind}\t${pr.author}\t${size}\t${pr.title}`);
    }
    if (matches.length === 0) console.log("No pull request meets the criteria.");
  }

  for (const { pr } of matches) {
    for (const warning of matchWarnings(pr)) console.error(warning);
  }

  if (options.explain) {
    console.error("\nRejected:");
    for (const { pr, verdict } of judged) {
      if (!verdict.pass) console.error(`#${pr.number}\t${pr.author}\t${verdict.reason}`);
    }
  }
}
