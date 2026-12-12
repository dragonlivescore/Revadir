<#
.SYNOPSIS
  Dọn sạch dữ liệu giải test (giai-test) trên PocketBase VPS (161.248.147.4),
  xóa log k6 dư thừa trong logs.db, chạy SQLite VACUUM thu hồi dung lượng đĩa
  và khởi động lại dịch vụ pocketbase an toàn.

.EXAMPLE
  .\scripts\cleanup-vps-test.ps1
  .\scripts\cleanup-vps-test.ps1 -TestSlugs "giai-test,test-01"
#>

[CmdletBinding()]
param(
  [string]$VpsHost = "root@161.248.147.4",
  [string]$PbDir = "/opt/pocketbase",
  [string]$TestSlugs = "giai-test",
  [switch]$KeepLogs,
  [switch]$Yes
)

$ErrorActionPreference = "Stop"

Write-Host ""
Write-Host "======================================================================" -ForegroundColor Cyan
Write-Host " DON DU LIEU TEST & THU HOI DUNG LUONG POCKETBASE VPS" -ForegroundColor Cyan
Write-Host "======================================================================" -ForegroundColor Cyan
Write-Host "  VPS       : $VpsHost" -ForegroundColor White
Write-Host "  Thu muc PB: $PbDir" -ForegroundColor White
Write-Host "  Slug xoa  : $TestSlugs (chi xoa cac slug nay, giu nguyen giai that)" -ForegroundColor Yellow
Write-Host "  Xoa logs  : $(if ($KeepLogs) { 'Khong' } else { 'Co (logs.db + journalctl > 2 ngay)' })" -ForegroundColor White
Write-Host ""

$ssh = Get-Command ssh -ErrorAction SilentlyContinue
if (-not $ssh) {
  Write-Host "[ERROR] Khong tim thay ssh.exe (OpenSSH Client) tren Windows." -ForegroundColor Red
  exit 1
}

$slugList = ($TestSlugs -split ",") | ForEach-Object { $_.Trim().ToLower() } | Where-Object { $_ }
if ($slugList.Count -eq 0) {
  Write-Host "[ERROR] Danh sach -TestSlugs khong duoc de trong." -ForegroundColor Red
  exit 1
}

foreach ($s in $slugList) {
  if ($s -notmatch '^[a-z0-9-]+$') {
    Write-Host "[ERROR] Slug khong hop le: $s" -ForegroundColor Red
    exit 1
  }
}

if (-not $Yes) {
  $confirm = Read-Host "Xac nhan xoa du lieu test [$($slugList -join ', ')] & VACUUM SQLite tren VPS? (go YES de tiep tuc)"
  if ($confirm -ne "YES") {
    Write-Host "[INFO] Da huy thao tac." -ForegroundColor Yellow
    exit 0
  }
}

$slugsJoined = $slugList -join ","
$clearLogsFlag = if ($KeepLogs) { "0" } else { "1" }

$remoteBash = @'
set -euo pipefail
PB_DIR="__PB_DIR__"
SLUGS_CSV="__SLUGS_CSV__"
CLEAR_LOGS="__CLEAR_LOGS__"

if [ ! -d "$PB_DIR/pb_data" ]; then
  DETECTED=$(systemctl show -p WorkingDirectory --value pocketbase 2>/dev/null || true)
  if [ -n "$DETECTED" ] && [ -d "$DETECTED/pb_data" ]; then
    PB_DIR="$DETECTED"
  else
    echo "[ERROR] Khong tim thay thu muc pb_data tai $PB_DIR"
    exit 1
  fi
fi

echo "=== [1/5] DUNG LUONG TRUOC KHI DON ==="
df -h /
ls -lh "$PB_DIR/pb_data/"

echo ""
echo "=== [2/5] TAM DUNG POCKETBASE DE KHOA WAL AN TOAN ==="
systemctl stop pocketbase

cleanup_on_exit() {
  chown -R pocketbase:pocketbase "$PB_DIR/pb_data" 2>/dev/null || true
  systemctl start pocketbase || true
}
trap cleanup_on_exit EXIT

echo ""
echo "=== [3/5] XOA DU LIEU TEST & VACUUM SQLITE ==="
python3 - "$PB_DIR/pb_data" "$SLUGS_CSV" "$CLEAR_LOGS" <<'PYEOF'
import os, sqlite3, sys

pb_data = sys.argv[1]
slugs = [s.strip() for s in sys.argv[2].split(",") if s.strip()]
clear_logs = sys.argv[3] == "1"

data_db = os.path.join(pb_data, "data.db")
logs_db = os.path.join(pb_data, "logs.db")

if os.path.exists(data_db):
    conn = sqlite3.connect(data_db, timeout=30)
    cur = conn.cursor()
    cur.execute("PRAGMA foreign_keys = ON;")

    cur.execute("SELECT id, slug FROM tournaments ORDER BY slug;")
    all_tournaments = cur.fetchall()
    print(f"Danh sach giai hien co ({len(all_tournaments)}):")
    for tid, tslug in all_tournaments:
        mark = " [SE XOA]" if tslug in slugs else " [GIU NGUYEN]"
        print(f"  - {tslug} (id={tid}){mark}")

    placeholders = ",".join("?" for _ in slugs)
    cur.execute(f"SELECT id FROM tournaments WHERE slug IN ({placeholders});", slugs)
    tids = [row[0] for row in cur.fetchall()]

    # Xoa cac bang con theo slug / tournament id (an toan ke ca khi cascade tat)
    for tbl in ["audit_logs", "pin_claims", "caddies", "presence", "tournament_backups"]:
        try:
            cur.execute(f"DELETE FROM {tbl} WHERE slug IN ({placeholders});", slugs)
            print(f"  + {tbl}: da xoa {cur.rowcount} dong theo slug")
        except Exception as e:
            print(f"  ! Bo qua {tbl} (slug): {e}")

    if tids:
        t_ph = ",".join("?" for _ in tids)
        for tbl in ["flights", "matches", "audit_logs", "pin_claims", "caddies", "presence", "tournament_backups"]:
            try:
                cur.execute(f"DELETE FROM {tbl} WHERE tournament IN ({t_ph});", tids)
                if cur.rowcount > 0:
                    print(f"  + {tbl}: da xoa them {cur.rowcount} dong theo relation")
            except Exception:
                pass
        cur.execute(f"DELETE FROM tournaments WHERE id IN ({t_ph});", tids)
        print(f"  + tournaments: da xoa {cur.rowcount} giai test")
    else:
        print("  + Khong co ban ghi tournaments nao trung slug test.")

    conn.commit()
    print("  + Dang chay WAL checkpoint & VACUUM data.db...")
    cur.execute("PRAGMA wal_checkpoint(TRUNCATE);")
    conn.commit()
    conn.isolation_level = None
    cur.execute("VACUUM;")
    conn.close()

if clear_logs and os.path.exists(logs_db):
    lconn = sqlite3.connect(logs_db, timeout=30)
    lcur = lconn.cursor()
    try:
        lcur.execute("DELETE FROM _logs;")
        print(f"  + logs.db (_logs): da xoa {lcur.rowcount} dong log request")
        lconn.commit()
    except Exception as e:
        print(f"  ! Khong xoa duoc _logs: {e}")
    lcur.execute("PRAGMA wal_checkpoint(TRUNCATE);")
    lconn.commit()
    lconn.isolation_level = None
    lcur.execute("VACUUM;")
    lconn.close()
PYEOF

if [ "$CLEAR_LOGS" = "1" ]; then
  echo ""
  echo "=== [4/5] DON SYSTEMD JOURNAL (> 2 NGAY) ==="
  journalctl --vacuum-time=2d || true
fi

echo ""
echo "=== [5/5] KHOI DONG LAI POCKETBASE & KIEM TRA ==="
chown -R pocketbase:pocketbase "$PB_DIR/pb_data"
systemctl start pocketbase
trap - EXIT
sleep 2
systemctl is-active pocketbase
curl -sf http://127.0.0.1:8090/api/health && echo ""
df -h /
ls -lh "$PB_DIR/pb_data/"
'@

$remoteBash = $remoteBash.Replace("__PB_DIR__", $PbDir).Replace("__SLUGS_CSV__", $slugsJoined).Replace("__CLEAR_LOGS__", $clearLogsFlag)
$remoteBashLf = $remoteBash -replace "`r`n", "`n"
$encodedCmd = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($remoteBashLf))

Write-Host "[INFO] Dang ket noi SSH toi $VpsHost (nhap mat khau VPS khi duoc hoi)..." -ForegroundColor Cyan
& ssh $VpsHost "echo '$encodedCmd' | base64 -d | bash"
$sshExit = $LASTEXITCODE

Write-Host ""
if ($sshExit -eq 0) {
  Write-Host "[OK] Da don sach du lieu test va toi uu dung luong PocketBase VPS thanh cong!" -ForegroundColor Green
} else {
  Write-Host "[ERROR] Lenh SSH ket thuc voi ma loi $sshExit." -ForegroundColor Red
  exit $sshExit
}
