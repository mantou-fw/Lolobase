param(
	[string]$Platform = "windows/amd64",
	[switch]$Installer,
	[switch]$SkipWebBuild,
	[switch]$DebugBuild
)

$ErrorActionPreference = "Stop"
$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
$DesktopDir = Join-Path $RepoRoot "desktop"

if (-not (Get-Command go -ErrorAction SilentlyContinue)) {
	$defaultGoBin = "C:\Program Files\Go\bin"
	if (Test-Path (Join-Path $defaultGoBin "go.exe")) {
		$env:PATH = "$defaultGoBin;$env:PATH"
	} else {
		throw "Go toolchain not found. Install Go 1.24+ (e.g. winget install GoLang.Go) and retry."
	}
}

Push-Location $RepoRoot
try {
	if (-not $SkipWebBuild) {
		Write-Host "==> Building SvelteKit production server (pnpm build)" -ForegroundColor Cyan
		pnpm build
		if ($LASTEXITCODE -ne 0) { throw "pnpm build failed" }
	}

	Push-Location $DesktopDir
	try {
		Write-Host "==> Running Go unit tests (go test ./...)" -ForegroundColor Cyan
		go test ./...
		if ($LASTEXITCODE -ne 0) { throw "go test failed" }

		$mygoArgs = @(
			"run", "github.com/egoist/mygo/cmd/mygo@v0.11.1",
			"build",
			"-platform", $Platform
		)
		if (-not $Installer) {
			$mygoArgs += "-skip-installer"
		}
		if ($DebugBuild) {
			$mygoArgs += "-debug"
		}

		Write-Host "==> Packaging MyGo Desktop App ($Platform)" -ForegroundColor Cyan
		& go @mygoArgs
		if ($LASTEXITCODE -ne 0) { throw "mygo build failed" }

		Write-Host ""
		Write-Host "MyGo Desktop build succeeded! Output files in desktop/dist/:" -ForegroundColor Green
		Get-ChildItem -Path (Join-Path $DesktopDir "dist") -Recurse -File | ForEach-Object {
			$sizeMb = [Math]::Round($_.Length / 1MB, 2)
			Write-Host ("  - {0} ({1} MB)" -f $_.FullName.Replace("$RepoRoot\", ""), $sizeMb)
		}
	} finally {
		Pop-Location
	}
} finally {
	Pop-Location
}
