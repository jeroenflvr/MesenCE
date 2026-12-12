# Mesen NES core for WebAssembly

A WebAssembly build of Mesen's NES/Famicom emulation core, packaged so it can be dropped into any web page, web app, web worker or Node.js project.

- **Self-contained**: a handful of static files, no dependencies, no server-side requirements.
- **Works anywhere**: single-threaded, so it needs none of the special HTTP headers (COOP/COEP) that threaded WebAssembly requires.
- **Same emulation as the desktop version**: it is compiled from the same source code, including all the mappers, the game database, FDS, VS System, NSF playback, HD packs, video filters, save states, rewind, run-ahead and cheats.
- **Two levels of API**:
  - `MesenNesPlayer`: a ready-made player. Give it a `<canvas>` and a game, and it handles drawing, sound, timing, keyboard, gamepads and battery saves.
  - `MesenNes`: the emulator alone. You call `runFrame()` and get pixels and audio samples back. Use it for custom front ends, workers, Node.js, automated tests, etc.

What is *not* included: the other systems Mesen emulates (SNES, Game Boy, etc.), the debugger and Lua scripting, netplay, movie and video recording, and the on-screen display (messages are given to your code instead).

## Contents

- [Quick start](#quick-start)
- [Adding it to a project](#adding-it-to-a-project)
- [Using the emulator directly](#using-the-emulator-directly)
- [Player reference](#player-reference)
- [Emulator reference](#emulator-reference)
- [Options](#options)
- [Saves, firmware and HD packs](#saves-firmware-and-hd-packs)
- [Hosting requirements](#hosting-requirements)
- [Building](#building)
- [Testing](#testing)
- [How the build differs from the desktop version](#how-the-build-differs-from-the-desktop-version)
- [C API](#c-api)
- [License](#license)

## Quick start

Build the `dist` folder (see [Building](#building)), copy it next to your page, and:

```html
<canvas id="screen" style="width: 512px"></canvas>
<button id="play">Play</button>

<script type="module">
	import { MesenNesPlayer } from './dist/mesen-nes-player.js';

	const player = await MesenNesPlayer.create({ canvas: document.getElementById('screen') });

	document.getElementById('play').addEventListener('click', async () => {
		await player.loadRom('games/my-game.nes');
		player.start();
	});
</script>
```

That is a complete, playable page: arrow keys, `X` (A), `Z` (B), `Enter` (Start), right `Shift` (Select), and any connected gamepad.

Start the game from a click or key press, as above: browsers only allow sound to play after the user has interacted with the page.

A more complete example (file picker, drag and drop, save states, speed, video filters, persistent saves) is in [example/index.html](example/index.html). To try it:

```sh
cd Wasm
python3 -m http.server 8000
# then open http://localhost:8000/example/
```

## Adding it to a project

The `dist` folder contains everything:

| File | Purpose |
| --- | --- |
| `mesen-nes-player.js` | The player (`MesenNesPlayer`). Also re-exports everything from `mesen-nes.js`. |
| `mesen-nes.js` | The emulator API (`createMesenNes`, `MesenNes`). |
| `mesen-nes-core.js`, `mesen-nes-core.wasm` | The compiled core and its loader. |
| `mesen-nes-audio-worklet.js` | Audio output, loaded by the player. |
| `*.d.ts` | TypeScript declarations. |

All files are ES modules and must stay in the same folder (or see `wasmUrl` / `audioWorkletUrl` below).

**Static site**: copy `dist` anywhere on your site and import `mesen-nes-player.js` with a relative or absolute URL.

**npm / bundlers**: the `Wasm` folder is an npm package. Build it, then install it from its folder (or from the tarball produced by `npm pack`):

```sh
npm install /path/to/MesenCE/Wasm
```

```js
import { MesenNesPlayer } from 'mesen-nes-wasm/player';   // browser player
import { createMesenNes } from 'mesen-nes-wasm';           // emulator only
```

The `.wasm` and the audio worklet are located with `new URL('...', import.meta.url)`, which Vite, webpack 5, Rollup and esbuild handle on their own. If your setup doesn't, host these two files yourself and pass their URLs:

```js
const player = await MesenNesPlayer.create({
	canvas,
	wasmUrl: '/assets/mesen-nes-core.wasm',
	audioWorkletUrl: '/assets/mesen-nes-audio-worklet.js'
});
```

## Using the emulator directly

`MesenNes` has no dependency on the DOM. This is a complete Node.js program:

```js
import { readFileSync } from 'node:fs';
import { createMesenNes, Button } from './dist/mesen-nes.js';

const emu = await createMesenNes();
emu.loadRom(readFileSync('game.nes'), 'game.nes');

for(let i = 0; i < 600; i++) {
	emu.setController(0, i > 300 ? Button.Start : 0);
	emu.runFrame();

	const pixels = emu.getFrame();   // Uint8ClampedArray, RGBA, frameWidth x frameHeight
	const audio = emu.getAudio();    // Int16Array, interleaved stereo, at emu.sampleRate
}

const state = emu.saveState();      // Uint8Array
emu.loadState(state);
emu.destroy();
```

Things to know when writing your own front end:

- **You drive the timing.** Nothing runs between calls. Call `runFrame()` `emu.fps` times per second (60.0988 for NTSC games, 50.007 for PAL).
- **`getFrame()` and `getAudio()` return views on the emulator's memory**, not copies. They are valid until the next call to the API. Copy them (`.slice()`) if you need to keep them.
- **The picture's size can change** (video filters, HD packs, overscan). Read `frameWidth` / `frameHeight` after each frame.
- **Audio/video sync**: if you play the audio through a queue, call `setAudioQueueMs(ms)` before each frame with the amount of audio waiting to be played. The core then adjusts its output rate by a fraction of a percent to keep the queue near the `audioLatency` option, which absorbs the difference between the console's frame rate and your display and sound card clocks.
- **Web workers**: the same code works in a worker. Post the frames to the main thread, or draw them to an `OffscreenCanvas`.

## Player reference

```js
import { MesenNesPlayer, createIndexedDbStorage, defaultKeyboardMap, Button } from './dist/mesen-nes-player.js';

const player = await MesenNesPlayer.create(options);
```

### Options

| Option | Default | Description |
| --- | --- | --- |
| `canvas` | (required) | The `<canvas>` to draw on. Its `width`/`height` are set to the emulator's picture size: set its displayed size with CSS. |
| `keyboard` | `defaultKeyboardMap` | Keyboard mapping, one object per controller: `[{ up: 'KeyW', a: ['KeyK', 'Space'], ... }, { ... }]`. Values are [`KeyboardEvent.code`](https://developer.mozilla.org/docs/Web/API/KeyboardEvent/code) names. Buttons: `up`, `down`, `left`, `right`, `a`, `b`, `select`, `start`, `turboA`, `turboB`, `microphone`. `false` disables the keyboard. |
| `keyboardTarget` | `window` | Element that receives the keyboard events. |
| `gamepad` | `true` | Use connected gamepads (1st gamepad is controller 1, etc.). |
| `audio` | `true` | `false` disables sound output. |
| `volume` | `1` | Volume, from 0 to 1. |
| `muted` | `false` | |
| `audioLatency` | `60` | Amount of audio that is buffered, in milliseconds. Lower values react faster but can crackle. |
| `smoothing` | `false` | Smooth the picture when it is scaled, instead of sharp pixels. |
| `applyAspectRatio` | `true` | Set the canvas' CSS `aspect-ratio` to the emulator's. |
| `saveStorage` | none | Where battery saves are kept between visits, e.g. `createIndexedDbStorage()`. See [Saves](#battery-saves). |
| `onMessage` | none | `(text) => void`, called with the core's messages ("Game loaded", errors, etc.). |
| `onFrame` | none | `(player) => void`, called after each screen refresh in which the emulation ran. |
| `options` | none | Initial [emulator options](#options-1), e.g. `{ removeSpriteLimit: true }`. |
| `wasmUrl`, `wasmBinary` | | Where to load `mesen-nes-core.wasm` from (URL), or its content. |
| `audioWorkletUrl` | | URL of `mesen-nes-audio-worklet.js`. |

### Methods and properties

| Member | Description |
| --- | --- |
| `await loadRom(source, fileName?, options?)` | Loads a game. `source` is a URL, a `File`/`Blob`, an `ArrayBuffer` or a `Uint8Array`. Pass `fileName` when it can't be found from the source: its extension tells the type of file. `options`: `{ patch, saveFiles }`. Returns the game's [info](#rom-info). Throws a `MesenError` on failure. |
| `start()` | Starts or resumes the emulation. |
| `pause()` | Pauses the emulation. |
| `await stop()` | Pauses and unloads the game. |
| `running` | `true` between `start()` and `pause()`/`stop()`. |
| `speed` | `1` is normal speed, `2` twice as fast, `0.5` half speed. |
| `volume`, `muted` | Sound volume (0 to 1) and mute. |
| `setKeyboardMap(maps)` | Changes the keyboard mapping. |
| `setButtons(port, buttons)` | Holds buttons in addition to the keyboard/gamepads, for on-screen touch controls. `buttons` is a combination of `Button` values. |
| `await flushSaves()` | Writes the battery saves to the `saveStorage` now. |
| `core` | The underlying `MesenNes`: use it for reset, save states, options, cheats, etc. |
| `destroy()` | Stops everything and releases the emulator. |

The player runs one emulated frame per screen refresh when the screen's refresh rate matches the game's (smooth scrolling on 60 Hz screens), and otherwise runs frames based on elapsed time. It pauses by itself while its tab is hidden.

The Zapper (light gun) is handled automatically for the games known to use it: aim with the mouse or a finger on the canvas, press to fire.

## Emulator reference

```js
import { createMesenNes, Button, Region, VideoFilter, AspectRatio, MesenError } from './dist/mesen-nes.js';

const emu = await createMesenNes({ wasmUrl, wasmBinary, onMessage, options });
```

Every call to `createMesenNes()` creates an independent emulator.

| Member | Description |
| --- | --- |
| **Game** | |
| `loadRom(data, fileName?, { patch }?)` | Loads a game from a `Uint8Array`/`ArrayBuffer`. Supported: `.nes`, `.fds`, `.unf`/`.unif`, `.nsf`, `.nsfe`, `.studybox`, `.qd`, and `.zip`/`.7z` archives that contain one of these. `patch` is an optional IPS/UPS/BPS patch. Returns the game's [info](#rom-info). Throws a `MesenError` on failure, after which no game is loaded. |
| `stop()` | Unloads the game. |
| `isRunning` | `true` when a game is loaded. |
| `romInfo` | [Info](#rom-info) on the current game (reflects the current options, e.g. `region`), or `null`. |
| `reset()`, `powerCycle()` | Reset button / power button. Applied on the next frame. |
| **Emulation** | |
| `runFrame()` | Runs one frame. Returns `false` if nothing ran (no game, or paused). |
| `paused` | When `true`, `runFrame()` does nothing. |
| `fps` | Frames per second of the current game. |
| `frameCount` | Frames emulated since power on. |
| **Video** | |
| `getFrame()` | Last frame, as RGBA bytes (a view, see above). |
| `frameWidth`, `frameHeight` | Size of the picture. |
| `frameId` | Changes whenever the picture changes: use it to skip redrawing identical frames. |
| `aspectRatio` | Width/height ratio the picture should be displayed with. |
| **Audio** | |
| `getAudio()` | Audio of the last frame: interleaved 16-bit stereo samples (a view, see above). |
| `sampleRate` | Sample rate of the audio (default 48000). Set it to your output's rate. |
| `setAudioQueueMs(ms)` | See [audio/video sync](#using-the-emulator-directly). A negative value turns it off. |
| **Input** | |
| `setController(port, buttons)` | Buttons held on controller `port` (0 to 3). `buttons` is a combination of `Button.A`, `B`, `Select`, `Start`, `Up`, `Down`, `Left`, `Right`, `TurboA`, `TurboB`, `Microphone`. Controllers 3 and 4 are available in the games that support a 4-player adapter. |
| `setZapper(x, y, trigger)` | Light gun position, from 0 to 1 (negative when pointing away from the screen), and trigger. |
| `fdsSwitchDiskSide()`, `fdsEjectDisk()`, `fdsInsertDisk(side)`, `fdsInsertNextDisk()` | Famicom Disk System disk handling. |
| `vsInsertCoin(slot)`, `vsSetServiceButton(pressed, index)` | VS System coin slots and service button. |
| `inputBarcode(digits)` | Barcode readers (Datach, Barcode Battler). |
| **Save states and rewind** | |
| `saveState()` | Returns a snapshot (`Uint8Array`), or `null` if no game is loaded. |
| `loadState(data)` | Restores a snapshot. Returns `false` if it is not valid for the current game. |
| `rewinding` | While `true`, `runFrame()` plays the game backwards. Needs the `rewindBufferSize` option. |
| **Cheats** | |
| `addCheat(code)` | Game Genie (`"SXIOPO"`), Pro Action Rocky (`"74C9E5D3"`) or `"address:value"` / `"address:value:compare"` in hexadecimal (`"00F5:09"`). Returns `false` if the code is not valid. Cheats are cleared when a game is loaded. |
| `clearCheats()` | |
| **Music files** | |
| `getAudioTrackInfo()` | For `.nsf`/`.nsfe` files: `{ gameTitle, songTitle, artist, comment, position, length, trackNumber, trackCount }`. `null` otherwise. |
| `selectAudioTrack(index)` | Plays a track (0-based). |
| **Options** | |
| `setOption(name, value)`, `setOptions({...})`, `getOption(name)`, `getOptions()` | See [Options](#options-1). |
| `setPalette(colors)` | 64 colors (`0xRRGGBB`), or 512 to also define the colors for each color emphasis combination. |
| **Files** | |
| `getSaveFiles()`, `setSaveFiles(files)` | See [Saves](#battery-saves). |
| `setFirmware(fileName, data)` | See [Firmware](#firmware). |
| `writeFile(path, data)`, `readFile(path)`, `deleteFile(path)`, `listFiles(folder)` | Access to the core's in-memory files (`Saves/`, `Firmware/`, `HdPacks/`). |
| **Misc** | |
| `onMessage` | `(text) => void`, called with the core's messages. |
| `getLog()` | The core's log: details on the loaded game, warnings. Useful when a game misbehaves. |
| `version` | Version of the Mesen core. |
| `destroy()` | Releases the emulator. |

### ROM info

```js
{
	name: 'game.nes', format: 'iNes', system: 'NesNtsc', region: 'NTSC', fps: 60.0988,
	mapper: 4, subMapper: 0, crc32: '...', sha1: '...',
	hasBattery: true, inDatabase: true, isMusicFile: false, fdsSideCount: 0,
	port1: 'NesController', port2: 'NesZapper', expansionPort: 'None'
}
```

### Errors

Failures throw a `MesenError`. Its `messages` property contains what the core reported. When a game needs a firmware file that was not provided, `missingFirmware` is `{ fileName, size }`.

## Options

Options are numbers; booleans are also accepted. `emu.getOptions()` returns all of them with their current value. Most take effect right away; those marked (*) are read when a game is loaded or power cycled.

```js
emu.setOptions({ removeSpriteLimit: true, videoFilter: VideoFilter.NtscBlargg, overscanTop: 8, overscanBottom: 8 });
```

**General**

| Option | Default | Description |
| --- | --- | --- |
| `region` | `0` | `Region.Auto` (0), `Ntsc` (1), `Pal` (2), `Dendy` (3). |
| `consoleType` | `0` | 0: NES (NES-001), 1: NES (NES-101), 2: Famicom (HVC-001), 3: AV Famicom (HVC-101). |
| `ramPowerOnState` (*) | `1` | Content of the RAM at power on. 0: random, 1: all 0s, 2: all 1s. |
| `randomizeMapperPowerOnState`, `randomizeCpuPpuAlignment` (*) | `0` | Randomize other parts of the power-on state, like real hardware. |
| `disableGameDatabase` (*) | `0` | Don't use the game database to fix incorrect file headers. |
| `autoConfigureInput` (*) | `1` | Connect the input devices each game needs (Zapper, 4-player adapters...). |
| `allowInvalidInput` | `0` | Allow up+down and left+right to be pressed at the same time. |
| `lightDetectionRadius` | `0` | Zapper tolerance, 0 to 3. |
| `enableHdPacks` (*) | `1` | Load [HD packs](#hd-packs). |
| `fdsAutoLoadDisk` (*) | `1` | FDS: insert side A of disk 1 when the game starts. |
| `fdsAutoInsertDisk` | `0` | FDS: switch disks automatically when the game asks for another one. |
| `disableFlashSaves`, `disableGameGenieBusConflicts` | `0` | |

**Emulation**

| Option | Default | Description |
| --- | --- | --- |
| `runAheadFrames` | `0` | Reduces input lag by this many frames (0 to 10). Each one costs an extra emulated frame per displayed frame. |
| `rewindBufferSize` | `0` | Memory used to keep the rewind history, in MB. 0 disables rewinding. The history starts when this is set. |
| `emulationSpeed` | `100` | In percent. Only tells the core how fast *you* are running it, so that it can adapt the sound (the player sets it from `player.speed`). |
| `ppuExtraScanlinesBeforeNmi`, `ppuExtraScanlinesAfterNmi` | `0` | Overclocking: extra scanlines of CPU time per frame. |
| `enableOamDecay`, `enablePpuOamRowCorruption`, `enablePpuSpriteEvalBug`, `disableOamAddrBug`, `disablePaletteRead`, `disablePpu2004Reads`, `enablePpu2000ScrollGlitch`, `enablePpu2006ScrollGlitch`, `restrictPpuAccessOnFirstFrame`, `enableDmcSampleDuplicationGlitch`, `disablePpuReset` | `0` | Hardware quirks, as in the desktop version's settings. |

**Video**

| Option | Default | Description |
| --- | --- | --- |
| `videoFilter` | `0` | A `VideoFilter` value: `None`, `NtscBlargg`, `NtscBisqwit`, `xBRZ2x`...`xBRZ6x`, `HQ2x`...`HQ4x`, `Scale2x`...`Scale4x`, `_2xSai`, `Super2xSai`, `SuperEagle`, `Prescale2x`...`Prescale10x`. Filters change the size of the picture. |
| `aspectRatio` | `0` | An `AspectRatio` value: `NoStretching`, `Auto`, `Ntsc`, `Pal`, `Standard` (4:3), `Widescreen` (16:9), `Custom`. Changes the `aspectRatio` property, not the pixels. |
| `customAspectRatio` | `1` | Ratio used by `AspectRatio.Custom`. |
| `screenRotation` | `0` | 0, 90, 180 or 270. |
| `integerFpsMode` | `0` | Run NTSC games at exactly 60 fps instead of 60.1. |
| `brightness`, `contrast`, `hue`, `saturation` | `0` | -100 to 100. |
| `scanlineIntensity` | `0` | 0 to 100. |
| `ntscArtifacts`, `ntscBleed`, `ntscFringing`, `ntscGamma`, `ntscResolution`, `ntscSharpness`, `ntscMergeFields` | `0` | Settings of the `NtscBlargg` filter (-100 to 100). |
| `ntscScale`, `ntscYFilterLength`, `ntscIFilterLength`, `ntscQFilterLength` | `0`, `0`, `50`, `50` | Settings of the `NtscBisqwit` filter. `ntscScale`: 0 (2x), 1 (4x), 2 (8x). |
| `removeSpriteLimit`, `adaptiveSpriteLimit` | `0` | Remove the 8 sprites per line limit (less flickering). |
| `disableSprites`, `disableBackground`, `forceBackgroundFirstColumn`, `forceSpritesFirstColumn` | `0` | |
| `enablePalBorders`, `useCustomVsPalette` | `0` | |
| `overscanLeft`, `overscanRight`, `overscanTop`, `overscanBottom` | `0` | Pixels to crop on each side (NTSC games). |
| `palOverscanLeft`, `palOverscanRight`, `palOverscanTop`, `palOverscanBottom` | `0` | Same, for PAL/Dendy games. |

**Audio**

| Option | Default | Description |
| --- | --- | --- |
| `enableAudio` | `1` | |
| `sampleRate` | `48000` | |
| `masterVolume` | `100` | 0 to 100. |
| `audioLatency` | `60` | Queue size (in ms) the core aims for when `setAudioQueueMs()` is used. |
| `disableDynamicSampleRate` | `0` | Ignore `setAudioQueueMs()`. |
| `volumeSquare1`, `volumeSquare2`, `volumeTriangle`, `volumeNoise`, `volumeDmc`, `volumeFds`, `volumeMmc5`, `volumeVrc6`, `volumeVrc7`, `volumeNamco163`, `volumeSunsoft5b`, `volumeEpsm` | `100` | Volume of each sound channel, 0 to 100. |
| `panningSquare1`, ... `panningSunsoft5b` | `0` | Stereo position of each channel, -100 (left) to 100 (right). |
| `reduceDmcPopping`, `silenceTriangleHighFreq`, `swapDutyCycles`, `disableNoiseModeFlag`, `reverseDpcmBitOrder` | `0` | |
| `stereoFilter` | `0` | 0: none, 1: delay, 2: panning, 3: comb filter. Settings: `stereoDelay`, `stereoPanningAngle`, `stereoCombFilterDelay`, `stereoCombFilterStrength`. |
| `reverbEnabled`, `reverbStrength`, `reverbDelay` | `0`, `5`, `10` | |
| `crossFeedEnabled`, `crossFeedRatio` | `0` | |

## Saves, firmware and HD packs

The core keeps its files in memory, in three folders: `Saves/`, `Firmware/` and `HdPacks/`. Nothing is written to the user's device unless your code (or the player's `saveStorage`) does it.

### Battery saves

Games with battery-backed memory (and FDS games, which write to their disks) produce save files, named after the game's file name.

With the player, pass a storage and it is all automatic (saved every 10 seconds when changed, when the page is hidden, and when the game is paused, stopped or replaced):

```js
const player = await MesenNesPlayer.create({ canvas, saveStorage: createIndexedDbStorage() });
```

`saveStorage` can be any object with `async load(key)` and `async save(key, files)`, for example to store saves on your server. `key` is the game's file name without its extension, `files` is an object: `{ 'Game.sav': Uint8Array }`.

With the emulator alone:

```js
emu.setSaveFiles(previouslyStoredFiles);   // before loadRom()
emu.loadRom(data, 'Game.nes');
// ...
const files = emu.getSaveFiles();          // { 'Game.sav': Uint8Array } - store it somewhere
```

### Firmware

Famicom Disk System games need the FDS BIOS (`disksys.rom`, 8192 bytes), and Study Box games need `StudyBox.bin`. These are not included. Provide them before loading the game:

```js
emu.setFirmware('disksys.rom', biosBytes);        // or player.core.setFirmware(...)
```

Without it, `loadRom()` throws a `MesenError` whose `missingFirmware` is `{ fileName: 'disksys.rom', size: 8192 }`.

### HD packs

Write the pack's files to `HdPacks/<game file name without extension>/` before loading the game:

```js
emu.writeFile('HdPacks/Game/hires.txt', hiresTxt);
emu.writeFile('HdPacks/Game/tiles.png', tilesPng);
emu.loadRom(data, 'Game.nes');
```

## Hosting requirements

- Serve the files over HTTP(S). Opening the page from the file system (`file://`) does not work, because browsers block module and WebAssembly loading there.
- No special headers are needed. `.wasm` files should be served as `application/wasm` (all common servers do) and can be compressed: the download is about 1.1 MB with gzip (3.8 MB uncompressed), plus about 35 KB of JavaScript.
- Browsers: Chrome/Edge 95+, Firefox 100+, Safari 15.4+. Node.js: 18.3+.
- With a strict Content Security Policy, allow WebAssembly with `script-src 'wasm-unsafe-eval'`. No `eval` is used.
- Sound uses an `AudioWorklet`, which browsers only provide on secure origins (HTTPS or `localhost`). Elsewhere the player falls back to the older `ScriptProcessorNode`.

## Building

Requirements: `make` and the [Emscripten SDK](https://emscripten.org/docs/getting_started/downloads.html) (tested with 7.0.5).

```sh
# One time: install Emscripten
git clone https://github.com/emscripten-core/emsdk.git
cd emsdk && ./emsdk install latest && ./emsdk activate latest && cd ..

# In each new shell: make the compiler available
source emsdk/emsdk_env.sh

# Build (from the Wasm folder). The result is in Wasm/dist
cd Wasm
make -j4
```

| Command | |
| --- | --- |
| `make` | Optimized build (`-O3`, link-time optimization). |
| `make LTO=0` | Faster to build, about 20% slower to run. |
| `make SIMD=1` | Use WebAssembly SIMD (needs Safari 16.4+; about 1% faster with the default video filter). |
| `make GAMEDB=0` | Don't embed the game database (saves ~100 KB compressed). It can be provided at runtime with `emu.writeFile('MesenNesDB.txt', data)` before loading a game. |
| `make DEBUG=1` | Unoptimized, with assertions and memory checks. |
| `make test` | Build, then run the tests. |
| `make clean` | Delete `build` and `dist`. |

Intermediate files go to `Wasm/build`; `dist` is not committed to the repository.

## Testing

```sh
make test
```

runs [test/test.mjs](test/test.mjs) with Node.js (bundled with Emscripten). The tests use a small NES program assembled by [test/test-rom.mjs](test/test-rom.mjs), so no game is needed.

The build can also replay the recorded tests the desktop version is validated with (`.mtp` files: a test ROM, the inputs, and the expected picture of every frame):

```sh
git clone https://github.com/nesdev-org/MesenTests.git
make recorded-tests TESTS=MesenTests/NES
```

At the time of writing, all 248 NES tests end on the expected picture. 236 match on every frame; 12 have a single frame that differs within the first 10 frames after power on (reported as "passed with warnings", which the desktop version's test runner also treats as a pass). A native build of the same sources gives exactly the same result for each test, with or without the changes made for WebAssembly.

## How the build differs from the desktop version

The core's code is shared with the desktop version. The WebAssembly build defines three macros (see the [Makefile](Makefile)):

| Macro | Effect |
| --- | --- |
| `MESEN_NO_THREADS` | No emulation, video decoding or rendering threads. `Emulator::RunFrame()` runs one frame on the caller's thread, frames are decoded synchronously, and there is no frame limiter: the host is in charge of timing. |
| `MESEN_NO_DEBUGGER` | `Debugger.h` provides an empty stand-in class ([DebuggerStub.h](../Core/Debugger/DebuggerStub.h)) instead of the debugger. The debugger's hooks in the CPU/PPU/memory code compile to nothing. |
| `MESEN_CUSTOM_CORES` + `MESEN_CORE_NES` | Only the NES core is compiled in (see the top of `Emulator.cpp`). |

The front end ([src/MesenWasm.cpp](src/MesenWasm.cpp)) provides the video, audio and input devices the core expects, and exports the C API.

On the development machine (arm64, Node.js 24), the optimized build runs a typical game about 12 times faster than real time.

## C API

The JavaScript classes are thin wrappers around a C API, documented in [src/MesenWasm.h](src/MesenWasm.h). Use it directly if you load `mesen-nes-core.js` yourself:

```js
import createMesenCore from './dist/mesen-nes-core.js';

const core = await createMesenCore();
core._mesen_init();
// core._mesen_load_rom(ptr, size, namePtr, 0, 0); core._mesen_run_frame(); ...
```

## License

Like Mesen, this is available under the GPL v3 license (see [LICENSE](../LICENSE)). Keep this in mind when distributing it as part of another project.
