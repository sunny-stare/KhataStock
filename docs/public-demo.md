# Always-on synthetic register

Open the [v1.0 showcase](https://k4v4es2ib2.execute-api.ap-south-1.amazonaws.com/).
The header shows the deployed build version, and `/healthz` reports its
Git revision.
The [v0.6 public register](https://f21eg6js3g.execute-api.ap-south-1.amazonaws.com/)
is available for the historical walkthrough.
Each new cookie session starts with the synthetic fixture. A private browser
window lets you try the sale again. Use fictional entries in this public demo.

The Mumbai HTTP API invokes a Node.js 22 Lambda. An opaque Secure, HttpOnly,
SameSite session cookie selects one DynamoDB item. Conditional writes protect
concurrent requests. The function role has read and conditional-write access
to the demo table. DynamoDB TTL schedules inactive records for deletion after
one day. The payment receiver and store databases use separate infrastructure.

## Build and verify a separate preview

Build from a committed revision using Node 22.14.0 and npm 10.9.2.
The build script archives the register source and synthetic fixtures,
installs the locked runtime packages, and writes the version and full
revision to `build.json`. Choose a private packaging bucket in Mumbai.
Use `khatastock-v1-preview` as the preview stack name so the existing
demo and the payment staging resources stay separate.

```powershell
./scripts/build-public-demo.ps1 -OutputDirectory 'node_modules/.demo-build' -Revision HEAD
$demoBuild = Get-Content node_modules/.demo-build/build.json -Raw | ConvertFrom-Json
aws cloudformation package --region ap-south-1 --template-file node_modules/.demo-build/template.yaml --s3-bucket "$env:KHATASTOCK_DEMO_DEPLOY_BUCKET" --s3-prefix khatastock-v1-preview --output-template-file node_modules/.demo-build/packaged.yaml
aws cloudformation deploy --region ap-south-1 --template-file node_modules/.demo-build/packaged.yaml --stack-name khatastock-v1-preview --capabilities CAPABILITY_IAM --parameter-overrides "BuildRevision=$($demoBuild.revision)" RestartGeneration=1
$demoOrigin = aws cloudformation describe-stacks --region ap-south-1 --stack-name khatastock-v1-preview --query "Stacks[0].Outputs[?OutputKey=='URL'].OutputValue | [0]" --output text
node scripts/verify-public-demo.cjs --origin $demoOrigin --version $demoBuild.version --revision $demoBuild.revision demo-result.json
```

The verifier checks the visible badge, build headers, database health,
export denial, checkout and payment replay, invoice reprint and isolation
between two cookie sessions. It writes sanitized timings to a new filename.
Increment `RestartGeneration` and verify the same build again to rehearse
a Lambda restart. The session table and API URL persist across the update.
The stack exposes the server-error alarm and retains register logs for
seven days.

## Preview evidence

The [v1 preview report](results/v1-preview/README.md) records the deployed
revision, browser walkthrough, session-isolation checks, controlled
readiness failure, restart and CloudWatch alarm transitions.

## v0.6 release evidence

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
