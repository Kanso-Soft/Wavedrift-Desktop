# Wavedrift

Wavedrift is a Windows player for local music and video. Studio brings the track list, album filters, waveform, and spectrum together. Cinema has its own video library, with thumbnail previews and a filter for unfinished videos.

[Download the Windows x64 installer](https://github.com/Kanso-Soft/Wavedrift-Desktop/releases/latest). The same setup installs Wavedrift, FFmpeg and FFprobe, and creates separate Studio and Cinema shortcuts.

## Studio

![Wavedrift Studio showing the library, waveform and post-DSP spectrum](docs/screenshots/studio.png)

Filter a music library by album, artist, or track without leaving the playback screen. Right-click an album to show one of its tracks in File Explorer. The track list renders the rows around the current view, even when the library is large. You can see the waveform as you seek and check the spectrum after EQ or convolution. The audio engine supports WASAPI output.

## Cinema

![Wavedrift Cinema showing a video library with thumbnail previews](docs/screenshots/cinema.png)

Browse local videos by thumbnail, sort by date or duration, and pick up unfinished playback from the library. With file associations configured, Wavedrift opens audio in Studio and supported videos in Cinema. Each mode also has its own shortcut.

## AutoEq

![Wavedrift AutoEq dialog showing a selected measurement, preamp and filter bands](docs/screenshots/autoeq.png)

Pick a headphone measurement, inspect the filters and preamp, then apply the profile to the player's parametric EQ or copy its Equalizer APO configuration. Measurements retain their source attribution.

## Build on Windows

Install Rust, MSVC Build Tools, Node.js and the Tauri 2 Cargo CLI. Build the installer with:

```powershell
npm ci
cargo tauri build --bundles nsis
```

The build fetches and verifies pinned FFmpeg tools when they are missing. Windows setup starts Microsoft's embedded WebView2 bootstrapper if the runtime is missing.

## License

Copyright (c) 2026 Kanso-Soft. Wavedrift is distributed under its [Freeware & Source-Available EULA](LICENSE). The bundled FFmpeg executables use GPL-3.0-or-later. See [third-party notices and corresponding source](src-tauri/resources/THIRD_PARTY_NOTICES.txt).
