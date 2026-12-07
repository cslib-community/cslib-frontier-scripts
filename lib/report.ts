// Print what a finder found: the matches on standard output, as lines or as JSON, and on
// request the rejected pull requests with the reason on standard error.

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

export interface ReportOptions {
  json?: boolean;
  explain?: boolean;
}

export function report(judged: Judged[], options: ReportOptions = {}): void {
  const matches = judged.filter((j) => j.verdict.pass).map((j) => j.pr);

  if (options.json) {
    const fields = matches.map((pr) => ({
      number: pr.number,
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
    for (const pr of matches) {
      const size = `+${pr.additions}/-${pr.deletions}`;
      console.log(`#${pr.number}\t${pr.author}\t${size}\t${pr.title}`);
    }
    if (matches.length === 0) console.log("No pull request meets the criteria.");
  }

  for (const pr of matches) {
    const warning = windowWarning(pr);
    if (warning) console.error(warning);
  }

  if (options.explain) {
    console.error("\nRejected:");
    for (const { pr, verdict } of judged) {
      if (!verdict.pass) console.error(`#${pr.number}\t${pr.author}\t${verdict.reason}`);
    }
  }
}
