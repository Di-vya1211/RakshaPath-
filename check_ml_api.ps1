$ErrorActionPreference = 'Stop'
$root = 'http://127.0.0.1:8014/api/ml'
Invoke-RestMethod -Uri "$root/health" -TimeoutSec 30
foreach ($item in @('rainfall','weather','terrain','mountain','coastal')) {
    $body = '{"lat":27.1767,"lon":78.0081}'
    if ($item -eq 'mountain') { $body = '{"lat":32.2396,"lon":77.1887}' }
    if ($item -eq 'coastal') { $body = '{"lat":19.076,"lon":72.8777}' }
    Write-Output $item
    try {
        Invoke-RestMethod -Uri "$root/$item" -Method Post -ContentType 'application/json' -Body $body -TimeoutSec 50 | ConvertTo-Json -Depth 6
    } catch { Write-Warning $_.Exception.Message }
}
