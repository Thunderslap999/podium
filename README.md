<div align="center">

<img src="build/icon.png" width="128" alt="Podium icon">

# Podium

**A Mac app for presenting, rehearsing and recording HTML slide decks.**

[![Build](https://github.com/Thunderslap999/podium/actions/workflows/build.yml/badge.svg)](https://github.com/Thunderslap999/podium/actions/workflows/build.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-56b88c)](LICENSE)
![Platform: macOS](https://img.shields.io/badge/platform-macOS-1b352e)

</div>

Podium plays your deck in Chromium, the engine behind Chrome, so animations, fonts and scripts work as they do in the browser. You get a presenter view with your script, and a clean video of your talk without screen recording.

![Podium recording a deck: current slide with laser pointer, next slide, script and timer](docs/screenshots/presenter.png)

<details>
<summary>Home screen</summary>

![Podium home screen with a deck preview and its slide list](docs/screenshots/home.png)

</details>

## Install on your Mac (one time)

1. Install **Node.js LTS** from https://nodejs.org (it's a normal installer).
2. Open **Terminal**, then run:
   ```bash
   git clone https://github.com/Thunderslap999/podium.git
   cd podium
   bash build-mac.sh
   ```
3. Podium is now in **Applications**.

To update later, run `git pull` and then `bash build-mac.sh` again.

The script signs the app on your Mac, so macOS opens it without warning you.

## Open a deck

You can open a deck in any of these ways:
- Drop a `.html` file onto the Podium window.
- Click **Open Presentation…** or press **⌘O**.
- Right-click the `.html` file in Finder and choose **Open With → Podium**. Podium doesn't take over `.html` files from your browser.

## Three modes

| Mode | What happens |
|---|---|
| **Play** (⌥⌘P) | Slides go full screen. The presenter view goes on your laptop when a second display is connected. With only one screen, press **X** to switch between slides and presenter view. |
| **Rehearse** (⌥⌘R) | Presenter view with a timer. Nobody sees anything. |
| **Record** (⇧⌘R) | Presenter view for you. The video is a clean 1080p, 1440p or 4K recording of the slides plus your voice, saved as MP4 to `Movies/Podium`. |

**How recording works:** Podium renders a hidden copy of the deck at the exact video resolution. It does not grab the screen, so the video is pixel-sharp and doesn't show the app.
- The video is encoded with the Mac's hardware H.264 encoder.
- Your narration is recorded at 48 kHz and saved as AAC audio.
- Laser pointer, pen ink and black/white screens all appear in the video.

## Presenter view

- Shows the current slide (live, with animations), the next slide, the clock, and a timer counting up or down to your time limit.
- Shows your script with adjustable text size and auto-scroll.
- **Edit the script** with the pencil button. Your edits are saved in `yourdeck.html.notes.json` next to the deck. The HTML file is never changed.
- **Where the script comes from:** Podium uses the first of these it finds in the deck: `window.deckScript` (an array of HTML strings, one per slide), `<aside class="notes">` inside a slide, or a `data-notes="…"` attribute.

## Keyboard

| Action | Keys |
|---|---|
| Next / previous | → Space / ← |
| First / last | Home / End |
| Go to slide | type a number, then Enter |
| Slide navigator | G |
| Black / white screen | B / W |
| Laser pointer / pen / clear | L / I / E |
| Script: scroll, auto-scroll, speed, size | ↑ ↓, A, [ ], + − |
| Reset timer | R |
| Switch displays | X |
| Start/stop recording, pause | ⇧R, ⇧P |
| End show | Esc |
| All shortcuts | ? |

## Which decks work

- **Full support:** decks with `.slide` elements that get an `active` / `present` / `current` class, and reveal.js decks. You get the slide count, titles, next-slide preview, jump-to-slide and script.
- **Scrolling pages with sections:** you get slide-by-slide navigation.
- **Anything else:** plays full screen, and arrow keys are passed through to the page.

## Settings (on the home screen, Settings tab)

- Which display shows the slides.
- Time limit, auto-advance and loop.
- Recording resolution and frame rate, microphone, and save folder.
- Slide shape, which places the laser pointer and pen accurately.
- Hiding the deck's own on-screen buttons. The CSS selector list is editable.

## Development

```bash
npm install
npm start -- examples/demo.html
```

| Command | What it does |
|---|---|
| `npm run check` | Checks every script for syntax errors |
| `npm run test:smoke` | Opens the demo deck, records a few seconds without the microphone, and checks the saved video |
| `npm test` | Runs both |
| `npm run build:mac` | Builds `Podium.app` into `dist/` (on a Mac) |

The smoke test opens full-screen windows for about 20 seconds.

### How it is organised

| Path | Contents |
|---|---|
| `src/main.js` | Windows, displays, settings, menus, and keeping every view on the same slide |
| `src/deck-preload.js` | Runs inside the deck: finds slides and scripts, moves between slides, draws the laser and pen |
| `src/recorder.js` | Renders the hidden copy of the deck and encodes it with ffmpeg |
| `src/ui-preload.js` | The limited bridge between the interface and the main process |
| `ui/` | Home screen and presenter view |
| `examples/demo.html` | Small deck for trying the app |
| `scripts/smoke-test.js` | End-to-end test |

See [CONTRIBUTING.md](CONTRIBUTING.md) to propose a change and [CHANGELOG.md](CHANGELOG.md) for the version history.

## License

Podium is released under the [MIT License](LICENSE), © 2026 Md Mahedi Hassan.

It uses an ffmpeg binary from [ffmpeg-static](https://github.com/eugeneware/ffmpeg-static), which is licensed separately under GPL-3.0-or-later. The binary is downloaded when you install the dependencies and is not part of this repository.
