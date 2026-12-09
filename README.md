# Wavedrift

Wavedrift is a Windows player for the music and video you keep on disk. Studio is where I browse a large music library, build playlists and tune my headphones. Cinema gives downloaded videos and recordings a library of their own.

[Download the Windows x64 installer](https://github.com/Kanso-Soft/Wavedrift-Desktop/releases/latest). Setup includes FFmpeg and FFprobe and adds separate shortcuts for Studio and Cinema.

## Studio

On my own large library, fast scrolling feels noticeably smoother than it does in AIMP or foobar2000. The track table and cover grids render only what's near the viewport. Studio preloads nearby artwork thumbnails without loading the full-size cover for every album in the list.

You can turn the lower half of the window into a browser that suits your collection. Put Album Artist in one column, Album in the next and Track in the last. Picking an artist narrows the albums to its right. Swap in Folder, Genre or Year when those are better ways to find something. Add and resize the columns independently, mix cover grids with text lists, or expand one column when you need more room. The track table above has its own resizable, reorderable columns.

![Wavedrift Studio showing the track table, cover columns, waveform and spectrum](docs/screenshots/studio.png)

The waveform is also a seek bar. The live spectrum can show the signal before or after DSP, which makes it easier to see what an EQ adjustment is doing while a track plays. Studio preloads the next track for gapless transitions and offers shared and exclusive WASAPI output.

## AutoEq and DSP

Search AutoEq by headphone model and choose a measurement when there are several. You can inspect the preamp and filter bands, apply the profile to the parametric or graphic EQ, or copy an Equalizer APO configuration. The measurement source stays visible.

![Wavedrift AutoEq dialog showing a selected measurement, preamp and filter bands](docs/screenshots/autoeq.png)

Build a chain with EQ, convolution, crossfeed, a limiter or ReplayGain. Save the chain as a preset and route effects to specific outputs, so your headphone correction stays off your speakers. Studio also hosts 64-bit VST2 effects. It scans standard or custom plug-in folders, opens the plug-in's own editor and saves its settings with the chain. A plug-in packaged as VST3 needs to expose a VST2 entry point to load in this host.

## Cinema

Point Cinema at your video folders and browse frame thumbnails in a resizable gallery. Group clips by folder, sort by date or duration, or collect clips from different folders in a playlist. The Unfinished view takes you back to videos you started, with the last position saved for each file.

![Wavedrift Cinema showing a video library with frame thumbnails](docs/screenshots/cinema.png)

Cinema supports embedded subtitles and external SRT or WebVTT files, with a timing adjustment for subtitles that drift. It uses FFmpeg to remux or transcode local video when direct playback needs a fallback. Once you set Windows file associations, opening a supported file sends music to Studio and video to Cinema.

## Library and file tools

Studio watches selected folders for changes, edits music tags and cover art, and imports or exports M3U playlists. It can scan ReplayGain in the background. The audio and video converters use the FFmpeg tools that ship with the player.

## Build on Windows

Install Rust, MSVC Build Tools, Node.js and the Tauri 2 Cargo CLI. Build the installer with this command.

```powershell
npm ci
cargo tauri build --bundles nsis
```

The build fetches and verifies pinned FFmpeg tools when they are missing. Windows setup starts Microsoft's embedded WebView2 bootstrapper if the runtime is missing.

## License

Copyright (c) 2026 Kanso-Soft. Wavedrift is distributed under its [Freeware & Source-Available EULA](LICENSE). The bundled FFmpeg executables use GPL-3.0-or-later. See [third-party notices and corresponding source](src-tauri/resources/THIRD_PARTY_NOTICES.txt).
