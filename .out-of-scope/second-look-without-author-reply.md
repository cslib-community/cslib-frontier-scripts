# A second look without the author's reply

`re-review-pr.ts` does not list a pull request whose head has moved past the reviewer's
verdict when the author has not commented since. No age limit, flag or separate group in
the output changes that.

## The state in question

- The reviewer gave a verdict at head A.
- The author pushed head B.
- The author has not commented since the verdict.

Neither script lists such a pull request. `find-pr.ts` rejects it at `noVerdictByMe`,
because the reviewer already gave a verdict. `re-review-pr.ts` rejects it at
`answeredSinceMyVerdict`.

## Why this is out of scope

The author's comment is the signal that a pull request is ready for a second look. A push
alone may be work in progress: an author who answers a REQUEST_CHANGES often pushes several
commits before saying that the points are addressed. Reviewing on a timer, say 12 hours
after the push, would spend a review on a head the author has not offered yet, and the
verdict would then cover a head that is about to move again.

The two scripts also stay disjoint this way. A pull request the reviewer gave a verdict on
belongs to `re-review-pr.ts` and comes back as soon as the author replies; `find-pr.ts`
never has to reason about the reviewer's own earlier verdicts.

The state is not hidden. `find-pr.ts --explain` names it in the reason:

```
no verdict by me: new head but no comment by <author> since my <KIND> of <date>
```

so this lists every pull request in it:

```
node find-pr.ts --explain 2>&1 | grep "new head but no comment"
```

A reviewer who wants to look at one anyway can review it by number. The scripts choose
pull requests; they do not forbid any.

When this was decided, on 2026-12-07, none of the 20 pull requests rejected with "no
verdict by me" were in this state.

## Prior requests

- #13: "A pull request with my verdict on an older head and no author reply is listed by
  neither script"
