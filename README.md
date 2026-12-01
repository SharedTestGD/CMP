# CMP (Coy's Music Player) — terminal-style YouTube Music player

A desktop music player in the style of a glowing CRT terminal. It plays anything on YouTube Music, and has an optional always-on-top on-screen bar with a spinning dot-matrix vinyl and a visualizer.

## ⬇ [Download CMP for Windows](https://github.com/SharedTestGD/CMP/releases/latest/download/CMP-windows-x64.zip)

Unzip it and run **`CMP.exe`**. That's the app.

> **Don't use the green "Code" button or the "Source code" downloads.** Those are the program's source code for developers, not the app, and won't run on their own.

## Download and run (Windows 10/11, 64-bit)

1. Download **`CMP-windows-x64.zip`** ([direct link](https://github.com/SharedTestGD/CMP/releases/latest/download/CMP-windows-x64.zip), or from the [latest release](../../releases/latest)) and unzip it anywhere.
2. Run **`CMP.exe`** inside the unzipped folder. The whole folder is the app: keep the exe next to its files. You can pin the exe to the taskbar.
3. The first time, Windows may say **"Windows protected your PC"** because the app isn't code-signed. Click **More info → Run anyway**.
4. **Install yt-dlp once.** YouTube blocks simple stream requests, so CMP uses
   [yt-dlp](https://github.com/yt-dlp/yt-dlp) to get the audio. CMP shows this when you first play a song. In PowerShell:

   ```powershell
   winget install yt-dlp.yt-dlp
   ```

   (or `py -m pip install -U yt-dlp`). Nothing else is needed; Node.js is **not** required. If songs ever stop playing,
   YouTube probably changed something: update yt-dlp with `winget upgrade yt-dlp.yt-dlp`.

A brand-new song takes about 8–13 seconds to start; songs CMP has prepared ahead (the next in the queue, top search results, ones you hover) start almost instantly.

## Build from source

Needs [Node.js](https://nodejs.org) 20+.

```powershell
npm install
npm start          # run from source
npm run package    # build release\CMP-win32-x64\CMP.exe
```

## Features
- **YouTube Music backend**: search (songs/videos), suggestions, autoplay of similar tracks ("up next"), queue, shuffle, repeat.
- **Playlists** (PLAYLISTS tab): named playlists in your own order. Press **+** next to any song in search results or the queue to add it to a playlist, start a new one, or queue it. Reorder by dragging or with the arrows. Saved to `%APPDATA%\CMP\playlists.json`, and "reset all settings" leaves them alone.
- **Lyrics**: time-synced lyrics from lrclib.net (click a line to jump), falling back to YouTube Music's lyrics.
- **Visualizers** (11 styles): mirror bars, glow bars, stacked spectrum, dot matrix, needles, silk strands, harmonic hills, liquid blob, mountains, contour rings, oscilloscope. 8 palettes, or your own custom palette.
- **On-screen bar** (OVERLAY tab): spinning vinyl, song name, and its own visualizer style and colors. It is **click-through by default**, so nothing you click lands on it. Unlock it to drag it around. Size it with the XS–XL presets or the sliders, and save named positions and sizes (separately) to switch between setups with one click.
- **Vinyl** (VINYL tab): style the dot-matrix record. Pick the pattern (album art, grooves, plain), dot density, hole, label and rim sizes, and spin speed and direction. Set the color and brightness of each area, add rings (lighter, darker or gaps) and wedge-shaped breaks, then save the result as a named preset. "Default Vinyl" (solid) and "Original Vinyl" (with the chipped wedge) are always available. You can also grab the big vinyl and throw it.
- **Themes**: each built-in theme (ICE, AMBER, MATRIX, SYNTHWAVE, BLOOD, MONO) switches to a matching vinyl in its colors. Save your own colors as a named theme under SETTINGS → theme, optionally with a vinyl (the current one or any vinyl preset), so picking the theme brings that vinyl too.
- **Colors**: theme presets plus pickers for background, text, accent/glow, dim text, borders, glow strength, scanlines, and visualizer and overlay colors. The title text can be changed too.
- **No tray / background process**: closing the window quits CMP completely, including the overlay, the local stream server and the hotkeys.

## Keys
| Key | Action |
|---|---|
| Space | play / pause |
| ← / → | seek 5 s |
| ↑ / ↓ | volume |
| n / p | next / previous |
| / or Ctrl+F | focus search |
| Media keys | play/pause, next, previous (via Windows media controls) |
| Ctrl+Alt+P / Ctrl+Alt+→ / Ctrl+Alt+← | global play/pause, next, previous |
| Ctrl+Alt+O | show / hide the on-screen bar |
| Ctrl+Alt+E | unlock / lock the on-screen bar for moving |

Settings are saved to `%APPDATA%\CMP\settings.json`.

## Typing values, loud volume and bar looks

- Click the number next to any slider to type an exact value (Enter applies, Esc cancels). Percent values are typed as a percent and stay inside the slider's range.
- Click the volume % to type a volume. The bar, scroll wheel and arrow keys stop at 100%, but a typed volume can go higher. Anything above 150% shows a warning whose "are you sure?" button must be clicked twice, and CMP starts back at 100% the next time it opens.
- OVERLAY → saved looks: save the on-screen bar's colors and content (layout, song name, vinyl on/off, visualizer, palette) under a name. When saving a theme in SETTINGS you can choose a bar look to go with it, just like a vinyl.

## Name

CMP stands for Coy's Music Player. It used to be called Soniq; on first launch CMP copies saved data over from `%APPDATA%\soniq` and leaves that folder as a backup.

## License and disclaimer

CMP is free and open source under the [MIT License](LICENSE): use it, share it, change it.

CMP is an independent hobby project. It is not affiliated with, endorsed by or connected to YouTube or Google. It streams audio that is publicly available on YouTube Music and does not host any music. Using third-party clients may go against YouTube's Terms of Service; you are responsible for how you use it. The Windows build includes Electron and Chromium, whose licenses are in `LICENSE` and `LICENSES.chromium.html` inside the release folder.
