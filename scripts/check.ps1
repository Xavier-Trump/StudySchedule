[CmdletBinding()]
param(
    [switch]$WithExport
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
Push-Location -LiteralPath $repoRoot

try {
    function Invoke-CheckedStep {
        param(
            [Parameter(Mandatory)]
            [string]$Name,

            [Parameter(Mandatory)]
            [scriptblock]$Action
        )

        Write-Host ''
        Write-Host "==> $Name" -ForegroundColor Cyan
        & $Action
        if ($LASTEXITCODE -ne 0) {
            throw "$Name failed with exit code $LASTEXITCODE."
        }
        Write-Host "PASS: $Name" -ForegroundColor Green
    }

    Invoke-CheckedStep -Name 'App TypeScript typecheck' -Action {
        npm --prefix app run typecheck
    }
    Invoke-CheckedStep -Name 'Backend tests' -Action {
        npm --prefix backend test
    }
    Invoke-CheckedStep -Name 'Planner core tests' -Action {
        npm --prefix planner-core test
    }
    Invoke-CheckedStep -Name 'Reference planner tests' -Action {
        npm --prefix planner test
    }

    if ($WithExport) {
        Invoke-CheckedStep -Name 'Expo Android export' -Action {
            Push-Location -LiteralPath 'app'
            try {
                npx expo export --platform android --output-dir ../.verify-check-export
            }
            finally {
                Pop-Location
            }
        }
    }

    Write-Host ''
    Write-Host 'All requested checks passed.' -ForegroundColor Green
}
catch {
    Write-Host ''
    Write-Host "CHECK FAILED: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}
finally {
    Pop-Location
}
