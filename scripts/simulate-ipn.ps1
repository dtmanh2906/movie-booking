
param(
    [Parameter(Mandatory = $true)]
    [string]$TxnRef,

    [Parameter(Mandatory = $true)]
    [long]$AmountVnd,

    [ValidatePattern('^\d{2}$')]
    [string]$Code = "00",

    [switch]$InvalidSignature,

    [string]$BaseUrl = "http://localhost:5076"
)

$ErrorActionPreference = "Stop"
$base = $BaseUrl.TrimEnd('/')

if ($AmountVnd -le 0 -or $AmountVnd -gt 9999999999) {
    throw "So tien khong hop le."
}

# Lay cau hinh VNPay tu phien PowerShell
$secret = $env:VNPAY_HASH_SECRET
$tmn = $env:VNPAY_TMN_CODE

if ([string]::IsNullOrWhiteSpace($tmn)) {
    $tmn = Read-Host "Nhap VNPay TmnCode"
}

if ([string]::IsNullOrWhiteSpace($secret)) {
    $secure = Read-Host "Nhap VNPay HashSecret" -AsSecureString
    $credential = New-Object System.Management.Automation.PSCredential("VNPay", $secure)
    $secret = $credential.GetNetworkCredential().Password
}

# Tao tham so callback
$p = @{
    vnp_Amount            = ($AmountVnd * 100).ToString(
        [System.Globalization.CultureInfo]::InvariantCulture)
    vnp_BankCode          = "NCB"
    vnp_OrderInfo         = "Thanh toan don hang test"
    vnp_PayDate           = [DateTimeOffset]::UtcNow.ToOffset(
        [TimeSpan]::FromHours(7)).ToString("yyyyMMddHHmmss")
    vnp_ResponseCode      = $Code
    vnp_TmnCode           = $tmn
    vnp_TransactionNo     = "14000001"
    vnp_TransactionStatus = $Code
    vnp_TxnRef            = $TxnRef
}

# Sap xep tham so theo Ordinal, giong VNPay Gateway
[string[]]$keys = @($p.Keys)
[Array]::Sort($keys, [StringComparer]::Ordinal)

$query = ($keys | ForEach-Object {
        "$_=$([System.Net.WebUtility]::UrlEncode([string]$p[$_]))"
    }) -join "&"

# Tao chu ky HMAC-SHA512
$hmac = New-Object System.Security.Cryptography.HMACSHA512

try {
    $hmac.Key = [Text.Encoding]::UTF8.GetBytes($secret)

    $bytes = $hmac.ComputeHash(
        [Text.Encoding]::UTF8.GetBytes($query)
    )

    $hash = ([BitConverter]::ToString($bytes) -replace "-", "").ToLowerInvariant()

    # Ho tro test chu ky sai
    if ($InvalidSignature) {
        $first = if ($hash[0] -eq '0') { '1' } else { '0' }
        $hash = $first + $hash.Substring(1)
    }

    $url = "$base/api/payments/vnpay-ipn?$query&vnp_SecureHash=$hash"

    Write-Host "Sending simulated IPN..." -ForegroundColor Cyan
    Write-Host "TxnRef: $TxnRef"
    Write-Host "Amount: $AmountVnd VND"
    Write-Host "ResponseCode: $Code"

    $result = Invoke-RestMethod -Uri $url -Method Get
    $result | ConvertTo-Json
}
finally {
    $hmac.Dispose()

    Remove-Variable secret, secure, credential, hash, url, bytes `
        -ErrorAction SilentlyContinue
}
