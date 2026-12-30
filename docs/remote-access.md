# Remote Access

> See and type into your AI Shelf terminals from a paired phone browser.  
> Back to [README](../README.md) · [中文說明](../README.zh-TW.md) · [繁體中文版](remote-access.zh-TW.md) · [UI page guide](pages.md)

---

## Table of Contents

1. [What it is](#1-what-it-is)
2. [Requirements](#2-requirements)
3. [How the phone reaches the computer](#3-how-the-phone-reaches-the-computer)
4. [Turning it on](#4-turning-it-on)
5. [Pairing a phone](#5-pairing-a-phone)
6. [Using the phone page](#6-using-the-phone-page)
7. [Managing devices](#7-managing-devices)
8. [Security model](#8-security-model)
9. [Troubleshooting](#9-troubleshooting)

---

## 1. What it is

Remote access serves a web page, **AI Shelf Remote**, from the desktop app. A phone that you have paired can open that page to:

- see every terminal that is open in AI Shelf, one workspace at a time, grouped by profile;
- see which terminals are waiting for your input;
- open a terminal, read its output, scroll back, and type into it;
- start a new terminal in a profile, and close a terminal.

The page is built for Chrome on Android. There is nothing to install on the phone.

Remote access is **off by default**. A paired device can read and type into every open terminal, the same as sitting at the computer.

---

## 2. Requirements

- The AI Shelf desktop app, running, with remote access turned on. The phone only works while the app is running.
- A phone with a browser. The page is designed for Chrome on Android.
- A way for the phone to reach the computer: see the next section.

---

## 3. How the phone reaches the computer

The app's server listens on `127.0.0.1` only. Nothing outside the computer can connect to it directly. You put an HTTPS address in front of it, and the phone opens that address.

| Build                                     | Local server      |
| ----------------------------------------- | ----------------- |
| Installed app                             | `127.0.0.1:47834` |
| Development build (`pnpm electron`, etc.) | `127.0.0.1:47835` |

The port is fixed so that a mapping you set up once keeps working. Settings always shows the port your build uses.

### Tailscale (recommended)

Tailscale gives the computer an HTTPS address that only devices in your own tailnet can open.

1. Install Tailscale on the computer and on the phone, and sign both in to the same tailnet.
2. On the computer, run this once:

   ```sh
   tailscale serve --bg 47834
   ```

   For a development build:

   ```sh
   tailscale serve --bg 47835
   ```

   **Settings → Remote access** shows the same command with a **Copy** button.

3. AI Shelf asks Tailscale for the computer's name and fills in the address, for example `https://your-pc.your-tailnet.ts.net`. Under **Address** it says **Detected from Tailscale.**

If Tailscale starts after AI Shelf, the address appears within about 30 seconds.

### Another HTTPS tunnel or reverse proxy

Cloudflare Tunnel, ngrok, or your own reverse proxy also work.

1. Point the tunnel at `http://127.0.0.1:47834`.
2. In **Settings → Remote access**, under **Use a different address**, enter the tunnel's address (for example `https://remote.example.com`) and choose **Save**.

The address must start with `https://`. Only the scheme, host and port are kept.

The server answers only requests addressed to the hostname you saved, or to the one detected from Tailscale. The tunnel must pass the original hostname through. A request for any other name gets `421 Misdirected request`.

An address you enter is used instead of the Tailscale one. To go back, choose **Use detected** (or **Remove** when Tailscale is not detected).

With a tunnel run by someone else, read [Stated limits](#stated-limits) first.

### Local network over HTTP (optional)

**Also allow direct connections on the local network (HTTP)** lets a phone on the same network connect without Tailscale or a tunnel. It is off by default.

What it does:

- The server listens on every network interface instead of `127.0.0.1` only. It restarts when you change the option.
- Settings lists the addresses to use, such as `http://<computer-ip>:47834`. Only private local addresses are offered (`10.x.x.x`, `172.16.x.x`–`172.31.x.x`, `192.168.x.x`). Public and VPN addresses are not.
- Direct connections are accepted only when they are addressed to one of those listed addresses.
- Windows may ask you to allow AI Shelf through the firewall.

What it protects:

- Terminal output and keystrokes are still encrypted between the phone and the computer. Someone on the same network cannot read them or take over a session by listening.

What it does not protect:

- The page itself. Without HTTPS, someone on the network who can alter traffic can change the page your phone loads and get around the encryption.

Turn it on only on a network you trust.

Other differences in this mode:

- A device paired this way is labelled in the device list and expires sooner. See [Managing devices](#7-managing-devices).
- The phone page shows **Plain HTTP: this connection is only protected against eavesdropping.**
- **Add device** makes a pairing QR code for the address shown under **Address**. That is a local network address only when there is no entered address and no Tailscale address. When an entered or Tailscale address exists, a second button, **Add device over local network**, makes a QR code for the first local network address in the list instead. It appears only while this option is on and the computer has a local network address.
- The **Paste** button needs HTTPS and does not appear.

---

## 4. Turning it on

1. In the profiles sidebar, choose **Settings**.
2. Open the **Remote access** category.
3. Tick **Allow paired devices to control terminals**.

Three sections appear:

| Section           | What it shows                                                                                        |
| ----------------- | ---------------------------------------------------------------------------------------------------- |
| **Remote access** | The on/off checkbox                                                                                  |
| **Address**       | The address the phone opens, where it came from, the Tailscale command, and the local network option |
| **Devices**       | **Add device**, the paired devices, and **Reset encryption key**                                     |

If no address is known, the panel says **No address yet** and **Add device** is disabled until you set one up as described above.

Unticking the checkbox stops the server and disconnects every phone. Paired devices stay paired and connect again when you turn it back on.

---

## 5. Pairing a phone

Each phone browser is paired once. You need the computer and the phone side by side.

1. **On the computer**, go to **Settings → Remote access → Devices** and choose **Add device** (or [**Add device over local network**](#local-network-over-http-optional), when it is there, to pair over plain HTTP). A dialog shows a QR code, the same link as text with a **Copy** button, and a countdown.
2. **On the phone**, scan the QR code with the camera and open the link in the browser. You can also open the copied link on the phone instead.
3. **The phone** shows **Type this code on your computer** and a 6-digit code. It also shows the name the computer will list it under, for example "Chrome on Android".
4. **On the computer**, the dialog changes to **Confirm this device**. It shows the device name and what the browser reports itself as (not verified). Type the 6 digits into **Code shown on the device** and choose **Pair device**.
5. The computer shows **Phone paired**. The phone opens the terminal list.

Rules:

- A code is valid for **2 minutes** and works **once**. After that, choose **New code**.
- Only one device can use a code. A second phone that scans it is told to scan a new one.
- Three wrong codes cancel the pairing. Make a new code to try again.
- Closing the dialog, or **Cancel pairing**, cancels the code.
- If the **Confirm this device** dialog appears and you did not just scan the code yourself, choose **Cancel pairing**.
- If the phone connected over plain HTTP, the dialog says so before you confirm.
- Up to 20 devices can be paired. Pairing one more removes the device that has gone longest without connecting.

If the phone browser already holds a working pairing and you open a pairing link on it, the phone asks first: **Keep the current pairing** or **Pair with a new computer**. Nothing changes until the new pairing has completed.

After pairing, open the same address (without the pairing link) to come back. Bookmark it or add it to the home screen.

---

## 6. Using the phone page

### The terminal list

The first screen lists your profiles and, under each, the terminals that are open in the desktop app, one row each.

- The top row shows **AI Shelf Remote**, the hostname you opened, and the connection state: **Connected**, **Connecting…**, **Reconnecting…** or **Offline**.
- The headline says how many of the listed terminals need your input, or **No terminal is waiting for you**. The browser tab title carries the count for all workspaces.
- Rows are grouped under the name of their profile. A profile with nothing open is listed too, with **No terminal open**.
- **+** beside a profile name, or **New terminal** under the list, starts a terminal. See [Starting a terminal](#starting-a-terminal).
- A row shows the terminal's name, its state, the tool it runs, and one line of text: the last line on its screen, or its folder when the computer has not sent the screen yet.
- Terminals that need input come first in their profile and are highlighted. Profiles with such a terminal come first.
- **×** at the end of a row closes that terminal. See [Closing a terminal](#closing-a-terminal).

#### Switching workspace

When AI Shelf has more than one workspace, a row of workspace names appears under the top row. The list shows one workspace at a time.

- Tap a name to show that workspace. **All** shows every workspace, with the workspace name beside each profile.
- A number on a workspace name is how many of its terminals need your input. It shows whichever workspace is selected, and a line under the headline says when terminals in other workspaces are waiting.
- The choice is remembered in the phone browser. The first time, the phone shows the first workspace that has an open terminal.
- This only changes what the phone lists. The window on the computer does not switch workspace.
- With a single workspace there is no switcher.

| State           | Meaning                                           |
| --------------- | ------------------------------------------------- |
| **Needs input** | An agent in the terminal is waiting for an answer |
| **Running**     | An agent or a command is running                  |
| **Stalled**     | The agent is reported as stalled                  |
| **Idle**        | Nothing is running                                |
| **Exited**      | The process has ended; the exit code is shown     |

The settings button at the top right opens **Settings**, with **Theme**, **Paired as …** and **Unpair this phone**.

**Theme** changes the colours of the phone page, terminals included: **Warm dark** (the default), **Classic dark**, **Classic light**, or **Match system**, which uses Classic light or Classic dark with the phone's own light/dark setting and follows it when it changes. The choice is remembered in the phone browser and affects only that phone. In **Classic light**, colours a program picked for a dark terminal are darkened where needed so that they stay readable on white.

### Starting a terminal

Tap **+** beside a profile name, or **New terminal** under the list to choose the profile first. Then choose what to start: a plain shell or one of the AI CLIs installed on the computer. The profile's default is marked **Default**.

- The terminal starts in the profile's default folder, and the phone opens it.
- The window on the computer switches to that profile.
- One phone can start one terminal at a time and up to 4 a minute, and can have up to 8 terminals it started open at once. The profile's own limit on terminals applies as well.
- If nothing was started, the phone says why.

### Opening a terminal

Tap a row. The terminal opens full screen.

- The back arrow, or the phone's back gesture, returns to the list.
- Swipe sideways on the terminal to move to the next or previous terminal. See [Changing terminal with a swipe](#changing-terminal-with-a-swipe).
- **×** in the header closes the terminal.
- If the connection drops, a banner says input is paused. The page reconnects by itself.
- **Your last input was not sent because the connection lagged** means the computer refused a keystroke that arrived too late. Send it again.

### Key strip

The strip under the terminal has the keys a phone keyboard lacks:

`Enter` `Esc` `Tab` `S-Tab` `Ctrl` `Alt` `^C` `←` `↓` `↑` `→` `Home` `End` `PgUp` `PgDn` `/` `-` `|` `~`

- Slide the strip sideways to reach all keys. The chevron on the left switches between one row and two rows.
- **Ctrl** and **Alt** stay lit after a tap and apply to the next key only, from the strip or from the keyboard.
- Holding an arrow, **PgUp** or **PgDn** repeats it.
- **Keyboard** on the right shows or hides the on-screen keyboard.
- **Paste** sends the phone's clipboard to the terminal. It appears only over HTTPS.

### Fit to phone

**Fit to phone** is on by default. It resizes the terminal to the phone's screen at a readable font size. The pane on the computer changes size too, because both show the same terminal.

Tap **Fit to phone** to turn it off. The terminal goes back to its desktop size and the page shrinks the text to fit the width. When the text would be too small to read, the page stops shrinking and you drag sideways instead.

- The choice is remembered in the phone browser.
- Leaving the terminal gives it back its desktop size.
- If someone resizes the pane on the computer while it is fitted, the phone switches to desktop size.

### Scrolling

Drag with one finger. A flick keeps gliding. A drag keeps to the direction it started in.

| What is running                                                        | What a vertical drag does              |
| ---------------------------------------------------------------------- | -------------------------------------- |
| A shell or a program that prints lines                                 | Scrolls the terminal's own scrollback  |
| A program that handles the mouse (Claude Code, vim or less with mouse) | Sends mouse-wheel steps to the program |
| Another full-screen program                                            | Sends Up / Down arrow keys             |

To scroll a wide table or code block sideways in Claude Code, rest your finger on it until the terminal is outlined, then drag left or right. This works in any program that handles the sideways mouse wheel.

When you have scrolled up, **Jump to latest output** appears. Typing also returns to the latest output.

### Changing terminal with a swipe

Swipe left on the terminal for the next terminal, right for the previous one. The header takes the same swipe.

- The order is the list you came from: the terminals of the selected workspace, top to bottom. The header shows the position, for example **2 / 5**.
- While you drag, the terminal follows your finger and the name of the terminal you are heading for appears at that edge. It lights up when you have dragged far enough.
- Drag about a quarter of the screen width, or flick, then let go. Letting go earlier puts the terminal back.
- The list does not wrap. At the first or last terminal the screen gives a little and stays.
- A drag that starts up or down scrolls and never changes terminal.
- With **Fit to phone** off and a terminal wider than the screen, a sideways drag pans as before. It changes terminal only when the view was already at that edge when the drag began, and only after the full distance; a flick does not count there.
- A swipe sends nothing to the program in the terminal. Resting your finger first makes it a [sideways scroll](#scrolling) instead.

### Closing a terminal

Tap **×** on a row, or **×** in the header of an open terminal. The phone asks before it does anything.

- The question says what is in the terminal: a program still running, an agent waiting for your input, nothing reported as running, or a program that has already exited.
- **Close terminal** closes the pane on the computer the same way its own close button does. Programs running in it are stopped.
- On the computer the pane can be brought back with **Reopen closed pane**.
- The row disappears from the list. If you were looking at that terminal, the phone returns to the list.
- If the computer cannot do it, the phone says why. For example, **Open AI Shelf on the computer** means the window that has the terminal is not available.

---

## 7. Managing devices

**Settings → Remote access → Devices** lists every paired device with its name, a **Connected** badge while it is connected, and **Last seen**.

### Connected devices in the title bar

While a paired device is connected, the title bar of the main window shows how many, for example **1 device connected**. It is not there when no device is connected.

Click it to see the connected devices. **Disconnect** beside a name ends that device's connection, and **Remote access settings…** opens the settings.

### Disconnect

**Disconnect** is in the title bar menu and, for a connected device, in the device list. It ends the connection at once and keeps the device out: the device stays paired, but the computer refuses it until you allow it again. Restarting AI Shelf does not change that.

In the device list it is marked **Disconnected by you**. Choose **Allow again** there to let it connect. The phone keeps trying meanwhile, shows **Reconnecting…**, and connects by itself once it is allowed.

Use **Disconnect** to stop a device for now, and **Revoke** to remove it for good.

### Revoke

**Revoke** asks for confirmation, then disconnects the device and signs it out at once. To use it again, pair it with a new code.

You can also unpair from the phone: open **Settings** with the button at the top right of the list, tap **Unpair this phone**, then tap again to confirm. If the phone cannot reach the computer at that moment, only the key on the phone is deleted. Revoke the device on the computer as well.

### Expiry

A device that does not connect for **30 days** must pair again. A device paired over plain HTTP has **7 days**. A device that keeps connecting does not expire. A device you disconnected still does, because it cannot connect.

### The HTTP label

A device paired over the local network option is listed with **Paired over HTTP: eavesdropping protection only. Must pair again after 7 days without connecting.**

The computer decides this from how the pairing request arrived, not from anything the phone says. The label stays for the life of that pairing. To remove it, revoke the device and pair it again over HTTPS.

### Reset encryption key

**Reset encryption key** gives the computer a new key. Every paired device is disconnected and has to pair again with a new code. Use it to cut off all devices at once.

The same thing happens by itself if the app can no longer read its stored key.

---

## 8. Security model

### What protects you

- **Off by default.** Nothing listens until you turn remote access on.
- **Local only.** The server accepts connections from the computer itself. Only the local network option changes that.
- **Pairing needs you at the computer.** The QR code carries a one-time secret that lasts 2 minutes. The phone then shows a 6-digit code that you type on the computer. Someone who photographs the QR code cannot finish pairing unless you type their code, and the dialog shows which device is asking.
- **End-to-end encryption.** Terminal output and keystrokes are encrypted between the phone browser and the desktop app. A tunnel, a Wi-Fi network or anything else in between sees only encrypted data and cannot add keystrokes or output. A tampered connection is closed.
- **Fresh keys per connection.** Recorded traffic cannot be read later, even if a device key is stolen afterwards.
- **The browser cookie alone is not enough.** A connection also needs the key stored on the phone.
- **Delayed input is refused.** A keystroke that was held back on the way for more than about 5 seconds is dropped.
- **Keys stay on the devices.** The computer's key is in AI Shelf's data folder, protected by the operating system's keystore when one is available. The phone's key is in the browser's storage for that address.

### Stated limits

- **The page is not covered by the encryption.** The page delivers the code that encrypts. Over HTTPS to an address you control, such as your Tailscale name, the page is authentic. Over plain HTTP on the local network, or through a tunnel whose operator can rewrite pages, someone who can alter the page can get around the encryption. Those setups protect against people who read traffic, not against people who change it.
- **Malware on the computer or the phone** is outside what this protects.
- **Sizes and timing** of the encrypted traffic are visible to anything in between.
- **Not encrypted:** the page and its files, the pairing requests (public keys, device name), and the check that tells the page whether this browser is paired.
- **A paired phone is a key to your terminals.** The page asks for no password. Lock the phone, and revoke it if it is lost.

---

## 9. Troubleshooting

### The phone cannot reach the address

The phone shows **Can't reach your computer**, or the browser cannot load the page.

- Check that the computer is on, AI Shelf is running, and **Allow paired devices to control terminals** is ticked.
- On the computer, open `http://127.0.0.1:47834` (`47835` for a development build). If the page loads, the server is running and the problem is between the phone and the computer.
- With Tailscale: check that it is connected on both devices and that you ran the `tailscale serve` command with the port shown in Settings.
- With a tunnel: check that it is running and points at the right port.
- With the local network option: use `http://`, include the port, and allow AI Shelf through the firewall.
- **The local server did not start** in Settings usually means the port is in use. Set the environment variable `AI_SHELF_REMOTE_PORT` to a free port, restart AI Shelf, and point Tailscale or the tunnel at that port.
- `Misdirected request` in the browser means you opened a hostname the app does not know. Open the address shown under **Address**, or save the tunnel's hostname under **Use a different address**.

### The phone stays on "Reconnecting…"

If the computer is on and the address works, look at the device list in **Settings → Remote access**. A device marked **Disconnected by you** is refused until you choose **Allow again**.

### Settings says "No address yet"

Start Tailscale and run the `tailscale serve` command, or enter your tunnel's HTTPS address, or turn on the local network option.

### Certificate errors

AI Shelf does not issue certificates. The certificate comes from Tailscale or from your tunnel.

- Open the exact hostname shown under **Address**, starting with `https://`.
- Do not put `https://` in front of a local network address. That option is plain HTTP only.
- Do not continue past a certificate warning. It means the phone may not be talking to your computer.

### The phone says "Pair again"

| Phone message               | Cause                                                                                                                            | What to do                                   |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| **Pair again to continue**  | The computer no longer accepts this phone: it expired, was revoked, the encryption key was reset, or it was removed to make room | Tap **Pair again** and pair with a new code  |
| **This phone lost its key** | The browser's site data was cleared                                                                                              | Tap **Pair again** and pair with a new code  |
| **Can't connect securely**  | The encrypted connection could not be set up; nothing was sent                                                                   | Tap **Try again**. If it repeats, pair again |
| **Reload needed**           | AI Shelf was updated on the computer                                                                                             | Tap **Reload**                               |

Pairing itself can fail too:

- **That QR code has expired or was already used**: choose **New code** on the computer and scan again.
- **Too many attempts**: wait a few minutes, then scan a new code.
- **This browser would not save the pairing key**: private browsing can cause this. Use a normal tab.

### The phone is on a different network

- A Tailscale address works from any network, as long as Tailscale is connected on the phone.
- A local network address works only while the phone is on the same network as the computer.
- **The computer that answered is not the one whose QR code you scanned** means the address led to a different machine on the phone's current network. Nothing was saved. Check which network the phone is on and scan a new code.
- The browser stores a pairing for the exact address it was made at. If the computer's local address changes, or you switch between the Tailscale address and a local one, pair again at the new address. To pair at the local one while an HTTPS address is set, use **Add device over local network**.
- After a change between Wi-Fi and mobile data, the page reconnects by itself.
