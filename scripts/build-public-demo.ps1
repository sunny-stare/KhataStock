param(
  [Parameter(Mandatory)][string]$OutputDirectory,
  [string]$Revision = 'HEAD',
  [string]$NpmCache
)

$ErrorActionPreference = 'Stop'
$revisionSha = git rev-parse --verify "$Revision^{commit}"
if ($LASTEXITCODE -ne 0) { throw "Could not resolve $Revision." }
if (Test-Path -LiteralPath $OutputDirectory) { throw 'Choose a new demo build directory.' }
$root = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$packageDirectory = (New-Item -ItemType Directory -Path (Join-Path $root 'package')).FullName
$archive = Join-Path $root 'source.tar'

git archive --format=tar "--output=$archive" $revisionSha -- server.js config.js package.json package-lock.json lib routes public fixtures scripts/public-demo.js infrastructure/public-demo.yaml
if ($LASTEXITCODE -ne 0) { throw 'Could not archive the demo revision.' }
tar -xf $archive -C $packageDirectory
if ($LASTEXITCODE -ne 0) { throw 'Could not extract the demo revision.' }
Move-Item -LiteralPath (Join-Path $packageDirectory 'infrastructure/public-demo.yaml') -Destination (Join-Path $root 'template.yaml')
Remove-Item -LiteralPath (Join-Path $packageDirectory 'infrastructure')

$installArguments = @('ci', '--omit=dev', '--no-audit', '--no-fund')
if ($NpmCache) { $installArguments += @('--offline', '--cache', $NpmCache) }
Push-Location $packageDirectory
try {
  npm @installArguments
  if ($LASTEXITCODE -ne 0) { throw 'Locked demo install failed.' }
} finally {
  Pop-Location
}
$version = (Get-Content -LiteralPath (Join-Path $packageDirectory 'package.json') -Raw | ConvertFrom-Json).version
@{ version = $version; revision = $revisionSha } | ConvertTo-Json |
  Set-Content -LiteralPath (Join-Path $root 'build.json') -Encoding utf8
$revisionSha
