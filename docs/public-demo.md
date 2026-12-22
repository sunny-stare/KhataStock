# Always-on synthetic register

Open the [public register](https://f21eg6js3g.execute-api.ap-south-1.amazonaws.com/).
Each new cookie session starts with the synthetic fixture. A private browser
window lets you try the sale again. Use fictional entries in this public demo.

The Mumbai HTTP API invokes a Node.js 22 Lambda. An opaque Secure, HttpOnly,
SameSite session cookie selects one DynamoDB item. Conditional writes protect
concurrent requests. The function role has read and conditional-write access
to the demo table. DynamoDB TTL schedules inactive records for deletion after
one day. The payment receiver and store databases use separate infrastructure.

## Deployment

From a clean checkout, create a build directory outside the source tree. Copy
`infrastructure/public-demo.yaml` there as `template.yaml`. Under its
`package/` directory copy `server.js`, `config.js`, the npm manifest and
lockfile, `lib/`, `routes/`, `public/`, `fixtures/`, and
`scripts/public-demo.js` with its directory preserved. Run
`npm ci --omit=dev` inside the package. Use a private deployment bucket in
the same region and run these commands from the build directory.

```sh
aws cloudformation package --region ap-south-1 --template-file template.yaml --s3-bucket "$DEPLOY_BUCKET" --output-template-file packaged.yaml
aws cloudformation deploy --region ap-south-1 --template-file packaged.yaml --stack-name khatastock-public-demo --capabilities CAPABILITY_IAM --parameter-overrides RestartGeneration=2
```

Increment the restart generation to recycle the function environment while
preserving the API and session table. Stack outputs give the URL and function
name. Run `node scripts/verify-public-demo.cjs` against the published demo.
An optional new filename saves the request timings.

## Release evidence

On 22 December 2026 the register served the full reference workflow before
and after a Lambda deployment restart at the same HTTPS URL. Each run used
a new cookie for the last-unit sale, dispatch, partial settlement, invoice
reprint and cancellation. A second cookie saw the fixture's one sellable
unit, zero Khata balance and no order 1001 while the original session
retained the cancelled order. The measured workload comprised 21 workflow
requests and 40 concurrent reads per run. The two expected conflicts tested
repeat dispatch and overselling. See the [staging monitoring report](results/staging-monitoring.md)
and the [deployment and backup rehearsal](roadmap.md).

| Run (UTC) | Requests | Client p50 | Client p95 | Unexpected errors |
| --- | ---: | ---: | ---: | ---: |
| Before restart, 07:26:22 | 61 | 119 ms | 788 ms | 0 |
| After restart, 07:27:22 | 61 | 120 ms | 405 ms | 0 |
