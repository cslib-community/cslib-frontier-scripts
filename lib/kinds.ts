// The kinds of pull request to review, in priority order. A pull request is of the first
// kind it meets, so a later kind lists only what the earlier ones left.

import {
  allOf,
  answeredSinceMyVerdict,
  askedOfMe,
  checksGreen,
  checksGreenOrAbsent,
  containsNoOpenHead,
  type Criterion,
  descriptionNotStacked,
  headNotTaken,
  mentionsMe,
  noComments,
  notHeld,
  noVerdictByMe,
  remarkedByMe,
  targets,
} from "./criteria.ts";

export const KIND_NAMES = ["re-review", "fresh", "asked"] as const;
export type KindName = (typeof KIND_NAMES)[number];

export interface Kind {
  name: KindName;
  /**
   * Whether the kind is about the pull request at all, judged before `criterion` when many
   * pull requests are judged. When it fails, the kind gives no reason for the rejection:
   * most pull requests are ones the reviewer never commented on, and saying so for each is
   * noise.
   */
  gate?: Criterion;
  criterion: Criterion;
  /** Judge and list the pull requests without any comment or review first. */
  untouchedFirst?: boolean;
}

export interface KindOptions {
  /** Only these kinds. Defaults to all of them. The order is always that of `KIND_NAMES`. */
  only?: readonly KindName[];
  /** `fresh`: only pull requests without any comment or review. */
  untouched?: boolean;
  /** `fresh` and `asked`: do not reject stacked pull requests. */
  allowStacked?: boolean;
  /** Do not look at the checks. */
  anyChecks?: boolean;
  /** `fresh`: keep pull requests under an unexpired hold. */
  allowHeld?: boolean;
  /** `re-review` and `fresh`: keep pull requests with a verdict or claim on the current head. */
  allowTaken?: boolean;
  /**
   * The kinds are for one pull request fetched by number, so there is no list of the open
   * ones: leave out `containsNoOpenHead`, which reads it.
   */
  single?: boolean;
}

/**
 * The kinds, each with the criteria that come after the ones every kind shares (not a
 * draft, not the reviewer's own, and the caller's filters). Cheap criteria first.
 *
 * - `re-review`: the reviewer gave a verdict, the head has moved past it and the author has
 *   answered. Stacking and the base branch are not tested.
 * - `fresh`: unstacked, green, without a verdict by the reviewer, with nobody on the current
 *   head and not held.
 * - `asked`: someone mentioned the reviewer, who has not posted since. Verdicts, claims and
 *   holds by others do not rule it out, and neither does a head without checks.
 */
export function reviewKinds(options: KindOptions = {}): Kind[] {
  const stacking = options.allowStacked ? [] : [targets("main"), descriptionNotStacked];
  const openHead = options.allowStacked || options.single ? [] : [containsNoOpenHead];
  const free = options.allowTaken ? [] : [headNotTaken];
  const kinds: Kind[] = [
    {
      name: "re-review",
      gate: remarkedByMe,
      criterion: allOf(
        ...(options.anyChecks ? [] : [checksGreen]),
        answeredSinceMyVerdict,
        ...free,
      ),
    },
    {
      name: "fresh",
      untouchedFirst: true,
      criterion: allOf(
        ...stacking,
        ...(options.untouched ? [noComments] : []),
        ...(options.anyChecks ? [] : [checksGreen]),
        noVerdictByMe,
        ...free,
        ...(options.allowHeld ? [] : [notHeld]),
        ...openHead,
      ),
    },
    {
      name: "asked",
      gate: mentionsMe,
      criterion: allOf(
        ...stacking,
        ...(options.anyChecks ? [] : [checksGreenOrAbsent]),
        askedOfMe,
        ...openHead,
      ),
    },
  ];
  const only = options.only;
  return only ? kinds.filter((k) => only.includes(k.name)) : kinds;
}
