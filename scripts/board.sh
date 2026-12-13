#!/bin/sh
# Runs on the board as user arduino:
#   sh scripts/board.sh install|start|stop|restart|status|logs|uninstall|wifi-qr
# "install" makes the game start at every boot (systemd user service, no sudo).
cd "$(dirname "$0")/.." || exit 1
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
UNIT_DIR="$HOME/.config/systemd/user"

installed() {
  [ -f "$UNIT_DIR/lan-express.service" ] || {
    echo "not installed; run: sh scripts/board.sh install"; exit 1; }
}

report() {
  sleep 2
  systemctl --user is-active --quiet lan-express && echo "running" || {
    echo "not running:"; tail -n 20 server.log; return 1; }
}

case "$1" in
  install)
    loginctl enable-linger "$(id -un)" || exit 1 # start this user's services at boot
    sleep 2
    mkdir -p "$UNIT_DIR" && cp scripts/lan-express.service "$UNIT_DIR/" || exit 1
    systemctl --user daemon-reload && systemctl --user enable lan-express || exit 1
    systemctl --user restart lan-express
    report ;;
  uninstall)
    installed
    systemctl --user disable --now lan-express
    rm "$UNIT_DIR/lan-express.service"
    systemctl --user daemon-reload
    echo "removed" ;;
  start|restart)
    installed
    # Pick up a changed service file after a deploy.
    cp scripts/lan-express.service "$UNIT_DIR/" && systemctl --user daemon-reload
    systemctl --user "$1" lan-express && report ;;
  stop) installed; systemctl --user stop lan-express && echo "stopped" ;;
  status) installed; systemctl --user status lan-express --no-pager ;;
  logs) tail -n 50 server.log ;;
  wifi-qr)
    # Lets the invite screen show a Wi-Fi QR code. Anyone in a room can then see
    # the hotspot password, so only do this for a password made for guests.
    ssid=$(nmcli -g 802-11-wireless.ssid connection show lan-express-ap) &&
    psk=$(nmcli -s -g 802-11-wireless-security.psk connection show lan-express-ap) &&
    [ -n "$psk" ] || { echo "could not read the hotspot password"; exit 1; }
    (umask 077; SSID="$ssid" PSK="$psk" "$HOME/node/bin/node" -e \
      'require("fs").writeFileSync("wifi.json", JSON.stringify({ssid: process.env.SSID, password: process.env.PSK}))')
    echo "written wifi.json; delete it to hide the Wi-Fi QR again" ;;
  *) echo "usage: $0 install|start|stop|restart|status|logs|uninstall|wifi-qr"; exit 2 ;;
esac
