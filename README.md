# LAN Express

Party games for up to 15 people with **no internet**. An Arduino UNO Q creates
its own Wi-Fi, serves the games, and everyone plays in their phone's browser.
Built for train journeys. No app to install, no accounts, no mobile data.

## Games

| Game | Players | How it plays |
|---|---|---|
| **Doodle Dash** | 2–15 | One person draws, the rest guess. 22 colours, fill, undo, letter hints, 982 words plus your own. |
| **Quiz Express** | 2–15 | Four answers, one tap. Faster answers and streaks score more. |
| **Tall Tales** | 3–15 | Invent a fake answer to a strange fact, then spot the real one. |
| **Odd One Out** | 3–15 | Everyone knows the secret place except the spy. Talk, then vote. |

## Features

- 6-digit room codes, a list of open rooms, and invite screens with QR codes
- Host controls: player limit, rounds, timers, word modes, kick, block, close
  the room, hand over the host role
- Vote-out, mute, lobby chat, joining while a game is running
- A dropped or locked phone keeps its seat and score
- The server holds all secrets and scores; each phone gets only its own view
- Everything is local: no external requests, fonts included

## Run it on your computer

Needs Node.js 20 or newer.

```bash
git clone https://github.com/besty07/LAN-Express.git
cd LAN-Express
npm ci
npm start          # then open http://localhost:8080
npm test
```

Phones on the same Wi-Fi can open `http://YOUR_COMPUTER_IP:8080`.

## Set up an Arduino UNO Q

You need the board, a USB-C data cable, a computer with `adb` (Arduino App Lab
includes it) and, for play, a USB-C power bank.

**1. Install Node.js on the board** (`adb shell`, board online). No sudo needed:

```bash
cd ~
base=https://nodejs.org/dist/latest-v24.x
curl -fsSO $base/SHASUMS256.txt
file=$(grep -o 'node-v24[^ ]*-linux-arm64\.tar\.xz' SHASUMS256.txt)
curl -fsSO $base/$file
grep " $file\$" SHASUMS256.txt | sha256sum -c - && tar -xJf $file && mv "${file%.tar.xz}" ~/node
rm $file SHASUMS256.txt
```

**2. Deploy from your computer** (Git Bash or Linux, board on USB). This copies
the code, installs dependencies and sets the game to start at every boot:

```bash
bash scripts/deploy.sh
```

**3. Create the hotspot** (board terminal). It asks for a password without
saving it in your shell history:

```bash
read -rsp "Hotspot password: " PW; echo
nmcli device wifi hotspot ifname wlan0 con-name lan-express-ap ssid LAN-Express band bg password "$PW"; unset PW
nmcli con mod lan-express-ap connection.autoconnect yes connection.autoconnect-priority 10 \
  connection.autoconnect-retries 0 802-11-wireless.powersave 2
```

If it reports a permission error, add `sudo` to the two `nmcli` lines.

**4. Optional: a Wi-Fi QR code on the invite screen.** Anyone in a room can then
see the hotspot password, so use one made for guests.

```bash
cd ~/lan-express && sh scripts/board.sh wifi-qr
```

## Play

1. Power the board from a power bank and wait about two minutes.
2. Join the Wi-Fi `LAN-Express` (stay connected without internet) and turn
   mobile data off.
3. Open `http://10.42.0.1:8080`, typing the `http://`.
4. Type a name, pick a face, then start or join a room.

## Operate

```bash
cd ~/lan-express
sh scripts/board.sh status      # also: start, stop, restart, logs, uninstall
curl http://localhost:8080/health
sudo shutdown -h now            # before unplugging
```

To get the board back onto your own Wi-Fi: `nmcli con up YOUR_HOME_WIFI`.
USB (`adb shell`) works whichever network it is on.

Updating: put the board online, run `bash scripts/deploy.sh`, then
`nmcli con up lan-express-ap`.

## Project layout

```
server.js        HTTP and Socket.IO
lib/room.js      players, seats, host controls
games/           one module per game (rules and scoring)
public/          phone screens, one per game
data/            words, quiz questions, facts, places (edit freely)
scripts/         deploy, board control, load test
test/            unit, server and disruption tests
```

To add a game: write a module in `games/` (see `games/base.js`), register it in
`lib/room.js`, and add its screen in `public/games/`.

## Tested

- 40 automated tests
- Played on phones, and run from a power bank
- 15 simulated players for 15 minutes (drawing game only): 7 ms typical drawing
  delay, no dropped connections

## Known limits

- Rooms live in memory, so a restart ends all games.
- Traffic is plain HTTP. Room codes are a convenience, not security.
- 15 real phones at once have not been tried; the board's Wi-Fi may accept fewer.
- iPhones have not been tested.

## Credits

Fonts: Baloo 2, Patrick Hand, Special Elite and IM Fell English, under the open
font licences in `public/fonts`.
