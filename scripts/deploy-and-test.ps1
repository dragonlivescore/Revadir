<#
.SYNOPSIS
  Script triển khai, kiểm thử tải (Bước D) & chốt chuyển đổi PocketBase (Bước E)
  cho hệ thống Dragon Golf Links Live Score (PocketBase VPS Chính <-> Firebase RTDB Dự Phòng).

.EXAMPLE
  # Chạy menu tương tác
  .\scripts\deploy-and-test.ps1

  # 1. Kiểm tra sức khỏe VPS, Cloudflare Edge Cache & RTDB dự phòng
  .\scripts\deploy-and-test.ps1 -Mode preflight -Slug giai-test

  # 2. Bước D.1: Test nhanh 2 phút chỉ khán giả (300 VU qua Edge Cache)
  .\scripts\deploy-and-test.ps1 -Mode load-spectators -Slug giai-test

  # 3. Bước D.2: Test full 15 phút (300 khán giả + 40 Caddie ghi điểm)
  .\scripts\deploy-and-test.ps1 -Mode load-full -Slug giai-test -CaddiePins "FL01:fl_01:p1,FL02:fl_02:p2"

  # 4. Kiểm tra đồng bộ dự phòng ấm PocketBase -> RTDB
  .\scripts\deploy-and-test.ps1 -Mode verify-mirror -Slug giai-test

  # 5. Đẩy pb_hooks & pb_migrations mới lên VPS và restart PocketBase
  .\scripts\deploy-and-test.ps1 -Mode upload-vps

  # 6. Bước E: Chạy unit test + build dist/ (defaultEngine = pocketbase)
  .\scripts\deploy-and-test.ps1 -Mode build-deploy

  # 7. Ứng cứu nhanh: Đổi defaultEngine về rtdb và build lại dist/
  .\scripts\deploy-and-test.ps1 -Mode rollback-rtdb
#>

[CmdletBinding()]
param(
  [ValidateSet("menu", "preflight", "load-spectators", "load-full", "verify-mirror", "upload-vps", "build-deploy", "rollback-rtdb")]
  [string]$Mode = "menu",

  [string]$Slug = "giai-test",
  [string]$SiteUrl = "https://dragonlivescore.pages.dev",
  [string]$PbUrl = "https://api.dragonlivescore.com",
  [string]$RtdbUrl = "https://dragon-livescore-default-rtdb.asia-southeast1.firebasedatabase.app",
  [string]$RtdbPath = "dragon_livescore_tournament",
  [string]$VpsHost = "root@161.248.147.4",
  [string]$CaddiePins = "",
  [int]$Spectators = 300,
  [int]$Caddies = 40,
  [string]$Duration = "",
  [switch]$Force,
  [switch]$RestorePocketBase
)

$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$K6Script = Join-Path $RepoRoot "pocketbase\scripts\k6-load-test.js"
$FirebaseConfigPath = Join-Path $RepoRoot "public\firebase-config.js"
$LogsDir = Join-Path $RepoRoot "logs"

function Write-Header([string]$Title) {
  Write-Host ""
  Write-Host "======================================================================" -ForegroundColor Cyan
  Write-Host "  $Title" -ForegroundColor Cyan
  Write-Host "======================================================================" -ForegroundColor Cyan
}

function Write-Ok([string]$Msg)   { Write-Host "  [OK]   $Msg" -ForegroundColor Green }
function Write-Warn([string]$Msg) { Write-Host "  [WARN] $Msg" -ForegroundColor Yellow }
function Write-Err([string]$Msg)  { Write-Host "  [ERR]  $Msg" -ForegroundColor Red }
function Write-Info([string]$Msg) { Write-Host "  [INFO] $Msg" -ForegroundColor Gray }

function Resolve-NodeExe {
  $bundled = Get-ChildItem -Path $RepoRoot -Directory -Filter "node-v*" -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($bundled) {
    $exe = Join-Path $bundled.FullName "node.exe"
    if (Test-Path $exe) { return $exe }
  }
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  return $null
}

function Resolve-K6Exe {
  $cmd = Get-Command k6 -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $commonPaths = @(
    "$env:ProgramFiles\k6\k6.exe",
    "$env:LOCALAPPDATA\Microsoft\WinGet\Links\k6.exe"
  )
  foreach ($p in $commonPaths) {
    if (Test-Path $p) { return $p }
  }
  return $null
}

function Ensure-K6Installed {
  $k6 = Resolve-K6Exe
  if ($k6) { return $k6 }
  Write-Warn "Chưa tìm thấy công cụ k6 trên máy này."
  $ans = Read-Host "  Bạn có muốn cài đặt k6 tự động qua winget ngay không? (y/N)"
  if ($ans -match "^[yY]") {
    Write-Info "Đang chạy: winget install k6 --source winget"
    & winget install k6 --source winget
    $k6 = Resolve-K6Exe
    if ($k6) {
      Write-Ok "Đã cài k6 thành công: $k6"
      return $k6
    }
    Write-Warn "Đã cài xong nhưng PATH chưa cập nhật. Hãy mở lại cửa sổ PowerShell mới và chạy lại!"
  } else {
    Write-Info "Cài thủ công bằng lệnh: winget install k6 --source winget"
  }
  return $null
}

function Invoke-HttpJson([string]$Url, [string]$Method = "GET", [hashtable]$Headers = @{}, [string]$Body = "", [int]$TimeoutSec = 10) {
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  try {
    $params = @{
      Uri             = $Url
      Method          = $Method
      TimeoutSec      = $TimeoutSec
      UseBasicParsing = $true
      Headers         = $Headers
    }
    if ($Body) {
      $params["Body"] = $Body
      $params["ContentType"] = "application/json; charset=utf-8"
    }
    $resp = Invoke-WebRequest @params
    $sw.Stop()
    $parsed = $null
    try { $parsed = $resp.Content | ConvertFrom-Json } catch {}
    return @{
      ok         = $true
      status     = [int]$resp.StatusCode
      elapsedMs  = [int]$sw.ElapsedMilliseconds
      headers    = $resp.Headers
      json       = $parsed
      raw        = $resp.Content
      error      = ""
    }
  } catch {
    $sw.Stop()
    $statusCode = 0
    $errBody = ""
    if ($_.Exception.Response) {
      try { $statusCode = [int]$_.Exception.Response.StatusCode } catch {}
      try {
        $reader = New-Object System.IO.StreamReader($_.Exception.Response.GetResponseStream())
        $errBody = $reader.ReadToEnd()
      } catch {}
    }
    return @{
      ok         = $false
      status     = $statusCode
      elapsedMs  = [int]$sw.ElapsedMilliseconds
      headers    = @{}
      json       = $null
      raw        = $errBody
      error      = $_.Exception.Message
    }
  }
}

function Count-TournamentEntries($Payload) {
  if ($null -eq $Payload) { return @{ flights = 0; matches = 0; scored = 0; updatedAt = 0; name = "" } }
  $flightsCount = 0
  $matchesCount = 0
  $scored = 0

  if ($Payload.flights) {
    $flList = @()
    if ($Payload.flights -is [System.Array]) {
      $flList = $Payload.flights
    } else {
      $flList = $Payload.flights.PSObject.Properties | ForEach-Object { $_.Value }
    }
    $flightsCount = @($flList).Count
    foreach ($fl in $flList) {
      if ($fl -and $fl.scores) {
        foreach ($pProp in $fl.scores.PSObject.Properties) {
          $pScores = $pProp.Value
          if ($pScores) {
            $scored += @($pScores.PSObject.Properties).Count
          }
        }
      }
    }
  }

  if ($Payload.matches) {
    $mList = @()
    if ($Payload.matches -is [System.Array]) {
      $mList = $Payload.matches
    } else {
      $mList = $Payload.matches.PSObject.Properties | ForEach-Object { $_.Value }
    }
    $matchesCount = @($mList).Count
    foreach ($m in $mList) {
      if ($m -and $m.holes) {
        $scored += @($m.holes.PSObject.Properties).Count
      }
    }
  }

  $name = ""
  if ($Payload.settings -and $Payload.settings.name) { $name = [string]$Payload.settings.name }
  $upd = 0
  if ($Payload.updatedAt) { $upd = [long]$Payload.updatedAt }
  return @{
    flights   = $flightsCount
    matches   = $matchesCount
    scored    = $scored
    updatedAt = $upd
    name      = $name
  }
}

function Assert-TestSlugSafe([string]$TargetSlug) {
  if ($Force) { return $true }
  $lower = $TargetSlug.ToLower()
  $looksLikeTest = ($lower -match "test|demo|thu|nhap|sandbox|staging|qa")
  if (-not $looksLikeTest) {
    Write-Host ""
    Write-Err "CẢNH BÁO AN TOÀN: Slug '$TargetSlug' KHÔNG có từ khóa test/demo/thu!"
    Write-Warn "Script tải sẽ ghi điểm giả lập vào các hố. TUYỆT ĐỐI không chạy lên giải thật đang thi đấu!"
    $confirm = Read-Host "  Nếu chắc chắn đây là giải test, gõ chính xác 'YES' để tiếp tục"
    if ($confirm -ne "YES") {
      Write-Info "Đã hủy chạy load test để bảo vệ dữ liệu giải."
      return $false
    }
  }
  return $true
}

function Invoke-Preflight {
  Write-Header "KIỂM TRA SỨC KHỎE HỆ THỐNG (PREFLIGHT) — SLUG: $Slug"
  $cleanPb = $PbUrl.TrimEnd("/")
  $cleanSite = $SiteUrl.TrimEnd("/")
  $cleanRtdb = $RtdbUrl.TrimEnd("/")
  $allGood = $true

  # 1. PocketBase Health
  Write-Info "1/5 Kiểm tra PocketBase VPS: $cleanPb/api/health"
  $pbHealth = Invoke-HttpJson "$cleanPb/api/health"
  if ($pbHealth.ok) {
    Write-Ok "PocketBase VPS online (HTTP $($pbHealth.status), $($pbHealth.elapsedMs) ms)"
  } else {
    Write-Err "PocketBase VPS không phản hồi (HTTP $($pbHealth.status)): $($pbHealth.error)"
    $allGood = $false
  }

  # 2. PocketBase Public Tournament
  Write-Info "2/5 Kiểm tra giải '$Slug' trên PocketBase: $cleanPb/api/dgl/public/$Slug"
  $pbPub = Invoke-HttpJson "$cleanPb/api/dgl/public/$Slug"
  if ($pbPub.ok -and $pbPub.json -and $pbPub.json.ok) {
    $pbStats = Count-TournamentEntries $pbPub.json.data
    Write-Ok "Tìm thấy giải trên PocketBase: '$($pbStats.name)' ($($pbStats.flights) Flight, $($pbStats.matches) Trận, $($pbStats.scored) lượt điểm, $($pbPub.elapsedMs) ms)"
  } else {
    Write-Warn "Chưa thấy giải '$Slug' trên PocketBase (HTTP $($pbPub.status)). Hãy vào Admin -> Alt+D -> 'Chép dự phòng sang PocketBase'!"
  }

  # 3. Cloudflare Edge Cache
  Write-Info "3/5 Kiểm tra Cloudflare Edge Cache: $cleanSite/api/leaderboard?slug=$Slug&engine=pocketbase"
  $edge1 = Invoke-HttpJson "$cleanSite/api/leaderboard?slug=$Slug&engine=pocketbase"
  $edge2 = Invoke-HttpJson "$cleanSite/api/leaderboard?slug=$Slug&engine=pocketbase"
  if ($edge2.ok) {
    $cacheHdr = $edge2.headers["X-Edge-Cache"]
    $srcHdr = $edge2.headers["X-Source-Engine"]
    Write-Ok "Edge Worker OK (Lần 1: $($edge1.elapsedMs) ms, Lần 2: $($edge2.elapsedMs) ms • X-Edge-Cache=$cacheHdr • X-Source-Engine=$srcHdr)"
  } else {
    Write-Warn "Edge Worker trả HTTP $($edge2.status) ($($edge2.elapsedMs) ms): $($edge2.error)"
  }

  # 4. Firebase RTDB Standby
  Write-Info "4/5 Kiểm tra Firebase RTDB dự phòng: $cleanRtdb/$RtdbPath/tournaments/$Slug.json"
  $rtdbRes = Invoke-HttpJson "$cleanRtdb/$RtdbPath/tournaments/$Slug.json"
  if ($rtdbRes.ok -and $rtdbRes.json) {
    $rtdbStats = Count-TournamentEntries $rtdbRes.json
    Write-Ok "RTDB dự phòng OK: '$($rtdbStats.name)' ($($rtdbStats.flights) Flight, $($rtdbStats.matches) Trận, $($rtdbStats.scored) lượt điểm, $($rtdbRes.elapsedMs) ms)"
  } else {
    Write-Warn "Chưa có dữ liệu '$Slug' trên Firebase RTDB dự phòng (hoặc đang trống)."
  }

  # 5. Local Toolchain
  Write-Info "5/5 Kiểm tra công cụ trên máy hiện tại (Node, k6, SSH)"
  $nodeExe = Resolve-NodeExe
  if ($nodeExe) { Write-Ok "Node.js: $nodeExe" } else { Write-Warn "Chưa tìm thấy node.exe" }
  $k6Exe = Resolve-K6Exe
  if ($k6Exe) { Write-Ok "k6: $k6Exe" } else { Write-Warn "Chưa cài k6 (chạy: winget install k6 --source winget)" }
  $sshCmd = Get-Command ssh -ErrorAction SilentlyContinue
  if ($sshCmd) { Write-Ok "SSH/SCP: $($sshCmd.Source)" } else { Write-Warn "Chưa tìm thấy ssh trong PATH" }

  if ($allGood) {
    Write-Ok "Preflight hoàn tất — hệ thống sẵn sàng thử nghiệm!"
  }
}

function Invoke-VerifyMirror {
  Write-Header "ĐỐI CHIẾU DỰ PHÒNG ẤM POCKETBASE <-> FIREBASE RTDB — SLUG: $Slug"
  $cleanPb = $PbUrl.TrimEnd("/")
  $cleanRtdb = $RtdbUrl.TrimEnd("/")

  $pbRes = Invoke-HttpJson "$cleanPb/api/dgl/public/$Slug"
  $rtdbRes = Invoke-HttpJson "$cleanRtdb/$RtdbPath/tournaments/$Slug.json"

  if (-not ($pbRes.ok -and $pbRes.json -and $pbRes.json.ok)) {
    Write-Err "Không đọc được giải '$Slug' từ PocketBase (HTTP $($pbRes.status))."
    return
  }
  if (-not ($rtdbRes.ok -and $rtdbRes.json)) {
    Write-Err "Không đọc được giải '$Slug' từ Firebase RTDB (HTTP $($rtdbRes.status)). Hãy chờ cron 5 phút trên VPS hoặc bấm 'Chép dự phòng sang RTDB' trong Admin (Alt+D)."
    return
  }

  $pbS = Count-TournamentEntries $pbRes.json.data
  $rtS = Count-TournamentEntries $rtdbRes.json

  Write-Host "  PocketBase (Chính)  : $($pbS.flights) Flight | $($pbS.matches) Trận | $($pbS.scored) lượt điểm | updatedAt=$($pbS.updatedAt)" -ForegroundColor White
  Write-Host "  Firebase RTDB (BKP) : $($rtS.flights) Flight | $($rtS.matches) Trận | $($rtS.scored) lượt điểm | updatedAt=$($rtS.updatedAt)" -ForegroundColor White

  $lag = $pbS.scored - $rtS.scored
  if ($lag -eq 0 -and $pbS.flights -eq $rtS.flights -and $pbS.matches -eq $rtS.matches) {
    Write-Ok "KHỚP 100%! Dự phòng ấm RTDB đã đồng bộ đầy đủ với PocketBase."
  } else {
    Write-Warn "Đang chênh lệch: $lag lượt điểm (PB vs RTDB). Cron mirror chạy mỗi 5 phút — chờ tối đa 5 phút rồi kiểm tra lại hoặc bấm Alt+D -> 'Chép dự phòng sang RTDB'."
  }
}

function Invoke-LoadTest([bool]$WithCaddies) {
  $label = if ($WithCaddies) { "BƯỚC D.2 — TEST FULL (KHÁN GIẢ + CADDIE GHI ĐIỂM)" } else { "BƯỚC D.1 — TEST KHÁN GIẢ QUA EDGE CACHE" }
  Write-Header "$label — SLUG: $Slug"

  if (-not (Assert-TestSlugSafe $Slug)) { return }
  if (-not (Test-Path $K6Script)) {
    Write-Err "Không tìm thấy file k6 script: $K6Script"
    return
  }

  $k6Exe = Ensure-K6Installed
  if (-not $k6Exe) { return }

  $effDuration = if ($Duration) { $Duration } elseif ($WithCaddies) { "15m" } else { "2m" }
  $effPins = $CaddiePins

  if ($WithCaddies) {
    if (-not $effPins) {
      Write-Info "Ví dụ định dạng CADDIE_PINS: FL01:fl_01:p1,FL02:fl_02:p2"
      $effPins = Read-Host "  Nhập danh sách CADDIE_PINS (PIN:flightId:playerId, cách nhau bởi dấu phẩy)"
    }
    if (-not $effPins.Trim()) {
      Write-Err "Cần nhập ít nhất 1 cặp PIN:flightId:playerId để chạy test Caddie ghi điểm!"
      return
    }

    # Kiểm tra trước đăng nhập PIN vào PocketBase trước khi ép tải k6
    Write-Info "Đang kiểm tra trước mã PIN với $PbUrl/api/dgl/pin-login ..."
    $specs = $effPins.Split(",") | ForEach-Object { $_.Trim() } | Where-Object { $_ }
    $validCount = 0
    foreach ($spec in $specs) {
      $parts = $spec.Split(":")
      $pin = $parts[0].Trim()
      $bodyJson = (@{ slug = $Slug; pin = $pin; targetRole = "caddie" } | ConvertTo-Json -Compress)
      $loginRes = Invoke-HttpJson "$($PbUrl.TrimEnd('/'))/api/dgl/pin-login" "POST" @{} $bodyJson 8
      if ($loginRes.ok -and $loginRes.json -and $loginRes.json.token) {
        Write-Ok "PIN '$pin' đăng nhập PocketBase thành công!"
        $validCount++
      } else {
        Write-Err "PIN '$pin' thất bại (HTTP $($loginRes.status)): $($loginRes.raw)"
      }
    }
    if ($validCount -eq 0) {
      Write-Err "Không có PIN nào đăng nhập được vào giải '$Slug' trên PocketBase. Hủy chạy k6!"
      return
    }
  }

  if (-not (Test-Path $LogsDir)) {
    New-Item -ItemType Directory -Path $LogsDir -Force | Out-Null
  }
  $ts = Get-Date -Format "yyyyMMdd-HHmmss"
  $logFile = Join-Path $LogsDir "k6-$Slug-$ts.log"

  $k6Args = @(
    "run",
    "-e", "SITE_URL=$SiteUrl",
    "-e", "PB_URL=$PbUrl",
    "-e", "SLUG=$Slug",
    "-e", "SPECTATORS=$Spectators",
    "-e", "DURATION=$effDuration"
  )
  if ($WithCaddies) {
    $k6Args += @("-e", "CADDIES=$Caddies", "-e", "CADDIE_PINS=$effPins")
  }
  $k6Args += $K6Script

  Write-Info "Lệnh chạy: k6 $($k6Args -join ' ')"
  Write-Info "Gợi ý theo dõi VPS ở cửa sổ SSH khác:"
  Write-Host "    ssh $VpsHost `"htop`"" -ForegroundColor DarkGray
  Write-Host "    ssh $VpsHost `"journalctl -u pocketbase -n 50 --no-pager`"" -ForegroundColor DarkGray
  Write-Info "Log sẽ được lưu tại: $logFile"
  Write-Host ""

  $prevErrAction = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try {
    & $k6Exe @k6Args 2>&1 | Tee-Object -FilePath $logFile
    $exitCode = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $prevErrAction
  }

  Write-Host ""
  if ($exitCode -eq 0) {
    Write-Ok "k6 ĐẠT 100% NGƯỠNG PASS (http_req_failed < 1%, Edge p95 < 500ms, PB Write p95 < 800ms)!"
  } else {
    Write-Err "k6 kết thúc với mã lỗi $exitCode (một hoặc nhiều ngưỡng threshold chưa đạt). Xem log: $logFile"
  }
}

function Invoke-UploadVps {
  Write-Header "ĐẨY POCKETBASE HOOKS & MIGRATIONS LÊN VPS ($VpsHost)"
  $scp = Get-Command scp -ErrorAction SilentlyContinue
  $ssh = Get-Command ssh -ErrorAction SilentlyContinue
  if (-not $scp -or -not $ssh) {
    Write-Err "Cần cài OpenSSH Client (ssh/scp) trên Windows để đẩy file lên VPS."
    return
  }

  $migDir = Join-Path $RepoRoot "pocketbase\pb_migrations\*"
  $hooksDir = Join-Path $RepoRoot "pocketbase\pb_hooks\*"

  Write-Info "1/3 Upload pb_migrations..."
  & scp -r $migDir "${VpsHost}:/opt/pocketbase/pb_migrations/"
  if ($LASTEXITCODE -ne 0) { Write-Err "Upload pb_migrations thất bại!"; return }

  Write-Info "2/3 Upload pb_hooks..."
  & scp -r $hooksDir "${VpsHost}:/opt/pocketbase/pb_hooks/"
  if ($LASTEXITCODE -ne 0) { Write-Err "Upload pb_hooks thất bại!"; return }

  Write-Info "3/3 Cấp quyền & khởi động lại dịch vụ pocketbase..."
  & ssh $VpsHost "chown -R pocketbase:pocketbase /opt/pocketbase && systemctl restart pocketbase && sleep 2 && systemctl status pocketbase --no-pager -l && journalctl -u pocketbase -n 25 --no-pager"
  if ($LASTEXITCODE -eq 0) {
    Write-Ok "Đã cập nhật và khởi động lại PocketBase VPS thành công!"
  } else {
    Write-Err "Kiểm tra lại trạng thái systemd pocketbase trên VPS!"
  }
}

function Set-DefaultEngineConfig([string]$TargetEngine) {
  if (-not (Test-Path $FirebaseConfigPath)) {
    throw "Không tìm thấy file cấu hình: $FirebaseConfigPath"
  }
  $content = Get-Content -Path $FirebaseConfigPath -Raw -Encoding UTF8
  $updated = [regex]::Replace($content, 'defaultEngine:\s*"(pocketbase|rtdb|firestore)"', "defaultEngine: `"$TargetEngine`"")
  if ($updated -eq $content -and $content -notmatch "defaultEngine:\s*`"$TargetEngine`"") {
    throw "Không tìm thấy trường defaultEngine trong $FirebaseConfigPath"
  }
  [System.IO.File]::WriteAllText($FirebaseConfigPath, $updated, (New-Object System.Text.UTF8Encoding($false)))
  Write-Ok "Đã đặt defaultEngine: `"$TargetEngine`" trong public/firebase-config.js"
}

function Invoke-BuildDeploy([string]$TargetEngine = "pocketbase") {
  Write-Header "BƯỚC E — KIỂM THỬ UNIT TEST & BUILD DIST/ (ENGINE MẶC ĐỊNH: $TargetEngine)"
  $nodeExe = Resolve-NodeExe
  if (-not $nodeExe) {
    Write-Err "Không tìm thấy Node.js!"
    return
  }

  Set-DefaultEngineConfig $TargetEngine

  $vitestMjs = Join-Path $RepoRoot "node_modules\vitest\vitest.mjs"
  $viteJs = Join-Path $RepoRoot "node_modules\vite\bin\vite.js"

  Write-Info "1/2 Chạy toàn bộ bộ test tự động (Vitest)..."
  Push-Location $RepoRoot
  try {
    & $nodeExe $vitestMjs run --exclude "golf-livescore/**"
    if ($LASTEXITCODE -ne 0) {
      Write-Err "Vitest có test thất bại! Đã dừng build để bảo vệ bản phát hành."
      return
    }
    Write-Ok "Tất cả unit tests đều PASS!"

    Write-Info "2/2 Build production bundle vào thư mục dist/..."
    & $nodeExe $viteJs build
    if ($LASTEXITCODE -ne 0) {
      Write-Err "Vite build thất bại!"
      return
    }
    Write-Ok "Build thành công! Thư mục dist/ đã sẵn sàng deploy lên Cloudflare Pages."
    Write-Host ""
    Write-Host "  Hướng dẫn deploy nhanh lên Cloudflare Pages:" -ForegroundColor Yellow
    Write-Host "    - Cách 1: Kéo thả thư mục 'dist\' vào Cloudflare Pages Dashboard" -ForegroundColor White
    Write-Host "    - Cách 2: Chạy 'npx wrangler pages deploy dist --project-name=dragonlivescore'" -ForegroundColor White
  } finally {
    Pop-Location
  }
}

function Show-InteractiveMenu {
  while ($true) {
    Write-Header "DRAGON GOLF LINKS — TRIỂN KHAI & THỬ NGHIỆM POCKETBASE <-> RTDB"
    Write-Host "  Giải test hiện tại : $Slug" -ForegroundColor Yellow
    Write-Host "  PocketBase VPS     : $PbUrl" -ForegroundColor Gray
    Write-Host "  Cloudflare Site    : $SiteUrl" -ForegroundColor Gray
    Write-Host ""
    Write-Host "  [1] Kiểm tra sức khỏe toàn hệ thống (Preflight: VPS + Edge + RTDB)" -ForegroundColor White
    Write-Host "  [2] Bước D.1 — Test tải nhanh 2 phút (300 khán giả qua Edge Cache)" -ForegroundColor White
    Write-Host "  [3] Bước D.2 — Test tải full 15 phút (300 khán giả + 40 Caddie ghi điểm)" -ForegroundColor White
    Write-Host "  [4] Kiểm tra dự phòng ấm (đối chiếu điểm PocketBase <-> Firebase RTDB)" -ForegroundColor White
    Write-Host "  [5] Đẩy pb_hooks & pb_migrations lên VPS ($VpsHost)" -ForegroundColor White
    Write-Host "  [6] Bước E — Chạy Vitest & Build dist/ (Mặc định PocketBase CHÍNH)" -ForegroundColor Green
    Write-Host "  [7] Ứng cứu nhanh — Đổi mặc định về RTDB & Build lại dist/" -ForegroundColor DarkYellow
    Write-Host "  [8] Đổi Slug giải test hiện tại" -ForegroundColor Gray
    Write-Host "  [0] Thoát" -ForegroundColor Gray
    Write-Host ""

    $choice = Read-Host "  Chọn mục (0-8)"
    switch ($choice) {
      "1" { Invoke-Preflight }
      "2" { Invoke-LoadTest $false }
      "3" { Invoke-LoadTest $true }
      "4" { Invoke-VerifyMirror }
      "5" { Invoke-UploadVps }
      "6" { Invoke-BuildDeploy "pocketbase" }
      "7" { Invoke-BuildDeploy "rtdb" }
      "8" {
        $newSlug = Read-Host "  Nhập Slug giải test mới (VD: giai-test)"
        if ($newSlug.Trim()) { $script:Slug = $newSlug.Trim() }
      }
      "0" { return }
      default { Write-Warn "Lựa chọn không hợp lệ." }
    }
  }
}

switch ($Mode) {
  "preflight"       { Invoke-Preflight }
  "load-spectators" { Invoke-LoadTest $false }
  "load-full"       { Invoke-LoadTest $true }
  "verify-mirror"   { Invoke-VerifyMirror }
  "upload-vps"      { Invoke-UploadVps }
  "build-deploy"    { Invoke-BuildDeploy "pocketbase" }
  "rollback-rtdb"   {
    $eng = if ($RestorePocketBase) { "pocketbase" } else { "rtdb" }
    Invoke-BuildDeploy $eng
  }
  default           { Show-InteractiveMenu }
}
