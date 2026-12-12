// Mesen NES core for WebAssembly - JavaScript API.
// Works in browsers, web workers and Node.js. See README.md for the documentation.

import createMesenCore from './mesen-nes-core.js';

/** Controller buttons - combine them with | and pass the result to setController(). */
export const Button = Object.freeze({
	A: 0x001,
	B: 0x002,
	Select: 0x004,
	Start: 0x008,
	Up: 0x010,
	Down: 0x020,
	Left: 0x040,
	Right: 0x080,
	TurboA: 0x100,
	TurboB: 0x200,
	Microphone: 0x400
});

/** Values for the "region" option. */
export const Region = Object.freeze({ Auto: 0, Ntsc: 1, Pal: 2, Dendy: 3 });

/** Values for the "videoFilter" option. */
export const VideoFilter = Object.freeze({
	None: 0,
	NtscBlargg: 1,
	NtscBisqwit: 2,
	LcdGrid: 3,
	xBRZ2x: 4,
	xBRZ3x: 5,
	xBRZ4x: 6,
	xBRZ5x: 7,
	xBRZ6x: 8,
	HQ2x: 9,
	HQ3x: 10,
	HQ4x: 11,
	Scale2x: 12,
	Scale3x: 13,
	Scale4x: 14,
	_2xSai: 15,
	Super2xSai: 16,
	SuperEagle: 17,
	Prescale2x: 18,
	Prescale3x: 19,
	Prescale4x: 20,
	Prescale6x: 21,
	Prescale8x: 22,
	Prescale10x: 23
});

/** Values for the "aspectRatio" option. */
export const AspectRatio = Object.freeze({ NoStretching: 0, Auto: 1, Ntsc: 2, Pal: 3, Standard: 4, Widescreen: 5, Custom: 6 });

const Action = Object.freeze({
	FdsSwitchSide: 0,
	FdsEject: 1,
	FdsInsertDisk: 2,
	FdsInsertNextDisk: 3,
	VsInsertCoin: 4,
	VsServiceButtonDown: 5,
	VsServiceButtonUp: 6
});

const CheatType = Object.freeze({ GameGenie: 0, ProActionRocky: 1, Custom: 2 });

/** Error thrown by the API. `missingFirmware` is set when a game needs a firmware file that was not provided. */
export class MesenError extends Error {
	constructor(message, details = {}) {
		super(message);
		this.name = 'MesenError';
		this.messages = details.messages || [];
		this.missingFirmware = details.missingFirmware || null;
	}
}

function toBytes(data) {
	if(data instanceof Uint8Array) {
		return data;
	} else if(data instanceof ArrayBuffer) {
		return new Uint8Array(data);
	} else if(ArrayBuffer.isView(data)) {
		return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
	}
	throw new TypeError('Expected a Uint8Array or an ArrayBuffer');
}

/**
 * Loads the WebAssembly module and returns a ready-to-use emulator.
 * Each call creates an independent instance.
 */
export async function createMesenNes(options = {}) {
	const moduleOptions = {};
	if(options.wasmBinary) {
		moduleOptions.wasmBinary = options.wasmBinary;
	}
	if(options.wasmUrl) {
		const wasmUrl = String(options.wasmUrl);
		moduleOptions.locateFile = (path) => path.endsWith('.wasm') ? wasmUrl : path;
	}

	const module = await createMesenCore(moduleOptions);
	if(!module._mesen_init()) {
		throw new MesenError('Could not initialize the emulator');
	}

	const emu = new MesenNes(module);
	if(options.onMessage) {
		emu.onMessage = options.onMessage;
	}
	if(options.options) {
		emu.setOptions(options.options);
	}
	return emu;
}

export class MesenNes {
	/** Use createMesenNes() to create an instance. */
	constructor(module) {
		this._m = module;
		this._frameView = null;
		this._destroyed = false;

		/** Called with each message produced by the core ("Game loaded", errors, etc.) */
		this.onMessage = null;
	}

	//--- Internals --------------------------------------------------------------------------

	_withString(text, callback) {
		const m = this._m;
		const size = m.lengthBytesUTF8(text) + 1;
		const ptr = m._malloc(size);
		try {
			m.stringToUTF8(text, ptr, size);
			return callback(ptr);
		} finally {
			m._free(ptr);
		}
	}

	_withBytes(data, callback) {
		const m = this._m;
		const bytes = toBytes(data);
		const ptr = m._malloc(bytes.length || 1);
		try {
			m.HEAPU8.set(bytes, ptr);
			return callback(ptr, bytes.length);
		} finally {
			m._free(ptr);
		}
	}

	_getResult() {
		const m = this._m;
		const ptr = m._mesen_get_result();
		//Copy the data: the result buffer is reused by the next call
		return m.HEAPU8.slice(ptr, ptr + m._mesen_get_result_size());
	}

	_drainMessages() {
		const m = this._m;
		const messages = [];
		for(let ptr = m._mesen_pop_message(); ptr !== 0; ptr = m._mesen_pop_message()) {
			messages.push(m.UTF8ToString(ptr));
		}
		if(this.onMessage) {
			for(const message of messages) {
				this.onMessage(message);
			}
		}
		return messages;
	}

	//--- General ----------------------------------------------------------------------------

	/** Version of the Mesen core, e.g. "2.2.1" */
	get version() {
		return this._m.UTF8ToString(this._m._mesen_get_version());
	}

	/** Releases the emulator. The instance can't be used afterwards. */
	destroy() {
		if(!this._destroyed) {
			this._destroyed = true;
			this._m._mesen_release();
		}
	}

	/** Returns the core's log (details on the loaded game, warnings, etc.) */
	getLog() {
		return this._m.UTF8ToString(this._m._mesen_get_log());
	}

	//--- Files ------------------------------------------------------------------------------

	/** Writes a file to the core's in-memory file system, e.g. "Firmware/disksys.rom" */
	writeFile(path, data) {
		const ok = this._withString(path, (pathPtr) => this._withBytes(data, (ptr, size) => this._m._mesen_write_file(pathPtr, ptr, size)));
		if(!ok) {
			throw new MesenError('Could not write file: ' + path);
		}
	}

	/** Returns the content of a file, or null if it doesn't exist. */
	readFile(path) {
		const size = this._withString(path, (pathPtr) => this._m._mesen_read_file(pathPtr));
		return size < 0 ? null : this._getResult();
	}

	deleteFile(path) {
		return this._withString(path, (pathPtr) => this._m._mesen_delete_file(pathPtr)) !== 0;
	}

	/** Lists the files in a folder and its subfolders. */
	listFiles(folder = '') {
		const count = this._withString(folder, (pathPtr) => this._m._mesen_list_files(pathPtr));
		return count > 0 ? new TextDecoder().decode(this._getResult()).split('\n') : [];
	}

	/** Provides a firmware file, e.g. setFirmware('disksys.rom', data) for the Famicom Disk System BIOS. */
	setFirmware(fileName, data) {
		this.writeFile('Firmware/' + fileName, data);
	}

	//--- Game -------------------------------------------------------------------------------

	/**
	 * Loads a game (.nes, .fds, .unf, .nsf, .nsfe, .studybox, or a .zip/.7z archive that contains one).
	 * Throws a MesenError if the game can't be loaded.
	 */
	loadRom(data, fileName = 'game.nes', options = {}) {
		const m = this._m;

		const load = (patchPtr, patchSize) => this._withBytes(data, (ptr, size) => this._withString(fileName, (namePtr) => m._mesen_load_rom(ptr, size, namePtr, patchPtr, patchSize)));
		const ok = options.patch ? this._withBytes(options.patch, load) : load(0, 0);
		const messages = this._drainMessages();

		if(!ok) {
			const firmware = m.UTF8ToString(m._mesen_get_missing_firmware());
			if(firmware) {
				const size = m._mesen_get_missing_firmware_size();
				throw new MesenError(`Missing firmware file "${firmware}" (${size} bytes) - provide it with setFirmware() and load the game again`, {
					messages,
					missingFirmware: { fileName: firmware, size }
				});
			}
			throw new MesenError(messages.length ? messages.join('\n') : 'Could not load ' + fileName, { messages });
		}
		return this.romInfo;
	}

	/** Stops the current game. Battery saves are written to the "Saves" folder. */
	stop() {
		this._m._mesen_stop();
		this._drainMessages();
	}

	get isRunning() {
		return this._m._mesen_is_running() !== 0;
	}

	/** Information on the current game (null when no game is loaded) */
	get romInfo() {
		return this.isRunning ? JSON.parse(this._m.UTF8ToString(this._m._mesen_get_rom_info())) : null;
	}

	/** Presses the console's reset button. */
	reset() {
		this._m._mesen_reset();
	}

	/** Turns the console off and on again. */
	powerCycle() {
		this._m._mesen_power_cycle();
	}

	/**
	 * Returns the current game's battery-backed save data (and other files the core saves, e.g. changes
	 * made to FDS disks), as an object: { fileName: Uint8Array }. Store it and give it back to
	 * setSaveFiles() before loading the game again to keep the player's progress.
	 */
	getSaveFiles() {
		this._m._mesen_save_battery();
		const files = {};
		for(const path of this.listFiles('Saves')) {
			files[path.substring('Saves/'.length)] = this.readFile(path);
		}
		return files;
	}

	/** Restores save data returned by getSaveFiles(). Must be called before loadRom(). */
	setSaveFiles(files) {
		for(const [name, data] of Object.entries(files || {})) {
			this.writeFile('Saves/' + name, data);
		}
	}

	//--- Emulation --------------------------------------------------------------------------

	/** Runs the emulation for one frame. Returns false if nothing was run (no game loaded, or paused). */
	runFrame() {
		const ran = this._m._mesen_run_frame() !== 0;
		if(this.onMessage) {
			this._drainMessages();
		}
		return ran;
	}

	get paused() {
		return this._m._mesen_is_paused() !== 0;
	}

	set paused(value) {
		this._m._mesen_set_paused(value ? 1 : 0);
	}

	/** Frames per second of the current game (60.0988 for NTSC, 50.007 for PAL/Dendy) */
	get fps() {
		return this._m._mesen_get_fps();
	}

	/** Number of frames emulated since the game was powered on */
	get frameCount() {
		return this._m._mesen_get_frame_count();
	}

	//--- Video ------------------------------------------------------------------------------

	get frameWidth() {
		return this._m._mesen_get_frame_width();
	}

	get frameHeight() {
		return this._m._mesen_get_frame_height();
	}

	/** Changes each time the picture returned by getFrame() changes */
	get frameId() {
		return this._m._mesen_get_frame_id();
	}

	/** Width/height ratio the picture should be displayed with */
	get aspectRatio() {
		return this._m._mesen_get_aspect_ratio();
	}

	/**
	 * Returns the last frame as RGBA pixels (frameWidth x frameHeight, 4 bytes per pixel).
	 * This is a view on the emulator's memory (no copy): it is only valid until the next call to the API.
	 */
	getFrame() {
		const m = this._m;
		const ptr = m._mesen_get_frame_buffer();
		const length = m._mesen_get_frame_width() * m._mesen_get_frame_height() * 4;
		const buffer = m.HEAPU8.buffer;
		const view = this._frameView;
		if(!view || view.buffer !== buffer || view.byteOffset !== ptr || view.length !== length) {
			this._frameView = new Uint8ClampedArray(buffer, ptr, length);
		}
		return this._frameView;
	}

	//--- Audio ------------------------------------------------------------------------------

	/**
	 * Returns the audio produced by the last call to runFrame(): interleaved 16-bit stereo samples.
	 * This is a view on the emulator's memory (no copy): it is only valid until the next call to the API.
	 */
	getAudio() {
		const m = this._m;
		const start = m._mesen_get_audio_buffer() >> 1;
		return m.HEAP16.subarray(start, start + m._mesen_get_audio_sample_count() * 2);
	}

	get sampleRate() {
		return this.getOption('sampleRate');
	}

	set sampleRate(value) {
		this.setOption('sampleRate', value);
	}

	/**
	 * Optional: reports how much audio (in milliseconds) is queued for playback. When called before each
	 * frame, the core fine-tunes its output rate to keep the queue close to the "audioLatency" option.
	 */
	setAudioQueueMs(queuedMs) {
		this._m._mesen_set_audio_queue_ms(queuedMs);
	}

	//--- Input ------------------------------------------------------------------------------

	/** Sets the buttons held on a controller. port: 0 to 3, buttons: combination of Button values */
	setController(port, buttons) {
		this._m._mesen_set_controller(port, buttons);
	}

	/** Zapper: x and y are between 0 and 1 (position on the picture), or negative when pointing off-screen. */
	setZapper(x, y, trigger) {
		this._m._mesen_set_zapper(x, y, trigger ? 1 : 0);
	}

	/** Famicom Disk System: switches the disk's side. Returns false if not applicable. */
	fdsSwitchDiskSide() {
		return this._m._mesen_do_action(Action.FdsSwitchSide, 0) !== 0;
	}

	fdsEjectDisk() {
		return this._m._mesen_do_action(Action.FdsEject, 0) !== 0;
	}

	/** Inserts a disk side (0 = disk 1 side A, 1 = disk 1 side B, 2 = disk 2 side A...) */
	fdsInsertDisk(sideIndex) {
		return this._m._mesen_do_action(Action.FdsInsertDisk, sideIndex) !== 0;
	}

	fdsInsertNextDisk() {
		return this._m._mesen_do_action(Action.FdsInsertNextDisk, 0) !== 0;
	}

	/** VS System: inserts a coin. slot: 0 to 3 */
	vsInsertCoin(slot = 0) {
		return this._m._mesen_do_action(Action.VsInsertCoin, slot) !== 0;
	}

	/** VS System: presses or releases the service button. */
	vsSetServiceButton(pressed, index = 0) {
		return this._m._mesen_do_action(pressed ? Action.VsServiceButtonDown : Action.VsServiceButtonUp, index) !== 0;
	}

	/** Scans a barcode (games that use the Datach or Barcode Battler readers). digits: e.g. "4902425543130" */
	inputBarcode(digits) {
		return this._withString(String(digits), (ptr) => this._m._mesen_input_barcode(ptr)) !== 0;
	}

	//--- Save states ------------------------------------------------------------------------

	/** Returns a snapshot of the emulation, or null if no game is loaded. */
	saveState() {
		return this._m._mesen_save_state() > 0 ? this._getResult() : null;
	}

	/** Restores a snapshot returned by saveState(). Returns false if it can't be loaded. */
	loadState(data) {
		const ok = this._withBytes(data, (ptr, size) => this._m._mesen_load_state(ptr, size)) !== 0;
		this._drainMessages();
		return ok;
	}

	//--- Rewind -----------------------------------------------------------------------------

	/** While true, runFrame() plays the game backwards. Requires the "rewindBufferSize" option. */
	get rewinding() {
		return this._m._mesen_is_rewinding() !== 0;
	}

	set rewinding(value) {
		this._m._mesen_set_rewinding(value ? 1 : 0);
	}

	//--- Cheats -----------------------------------------------------------------------------

	/**
	 * Adds a cheat code. The type is detected from the code's format:
	 * Game Genie ("SXIOPO"), Pro Action Rocky ("74C9E5D3") or "address:value[:compare]" in hex ("00F5:09").
	 * Returns false if the code is not valid. Cheats are cleared when a game is loaded.
	 */
	addCheat(code) {
		code = String(code).trim();
		let type = CheatType.GameGenie;
		if(code.includes(':')) {
			type = CheatType.Custom;
		} else if(/^[0-9a-f]{8}$/i.test(code) && !/^[APZLGITYEOXUKSVN]{8}$/i.test(code)) {
			type = CheatType.ProActionRocky;
		}
		const ok = this._withString(code, (ptr) => this._m._mesen_add_cheat(type, ptr)) !== 0;
		this._drainMessages();
		return ok;
	}

	clearCheats() {
		this._m._mesen_clear_cheats();
		this._drainMessages();
	}

	//--- Music files (.nsf/.nsfe) -----------------------------------------------------------

	/** Returns info on the track being played, or null if the current game is not a music file. */
	getAudioTrackInfo() {
		const info = JSON.parse(this._m.UTF8ToString(this._m._mesen_get_audio_track_info()));
		return info.trackCount === undefined ? null : info;
	}

	/** Plays a track (0-based) */
	selectAudioTrack(track) {
		this._m._mesen_select_audio_track(track);
	}

	//--- Options ----------------------------------------------------------------------------

	/** Sets an option (see README.md for the list). Booleans and numbers are accepted. */
	setOption(name, value) {
		const ok = this._withString(name, (ptr) => this._m._mesen_set_option(ptr, Number(value)));
		if(!ok) {
			throw new MesenError('Unknown option: ' + name);
		}
	}

	setOptions(options) {
		for(const [name, value] of Object.entries(options)) {
			this.setOption(name, value);
		}
	}

	getOption(name) {
		const value = this._withString(name, (ptr) => this._m._mesen_get_option(ptr));
		if(Number.isNaN(value)) {
			throw new MesenError('Unknown option: ' + name);
		}
		return value;
	}

	/** Returns all the options and their current values. */
	getOptions() {
		return JSON.parse(this._m.UTF8ToString(this._m._mesen_list_options()));
	}

	/** Sets the color palette: 64 or 512 colors, as 0xRRGGBB numbers. */
	setPalette(colors) {
		const m = this._m;
		const count = colors.length;
		const ptr = m._malloc(count * 4);
		try {
			m.HEAPU32.set(colors, ptr >> 2);
			if(!m._mesen_set_palette(ptr, count)) {
				throw new MesenError('A palette must contain 64 or 512 colors');
			}
		} finally {
			m._free(ptr);
		}
	}

	//--- Testing ----------------------------------------------------------------------------

	/**
	 * Runs a recorded test (.mtp file created by the desktop version of Mesen) and compares each frame
	 * to the recording. Returns "passed", "passedWithWarnings" (some frames differ, but not the last one) or "failed".
	 */
	runRecordedTest(data) {
		this.writeFile('Tests/test.mtp', data);
		const result = this._withString('Tests/test.mtp', (ptr) => this._m._mesen_run_recorded_test(ptr));
		this.deleteFile('Tests');
		this._drainMessages();
		return ['failed', 'passed', 'passedWithWarnings'][result];
	}
}
