param(
  [Parameter(Mandatory)][string]$OutputDirectory,
  [string]$PreviousRevision = 'v0.8.0',
  [string]$NpmCache
)

$ErrorActionPreference = 'Stop'
if (Test-Path -LiteralPath $OutputDirectory) {
  throw 'Choose a new rollback build directory.'
}
$outputPath = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$appFiles = @('server.js', 'config.js', 'package.json', 'package-lock.json',
  'lib', 'routes', 'public', 'fixtures', 'scripts/public-demo.js')

function Build-Artifact([string]$Name, [string]$Ref, [bool]$Healthy) {
  $revision = git rev-parse --verify "$Ref^{commit}"
  if ($LASTEXITCODE -ne 0) { throw "Could not resolve $Ref." }
  $packagePath = (New-Item -ItemType Directory -Path (Join-Path $outputPath $Name)).FullName
  $archive = Join-Path $outputPath "$Name-source.tar"
  git archive --format=tar "--output=$archive" $revision -- @appFiles
  if ($LASTEXITCODE -ne 0) { throw "Could not archive $Ref." }
  tar -xf $archive -C $packagePath
  if ($LASTEXITCODE -ne 0) { throw "Could not extract $Ref." }

  Push-Location $packagePath
  try {
    $installArguments = @('ci', '--omit=dev', '--no-audit')
    if ($NpmCache) { $installArguments += @('--offline', '--cache', $NpmCache) }
    npm @installArguments
    if ($LASTEXITCODE -ne 0) { throw "Locked install failed for $Ref." }
    @{
      revision = $revision
      healthy = $Healthy
    } | ConvertTo-Json -Compress | Set-Content -LiteralPath 'rollback-build.json' -Encoding utf8
    @'
const build = require('./rollback-build.json');
const demo = require('./scripts/public-demo');
exports.handler = async event => {
  const headers = { 'x-khatastock-revision': build.revision };
  if (event.rawPath === '/healthz') {
    return { statusCode: build.healthy ? 200 : 503, headers,
      body: JSON.stringify({ status: build.healthy ? 'ok' : 'unavailable', revision: build.revision }) };
  }
  const response = await demo.handler(event);
  return { ...response, headers: { ...response.headers, ...headers } };
};
'@ | Set-Content -LiteralPath 'rollback-entry.js' -Encoding utf8
    $zip = Join-Path $outputPath "$Name.zip"
    tar -a -cf $zip .
    if ($LASTEXITCODE -ne 0) { throw "Could not package $Ref." }
  } finally {
    Pop-Location
  }
}

Build-Artifact 'previous' $PreviousRevision $true
Build-Artifact 'candidate' 'HEAD' $false
