[CmdletBinding()]
param(
	[string]$ProxmoxHost = '',
	[int]$CtId = 0,
	[int]$Port = 0,
	[switch]$SkipChecks,
	[switch]$ApplyInfra
)

$ErrorActionPreference = 'Stop'

function Invoke-Step {
	param(
		[string]$Label,
		[scriptblock]$Action
	)
	Write-Host "`n==> $Label" -ForegroundColor Cyan
	# Reset before invoking so pure PowerShell scriptblocks do not inherit a
	# previous native exit code (or $null) and fail falsely.
	$global:LASTEXITCODE = 0
	$stepSucceeded = $true
	& $Action
	if (-not $?) { $stepSucceeded = $false }
	$exitCode = $global:LASTEXITCODE
	if (-not $stepSucceeded -or ($null -ne $exitCode -and $exitCode -ne 0)) {
		throw "Step failed (exit code ${exitCode}): $Label"
	}
}

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Push-Location $RepoRoot

try {
	# Load optional gitignored .deploy.local.json for local Proxmox target defaults
	$localCfgPath = Join-Path $RepoRoot '.deploy.local.json'
	$localCfg = $null
	if (Test-Path $localCfgPath) {
		$localCfg = Get-Content -Path $localCfgPath -Raw | ConvertFrom-Json
	}

	if (-not $ProxmoxHost) {
		if ($env:PROXMOX_HOST) { $ProxmoxHost = $env:PROXMOX_HOST }
		elseif ($localCfg -and $localCfg.proxmoxHost) { $ProxmoxHost = [string]$localCfg.proxmoxHost }
	}
	if ($CtId -le 0) {
		if ($env:PROXMOX_CT_ID) { $CtId = [int]$env:PROXMOX_CT_ID }
		elseif ($localCfg -and $localCfg.ctId) { $CtId = [int]$localCfg.ctId }
		else { $CtId = 132 }
	}
	if ($Port -le 0) {
		if ($env:WIKI_PORT) { $Port = [int]$env:WIKI_PORT }
		elseif ($localCfg -and $localCfg.port) { $Port = [int]$localCfg.port }
		else { $Port = 3000 }
	}

	if (-not $ProxmoxHost) {
		throw 'Missing Proxmox host. Pass -ProxmoxHost root@<ip>, set $env:PROXMOX_HOST, or create a gitignored .deploy.local.json.'
	}

	if (-not $SkipChecks) {
		Invoke-Step 'CI Gate: pnpm test' { pnpm test }
		Invoke-Step 'CI Gate: pnpm check' { pnpm check }
	} else {
		Write-Host "`n==> Skipping local CI checks (-SkipChecks)" -ForegroundColor Yellow
	}

	Invoke-Step 'Validate PostgreSQL + pgvector and host bootstrap scripts' {
		$pgScript = Join-Path $RepoRoot 'scripts\provision-postgres.sh'
		$hostScript = Join-Path $RepoRoot 'scripts\provision-app-host.sh'
		$installScript = Join-Path $RepoRoot 'scripts\remote-install.sh'
		if (-not (Test-Path $pgScript)) { throw "Missing PostgreSQL provisioning script: $pgScript" }
		if (-not (Test-Path $hostScript)) { throw "Missing host bootstrap script: $hostScript" }
		if (-not (Test-Path $installScript)) { throw "Missing remote install script: $installScript" }
		Write-Host '  scripts/provision-postgres.sh, provision-app-host.sh, and remote-install.sh present'
	}

	if ($ApplyInfra) {
		if (-not (Get-Command terraform -ErrorAction SilentlyContinue)) {
			throw 'Terraform CLI not found. Install it with: winget install Hashicorp.Terraform'
		}
		Invoke-Step 'Infrastructure: terraform apply' {
			terraform -chdir=infra/terraform apply -auto-approve
		}
	}

	Invoke-Step 'Build production bundle locally (fast cross-platform JS)' {
		pnpm build
	}

	$TarPath = Join-Path $env:TEMP ("wiki-kb-deploy-" + [guid]::NewGuid().ToString('N') + ".tar.gz")

	try {
		Invoke-Step 'Package built release artifact (build/, scripts/, package.json, pnpm-lock.yaml)' {
			tar.exe -czf $TarPath -C $RepoRoot build scripts package.json pnpm-lock.yaml
		}

		Invoke-Step "Upload artifact to $ProxmoxHost" {
			scp -o BatchMode=yes $TarPath "${ProxmoxHost}:/tmp/wiki-kb-deploy.tar.gz"
		}
	} finally {
		if (Test-Path $TarPath) {
			Remove-Item -Force $TarPath
		}
	}

	Write-Host "`n==> Stage release, provision PostgreSQL + pgvector, swap with rollback, restart wiki-kb in CT $CtId" -ForegroundColor Cyan
	# remote-install.sh runs the root-owned copy of provision-postgres.sh, keeps app scripts root-owned,
	# writes safe /etc/wiki-kb/env values, and rolls back build/scripts on failed local health checks.
	$remoteCmd = "pct push $CtId /tmp/wiki-kb-deploy.tar.gz /tmp/wiki-kb-deploy.tar.gz && rm -f /tmp/wiki-kb-deploy.tar.gz && pct exec $CtId -- bash -c 'rm -rf /opt/wiki-kb-staging && mkdir -p /opt/wiki-kb-staging && tar -xzf /tmp/wiki-kb-deploy.tar.gz -C /opt/wiki-kb-staging && rm -f /tmp/wiki-kb-deploy.tar.gz && chown -R root:root /opt/wiki-kb-staging && chmod -R go-w /opt/wiki-kb-staging && sed -i s/\x0d$// /opt/wiki-kb-staging/scripts/remote-install.sh && WIKI_PORT=$Port bash /opt/wiki-kb-staging/scripts/remote-install.sh'"
	$remoteOutput = ssh -o BatchMode=yes $ProxmoxHost $remoteCmd
	$remoteExit = $LASTEXITCODE
	$remoteOutput | ForEach-Object { Write-Host $_ }
	if ($remoteExit -ne 0) {
		throw "Remote atomic deploy failed with exit code $remoteExit"
	}

	Write-Host "`n==> Verify PostgreSQL service in CT $CtId" -ForegroundColor Cyan
	$pgStatus = ssh -o BatchMode=yes $ProxmoxHost "pct exec $CtId -- systemctl is-active postgresql"
	if ($LASTEXITCODE -ne 0 -or (($pgStatus -join '').Trim() -ne 'active')) {
		throw 'PostgreSQL service is not active in the target container'
	}
	Write-Host '  PostgreSQL service: active'

	$ctIpLine = $remoteOutput | Where-Object { $_ -match '^DEPLOY_CT_IP=' } | Select-Object -Last 1
	$ctIp = if ($ctIpLine) { ($ctIpLine -split '=', 2)[1].Trim() } else { '' }

	if (-not $ctIp) {
		throw 'Unable to determine container IPv4 address after deploy'
	}

	$baseUrl = "http://${ctIp}:${Port}"
	Write-Host "`n==> Health check $baseUrl" -ForegroundColor Cyan

	$rootCode = curl.exe -sS -o NUL -w '%{http_code}' "$baseUrl/"
	$authCode = curl.exe -sS -o NUL -w '%{http_code}' "$baseUrl/_auth?mode=signup"
	$mcpCode = curl.exe -sS -o NUL -w '%{http_code}' "$baseUrl/_mcp"

	Write-Host "  GET /                  -> HTTP $rootCode"
	Write-Host "  GET /_auth?mode=signup -> HTTP $authCode"
	Write-Host "  GET /_mcp              -> HTTP $mcpCode"

	if (($rootCode -notin @('200', '303')) -or ($authCode -ne '200') -or ($mcpCode -ne '401')) {
		throw "Health check failed (root=$rootCode, auth=$authCode, mcp=$mcpCode)"
	}

	Write-Host "`nRolling deploy succeeded!" -ForegroundColor Green
	Write-Host "  Web URL:      $baseUrl"
	Write-Host "  MCP Endpoint: $baseUrl/_mcp"
	Write-Host '  Note: service restart causes a brief interruption; remote-install rolls back on failed health checks.'
} finally {
	Pop-Location
}
