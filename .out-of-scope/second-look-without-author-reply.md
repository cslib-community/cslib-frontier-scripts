# A second look without the author's reply

`find-pr.ts` does not list a pull request for re-review when its head has moved past the
reviewer's verdict but the author has not commented since. No age limit, flag or separate
group in the output changes that.

## The state in question

- The reviewer gave a verdict at head A.
- The author pushed head B.
- The author has not commented since the verdict.

Such a pull request is of neither the `re-review` nor the `fresh` kind. `re-review` rejects
it at `answeredSinceMyVerdict`. `fresh` rejects it at `noVerdictByMe`, because the reviewer
already gave a verdict.

## Why this is out of scope

The author's comment is the signal that a pull request is ready for a second look. A push
alone may be work in progress: an author who answers a REQUEST_CHANGES often pushes several
commits before saying that the points are addressed. Reviewing on a timer, say 12 hours
after the push, would spend a review on a head the author has not offered yet, and the
verdict would then cover a head that is about to move again.

The two kinds also stay disjoint this way. A pull request the reviewer gave a verdict on
is one for `re-review` and comes back as soon as the author replies; `fresh` never has to
reason about what the reviewer's own earlier verdict is worth.

There is one way back without the author's comment. When someone else mentions the
reviewer on such a pull request, it is listed as `asked`: a request by name stands
whatever the verdicts on the pull request are.

The state is not hidden. `find-pr.ts --explain` names it in the reason of each kind that
got as far as the verdict:

```
re-review: answered since my verdict: new head but no comment by <author> since my <KIND> of <date>
```

so this lists the pull requests in it:

```
node find-pr.ts --explain 2>&1 | grep "new head but no comment"
```

A pull request whose checks are not green is rejected for that first, by both kinds, and
does not show up there until they are.

A reviewer who wants to look at one anyway can review it by number. The script chooses
pull requests; it does not forbid any.

When this was decided, on 2026-12-07, none of the 20 pull requests rejected with "no
verdict by me" were in this state. Until 2026-12-16 the rule lived in a separate script,
`re-review-pr.ts`, which was merged into `find-pr.ts` unchanged in this respect.

## Prior requests

- #13: "A pull request with my verdict on an older head and no author reply is listed by
  neither script"
