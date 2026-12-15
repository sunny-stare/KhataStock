# Phase B verification baseline

This evidence refers to the ShopLedger source repository before the
KhataStock v0 import.

On 10 December 2026, the locked install and all 20 tests passed on GitHub
Actions at `2c18b1874d9e365d1f196eb03d8d738b03dc51ab`. The workflow checked
out that revision on Ubuntu 24.04 without the inherited database. The HTTP
tests used [the synthetic fixture](../../fixtures/demo.json) and fresh
in-memory stores. The local Windows run also passed all 20 tests and the
application database's SHA-256 matched before and after the run.

| Run | Revision | `npm ci` exit | `npm test --silent` exit | Tests |
|---|---|---:|---:|---|
| [Deliberate assertion failure](https://github.com/sunny-stare/ShopLedger/actions/runs/48578254761) | `b1673a33c513c6002dd999c49b826542fb8261a7` | 0 | 1 | 20 passed, 1 failed |
| [Phase B baseline](https://github.com/sunny-stare/ShopLedger/actions/runs/48578298389) | `2c18b1874d9e365d1f196eb03d8d738b03dc51ab` | 0 | 0 | 20 passed |

The probe branch added one deliberately false status-code assertion and
changed only the workflow's push filter to trigger on that branch. The
locked install succeeded and the test step failed at the intended assertion.
Both runs uploaded evidence. The probe branch remains available to reproduce
the failure.

The successful run's artifact is preserved here as downloaded.

- [Run metadata and exit codes](run.txt)
- [Locked install output](npm-ci.txt)
- [Raw TAP output](npm-test.tap)
- [Sanitized HTTP results](http.jsonl) with asserted statuses, synthetic billing
  figures and state checks. Request headers, export bodies and invoice HTML
  are excluded.

To repeat, use the [locked setup](../../README.md) on the baseline revision,
then run `npm ci` and `npm test --silent`. Omitting `--silent` runs the same
suite with the npm script banner. GitHub Actions uploads these four files
for each run that reaches the install step, with the checkout SHA in the
artifact name and metadata.

The write-failure tests inject an error before the demo store commits. They
verify the HTTP error, exact preservation of the prior state, and one
successful application when the operation is retried. Recovery from an
interrupted persistent JSON write remains outside this baseline.
