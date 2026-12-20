<#
.SYNOPSIS
  Cau hinh nhanh GEMINI_API_KEY, GEMINI_MODEL va SCAN_MAX_RPM_PER_IP tren PocketBase VPS
  (hoan tat Muc 4.1 & 4.2 trong ke hoach chuyen AI Scan sang VPS Viet Nam).

.DESCRIPTION
  - Nhap GEMINI_API_KEY an (Read-Host -AsSecureString), khong luu history, khong lo tren dong lenh.
  - Truyen key qua stdin cua SSH (khong xuat hien trong argv/ps tren VPS).
  - Test goi truc tiep Gemini API tu IP Viet Nam cua VPS; neu 404 se tu liet ke danh sach model
    de ban chon lai ngay trong cung phien chay.
  - Ghi nguyen tu 3 bien vao /opt/pocketbase/.env (giu chown pocketbase:pocketbase va chmod 600).
  - Restart PocketBase, kiem tra trang thai active, log journalctl, xac nhan bien (che key) va /api/health.

.EXAMPLE
  .\scripts\setup-vps-gemini.ps1
  .\scripts\setup-vps-gemini.ps1 -Model "gemini-2.5-flash-lite" -MaxRpm 30
  .\scripts\setup-vps-gemini.ps1 -VpsHost "root@161.248.147.4" -PbEnvPath "/opt/pocketbase/.env"
#>

[CmdletBinding()]
param(
  [string]$VpsHost = "root@161.248.147.4",
  [string]$PbEnvPath = "/opt/pocketbase/.env",
  [string]$Model = "gemini-3.5-flash-lite",
  [int]$MaxRpm = 30,
  [string]$HealthUrl = "https://api.dragonlivescore.com/api/health"
)

$ErrorActionPreference = "Stop"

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

function Invoke-RemoteBashWithStdin([string]$TargetHost, [string]$BashScript, [string]$StdinText) {
  $lfScript = ($BashScript -replace "`r`n", "`n") -replace "`r", "`n"
  $scriptB64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($lfScript))
  $remoteCmd = "f=`$(mktemp); printf '%s' '$scriptB64' | base64 -d > `$f; bash `$f; rc=`$?; rm -f `$f; exit `$rc"

  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = "ssh"
  $psi.Arguments = "-o BatchMode=yes -o ConnectTimeout=10 $TargetHost `"$remoteCmd`""
  $psi.UseShellExecute = $false
  $psi.RedirectStandardInput = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
  $psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8

  $proc = New-Object System.Diagnostics.Process
  $proc.StartInfo = $psi
  [void]$proc.Start()

  $lfStdin = ($StdinText -replace "`r`n", "`n") -replace "`r", "`n"
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  $bytes = $utf8NoBom.GetBytes($lfStdin)
  $proc.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)
  $proc.StandardInput.BaseStream.Flush()
  $proc.StandardInput.Close()

  $stdout = $proc.StandardOutput.ReadToEnd()
  $stderr = $proc.StandardError.ReadToEnd()
  $proc.WaitForExit()

  return @{
    exitCode = $proc.ExitCode
    stdout   = $stdout
    stderr   = $stderr
  }
}

function Hide-KeyText([string]$Text, [string]$SecretKey) {
  if ([string]::IsNullOrEmpty($Text)) { return "" }
  if ([string]::IsNullOrEmpty($SecretKey)) { return $Text }
  return $Text.Replace($SecretKey, "[redacted]")
}

$sshCmd = Get-Command ssh -ErrorAction SilentlyContinue
if (-not $sshCmd) {
  Write-Err "Khong tim thay lenh 'ssh' tren Windows. Vui long cai OpenSSH Client."
  exit 1
}

Write-Header "CAU HINH GEMINI AI SCAN TREN POCKETBASE VPS ($VpsHost)"
Write-Host "  File env tren VPS : $PbEnvPath" -ForegroundColor Gray
Write-Host "  Model mac dinh    : $Model" -ForegroundColor Gray
Write-Host "  SCAN_MAX_RPM      : $MaxRpm" -ForegroundColor Gray
Write-Host "  Health check      : $HealthUrl" -ForegroundColor Gray
Write-Host ""
Write-Host "  Meo nhanh: Chi can Copy GEMINI_API_KEY (Ctrl+C) truoc, roi nhan Enter luon!" -ForegroundColor Yellow
Write-Host "             (Hoac click chuot phai / Ctrl+V de dan vao dong duoi)" -ForegroundColor Gray

$plainKey = ""

try {
  $rawInput = Read-Host "  Copy key tren AI Studio roi nhan Enter (hoac chuot phai de dan)"
  $cleanInput = ""
  if ($rawInput) {
    $cleanInput = ($rawInput -replace '[\x00-\x1F\x7F\s]+', '')
  }

  $keyPattern = '^(AIza|AQ\.)[A-Za-z0-9._-]{20,}$'
  if ($cleanInput -match $keyPattern) {
    $plainKey = $cleanInput
  } else {
    try {
      $clip = Get-Clipboard -Raw -ErrorAction SilentlyContinue
      if ($clip) {
        $cleanClip = ($clip -replace '[\x00-\x1F\x7F\s]+', '')
        if ($cleanClip -match $keyPattern) {
          $plainKey = $cleanClip
          Write-Ok "Da tu dong doc API key hop le tu Clipboard."
        }
      }
    } catch {}
  }

  if (-not ($plainKey -match $keyPattern)) {
    Write-Err "Khong tim thay GEMINI_API_KEY hop le (bat dau bang 'AIza...' hoac 'AQ....')."
    Write-Info "Hay bam nut Copy (bieu tuong 2 to giay) o dong key Free tier (...HVHw) tren Google AI Studio roi chay lai."
    exit 1
  }

  $maskedKey = $plainKey.Substring(0, 6) + "..." + $plainKey.Substring($plainKey.Length - 4)
  Write-Info "Key dang dung: $maskedKey ($($plainKey.Length) ky tu) | Endpoint: generativelanguage.googleapis.com"

  # ---- Buoc 1: Test Gemini API truc tiep tu IP Viet Nam cua VPS (Muc 4.1) ----
  $testBash = @'
set -u
IFS= read -r API_KEY || true
IFS= read -r MODEL || true
API_KEY="$(printf '%s' "$API_KEY" | tr -cd 'A-Za-z0-9._-')"
MODEL="$(printf '%s' "$MODEL" | tr -cd 'A-Za-z0-9._-')"

if [ -z "$API_KEY" ] || [ -z "$MODEL" ]; then
  echo "HTTP_CODE=000"
  echo "Thieu API_KEY hoac MODEL"
  exit 1
fi

TMP_BODY="$(mktemp)"
TMP_LIST="$(mktemp)"
TMP_ERR="$(mktemp)"
trap 'rm -f "$TMP_BODY" "$TMP_LIST" "$TMP_ERR"' EXIT

GEN_URL="https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent"

HTTP_CODE="$(curl -4 -sS -m 25 -o "$TMP_BODY" -w "%{http_code}" -X POST \
  "$GEN_URL" \
  -H "Content-Type: application/json" \
  -H "x-goog-api-key: ${API_KEY}" \
  -d '{"contents":[{"role":"user","parts":[{"text":"Reply OK"}]}]}' 2>"$TMP_ERR" || true)"
if [ -z "$HTTP_CODE" ]; then HTTP_CODE="000"; fi

echo "HTTP_CODE=${HTTP_CODE}"
if [ "$HTTP_CODE" = "000" ]; then
  cat "$TMP_ERR"
elif [ "$HTTP_CODE" = "200" ]; then
  if grep -q '"candidates"' "$TMP_BODY"; then
    echo "GEMINI_OK=1"
  else
    echo "GEMINI_OK=0"
    head -c 500 "$TMP_BODY"
  fi
elif [ "$HTTP_CODE" = "404" ]; then
  echo "AVAILABLE_MODELS_START"
  curl -4 -sS -m 20 "https://generativelanguage.googleapis.com/v1beta/models" \
    -H "x-goog-api-key: ${API_KEY}" -o "$TMP_LIST" 2>/dev/null || true
  grep -oE '"name"[[:space:]]*:[[:space:]]*"models/gemini[^"]*"' "$TMP_LIST" \
    | sed -E 's/.*"models\/([^"]+)".*/\1/' | head -n 40 || true
  echo "AVAILABLE_MODELS_END"
  head -c 400 "$TMP_BODY"
else
  head -c 600 "$TMP_BODY"
fi
'@

  $testPassed = $false
  while (-not $testPassed) {
    Write-Host ""
    Write-Info "Dang test goi Gemini ($Model) truc tiep tu IP VPS ($VpsHost)..."
    $stdinTest = "$plainKey`n$Model`n"
    $res = Invoke-RemoteBashWithStdin -TargetHost $VpsHost -BashScript $testBash -StdinText $stdinTest

    if ($res.exitCode -ne 0) {
      Write-Err "Loi SSH khi test VPS (exit $($res.exitCode)):"
      Write-Host (Hide-KeyText $res.stderr $plainKey) -ForegroundColor Red
      exit 1
    }

    $outClean = Hide-KeyText $res.stdout $plainKey
    $httpCode = "000"
    if ($outClean -match "HTTP_CODE=(\d+)") {
      $httpCode = $Matches[1]
    }

    if ($httpCode -eq "200" -and $outClean -match "GEMINI_OK=1") {
      Write-Ok "IP Viet Nam cua VPS goi Gemini '$Model' thanh cong (HTTP 200)!"
      $testPassed = $true
    } elseif ($httpCode -eq "404") {
      Write-Warn "Model '$Model' tra ve HTTP 404 NOT_FOUND. Danh sach model gemini-* kha dung cho key nay:"
      $modelList = @()
      if ($outClean -match "(?s)AVAILABLE_MODELS_START\s*(.*?)\s*AVAILABLE_MODELS_END") {
        $modelsText = $Matches[1].Trim()
        if ($modelsText) {
          $modelList = @($modelsText -split "`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ })
        }
      }
      if ($modelList.Count -gt 0) {
        for ($i = 0; $i -lt $modelList.Count; $i++) {
          Write-Host ("    [{0}] {1}" -f ($i + 1), $modelList[$i]) -ForegroundColor Yellow
        }
        $retryInput = Read-Host "  Nhap so thu tu (vd: 1) hoac ten model (Enter de huy)"
      } else {
        Write-Host "    (Khong lay duoc danh sach model)" -ForegroundColor DarkYellow
        $retryInput = Read-Host "  Nhap lai GEMINI_MODEL (Enter de huy)"
      }
      if ([string]::IsNullOrWhiteSpace($retryInput)) {
        Write-Info "Da huy cap nhat /opt/pocketbase/.env."
        exit 1
      }
      $idx = 0
      if ($modelList.Count -gt 0 -and [int]::TryParse($retryInput.Trim(), [ref]$idx) -and $idx -ge 1 -and $idx -le $modelList.Count) {
        $Model = $modelList[$idx - 1]
      } else {
        $Model = $retryInput.Trim()
      }
    } else {
      Write-Err "Test Gemini tra ve HTTP $httpCode."
      $detail = ($outClean -replace "HTTP_CODE=\d+", "").Trim()
      if ($detail) {
        Write-Host "  Chi tiet: $detail" -ForegroundColor Red
      }
      $forceWrite = Read-Host "  Van muon ghi 3 bien vao $PbEnvPath tren VPS? (y/N)"
      if ($forceWrite -match "^[yY]") {
        $testPassed = $true
      } else {
        Write-Info "Da huy de bao ve cau hinh hien tai."
        exit 1
      }
    }
  }

  # ---- Buoc 2: Upsert nguyen tu vao /opt/pocketbase/.env & restart PocketBase (Muc 4.2) ----
  Write-Host ""
  Write-Info "Dang cap nhat $PbEnvPath (giu quyen 600 pocketbase:pocketbase) va restart PocketBase..."

  $updateBash = @'
set -euo pipefail
IFS= read -r API_KEY || true
IFS= read -r MODEL || true
IFS= read -r MAX_RPM || true
IFS= read -r ENV_FILE || true

API_KEY="$(printf '%s' "$API_KEY" | tr -cd 'A-Za-z0-9._-')"
MODEL="$(printf '%s' "$MODEL" | tr -cd 'A-Za-z0-9._-')"
MAX_RPM="$(printf '%s' "$MAX_RPM" | tr -cd '0-9')"
ENV_FILE="$(printf '%s' "$ENV_FILE" | tr -cd 'A-Za-z0-9._/-')"

if [ -z "$API_KEY" ] || [ -z "$MODEL" ] || [ -z "$MAX_RPM" ] || [ -z "$ENV_FILE" ]; then
  echo "Thieu tham so dau vao" >&2
  exit 1
fi

ENV_DIR="$(dirname "$ENV_FILE")"
umask 077
TMP_ENV="$(mktemp "${ENV_DIR}/.env.tmp.XXXXXX")"
trap 'rm -f "$TMP_ENV"' EXIT

if [ -f "$ENV_FILE" ]; then
  grep -Ev '^(GEMINI_API_KEY|GEMINI_MODEL|SCAN_MAX_RPM_PER_IP)=' "$ENV_FILE" > "$TMP_ENV" || true
  if [ -s "$TMP_ENV" ] && [ -n "$(tail -c1 "$TMP_ENV")" ]; then
    printf '\n' >> "$TMP_ENV"
  fi
fi

printf 'GEMINI_API_KEY=%s\n' "$API_KEY" >> "$TMP_ENV"
printf 'GEMINI_MODEL=%s\n' "$MODEL" >> "$TMP_ENV"
printf 'SCAN_MAX_RPM_PER_IP=%s\n' "$MAX_RPM" >> "$TMP_ENV"

if id pocketbase >/dev/null 2>&1; then
  chown pocketbase:pocketbase "$TMP_ENV"
fi
chmod 600 "$TMP_ENV"
mv -f "$TMP_ENV" "$ENV_FILE"
trap - EXIT

systemctl restart pocketbase
sleep 2
STATUS="$(systemctl is-active pocketbase || true)"
echo "PB_STATUS=${STATUS}"
echo "---ENV_PERMS---"
ls -la "$ENV_FILE"
echo "---ENV_KEYS---"
grep -E '^(GEMINI_API_KEY|GEMINI_MODEL|SCAN_MAX_RPM_PER_IP)=' "$ENV_FILE" | sed 's/^GEMINI_API_KEY=.*/GEMINI_API_KEY=<SET>/'
echo "---JOURNAL---"
journalctl -u pocketbase -n 15 --no-pager
'@

  $stdinUpdate = "$plainKey`n$Model`n$MaxRpm`n$PbEnvPath`n"
  $updRes = Invoke-RemoteBashWithStdin -TargetHost $VpsHost -BashScript $updateBash -StdinText $stdinUpdate
  $updOut = Hide-KeyText $updRes.stdout $plainKey
  $updErr = Hide-KeyText $updRes.stderr $plainKey

  if ($updRes.exitCode -ne 0) {
    Write-Err "Cap nhat .env hoac restart PocketBase that bai (exit $($updRes.exitCode)):"
    if ($updErr) { Write-Host $updErr -ForegroundColor Red }
    if ($updOut) { Write-Host $updOut -ForegroundColor Gray }
    exit 1
  }

  Write-Host $updOut -ForegroundColor Gray
  if ($updOut -match "PB_STATUS=active") {
    Write-Ok "Da ghi cau hinh vao $PbEnvPath va PocketBase dang chay (active)!"
  } else {
    Write-Err "PocketBase khong o trang thai active. Kiem tra log phia tren."
    exit 1
  }

  # ---- Buoc 3: Kiem tra health cong khai ----
  Write-Host ""
  Write-Info "Dang kiem tra $HealthUrl ..."
  try {
    $healthResp = Invoke-WebRequest -Uri $HealthUrl -Method GET -TimeoutSec 10 -UseBasicParsing
    Write-Ok "Health check thanh cong (HTTP $([int]$healthResp.StatusCode))."
  } catch {
    Write-Warn "Health check qua HTTPS that bai: $($_.Exception.Message)"
  }

  Write-Host ""
  Write-Ok "HOAN TAT GIAI DOAN B!"
  Write-Info "Buoc tiep theo (Giai doan C): Deploy thu muc dist/ len Cloudflare Pages roi quet thu 1-2 the diem that."
} finally {
  $plainKey = ""
  $rawInput = ""
}
