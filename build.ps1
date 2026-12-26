#Requires -Version 7.0
[CmdletBinding()]
param([switch]$Test, [switch]$SkipInstall)
$ErrorActionPreference = 'Stop'

function Invoke-InspectorBuildStep {
    param([string]$Tool, [string[]]$Arguments)
    & $Tool @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Tool $Arguments failed ($LASTEXITCODE)" }
}

Push-Location $PSScriptRoot
$oldPath = $env:Path
$oldCargo = $env:CARGO_HOME
$oldRustup = $env:RUSTUP_HOME
$oldLib = $env:LIBRARY_PATH
$oldTarget = $env:CARGO_TARGET_DIR
try {
    # Optional workspace-only rustup, otherwise use the normal system install.
    $portable = Join-Path $PSScriptRoot '.dev-rust'
    if (!(Get-Command cargo -ErrorAction SilentlyContinue) -and (Test-Path "$portable/cargo/bin/cargo.exe")) {
        $env:CARGO_HOME = Join-Path $portable 'cargo'
        $env:RUSTUP_HOME = Join-Path $portable 'rustup'
        $env:Path = "$portable/cargo/bin;$env:Path"
    }
    $env:CARGO_TARGET_DIR = Join-Path $PSScriptRoot 'target'
    $gnu = (rustc -vV) -match 'host: x86_64-pc-windows-gnu'
    if ($gnu) { $env:LIBRARY_PATH = "$(rustc --print target-libdir)\self-contained" }
    if (!$SkipInstall) {
        Invoke-InspectorBuildStep npm.cmd @('ci','--legacy-peer-deps','--no-fund','--no-audit')
    }
    Invoke-InspectorBuildStep npm.cmd @('run','build')
    Invoke-InspectorBuildStep cargo @('build','--locked','--release')
    if ($gnu) {
        $loader = Get-ChildItem 'target/release/build/webview2-com-sys/*/out/x64/WebView2Loader.dll' |
            Sort-Object LastWriteTime -Descending | Select-Object -First 1
        if (!$loader) { throw 'Missing x64 WebView2Loader.dll' }
        Copy-Item -LiteralPath $loader.FullName -Destination 'target/release/' -Force
    }
    if ($Test) {
        Invoke-InspectorBuildStep cargo @('test','--release','--locked')
        Invoke-InspectorBuildStep npm.cmd @('test')
        Invoke-InspectorBuildStep npm.cmd @('run','e2e')
    }
    $out = Join-Path $PSScriptRoot 'dist/Inspector'
    New-Item -ItemType Directory -Path $out -Force | Out-Null
    if ($gnu) {
        $dll = Join-Path $out 'WebView2Loader.dll'
        if (!(Test-Path -LiteralPath $dll) -or (Get-FileHash -LiteralPath $dll).Hash -ne (Get-FileHash -LiteralPath 'target/release/WebView2Loader.dll').Hash) {
            Copy-Item -LiteralPath 'target/release/WebView2Loader.dll' -Destination $out -Force
        }
    }
    # An older inspector may still contain unsaved work. Leave its window open.
    $exe = Join-Path $out 'dz-inspector.exe'
    $running = Get-Process -Name dz-inspector -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe }
    if ($running -and (Test-Path -LiteralPath $exe)) {
        $previous = Join-Path $env:CARGO_TARGET_DIR ('previous-' + [guid]::NewGuid().ToString('N') + '.exe.bak')
        Move-Item -LiteralPath $exe -Destination $previous
    }
    try {
        Copy-Item -LiteralPath 'target/release/dz-inspector.exe' -Destination $out -Force
    } catch {
        if ($previous -and !(Test-Path -LiteralPath $exe)) { Move-Item -LiteralPath $previous -Destination $exe }
        throw
    }
    Copy-Item -LiteralPath 'dist/app.js.LEGAL.txt','README.md' -Destination $out -Force
    Write-Output "Ready: $out\dz-inspector.exe"
} finally {
    $env:Path = $oldPath
    $env:CARGO_HOME = $oldCargo
    $env:RUSTUP_HOME = $oldRustup
    $env:LIBRARY_PATH = $oldLib
    $env:CARGO_TARGET_DIR = $oldTarget
    Pop-Location
}
