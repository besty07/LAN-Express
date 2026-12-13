#!/usr/bin/env bash
# Stage 1: read-only inspection of the Ubuntu laptop and the Arduino board.
# Changes nothing on either machine. Run on the Ubuntu laptop:
#   bash inspect.sh            (one board attached)
#   bash inspect.sh SERIAL     (several adb devices attached)
# The report is printed and also saved to board-report.txt.

exec > >(tee board-report.txt) 2>&1

echo "===== LAPTOP ====="
uname -srm
grep PRETTY_NAME /etc/os-release
echo "--- USB"
lsusb | grep -iE '2341|2a03|05c6|arduino' || echo "no Arduino-looking USB device"

if ! command -v adb >/dev/null; then
  echo "adb is NOT installed. Install it with: sudo apt install adb"
  exit 1
fi
echo "--- adb"
adb version | head -n 1
adb devices -l

ADB=(adb)
[ -n "${1:-}" ] && ADB=(adb -s "$1")

echo "===== BOARD ====="
"${ADB[@]}" shell 'sh -s' <<'BOARD'
PATH="$PATH:/usr/sbin:/sbin"
run() { echo "--- $*"; "$@" 2>&1; }
echo "--- model"; tr -d '\0' </proc/device-tree/model; echo
run whoami
run id
run hostname
run uname -m
run cat /etc/os-release
run free -h
run df -h / /home
run lsblk -d -o NAME,SIZE,TYPE
run ip -br addr
run ip route
for c in node npm nmcli iw systemctl ss; do
  echo "--- which $c"; command -v "$c" || echo missing
done
run node -v
run npm -v
run apt-cache policy nodejs npm
run nmcli device status
run nmcli -f NAME,TYPE,DEVICE,AUTOCONNECT connection show
echo "--- wifi interface modes"
iw list 2>&1 | sed -n '/Supported interface modes/,/Band/p;/valid interface combinations/,+6p'
BOARD
