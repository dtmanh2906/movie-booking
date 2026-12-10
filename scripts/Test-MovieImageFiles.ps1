param(
    [switch]$CheckHttp,
    [string]$FrontendOrigin = 'http://localhost:3000'
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$sqlPath = Join-Path $PSScriptRoot 'fix-local-movie-image-urls.sql'
$publicRoot = Join-Path $repoRoot 'frontend/public'
$sql = Get-Content -LiteralPath $sqlPath -Raw -Encoding UTF8
$pathMatches = [regex]::Matches($sql, "\(N'(?<Path>/(?:posters|banners)/[A-Za-z0-9_.-]+\.svg)'\)")
$paths = @($pathMatches | ForEach-Object { $_.Groups['Path'].Value } | Sort-Object -Unique)
if ($paths.Count -eq 0) { throw 'SQL manifest contains no image paths.' }

# Preflight 18 file ảnh trong SQL manifest (13 poster /posters/ và 5 banner /banners/).
# Chỉ đọc file và tùy chọn HEAD ảnh tĩnh; không kết nối hay cập nhật database.
$results = foreach ($path in $paths) {
    $exists = Test-Path -LiteralPath (Join-Path $publicRoot $path.TrimStart('/')) -PathType Leaf
    $httpStatus = $null
    $contentType = $null
    if ($exists -and $CheckHttp) {
        try {
            $response = Invoke-WebRequest -UseBasicParsing -Method Head -Uri ($FrontendOrigin.TrimEnd('/') + $path) -TimeoutSec 10
            $httpStatus = [int]$response.StatusCode
            $contentType = [string]$response.Headers['Content-Type']
        } catch {
            $httpStatus = 'FAILED'
        }
    }
    [pscustomobject]@{
        Path = $path
        FileExists = $exists
        HttpStatus = $httpStatus
        ContentType = $contentType
    }
}
$results | Format-Table -AutoSize
$failures = @($results | Where-Object {
    -not $_.FileExists -or ($CheckHttp -and
        ($_.HttpStatus -ne 200 -or $_.ContentType -notlike 'image/svg+xml*'))
})
if ($failures.Count -gt 0) { throw 'Image preflight failed; do not apply the SQL repair.' }
Write-Output ('Image preflight PASS: ' + $paths.Count + ' files; no SQL executed.')
