// Mesen NES core for WebAssembly - ready-made player for web pages.
// Takes care of drawing to a canvas, audio output, frame pacing, keyboard/gamepad input and
// (optionally) persisting battery saves. See README.md for the documentation.

import { createMesenNes, Button, MesenError } from './mesen-nes.js';

export * from './mesen-nes.js';

/** Default keyboard mapping (KeyboardEvent.code values), one object per controller. */
export const defaultKeyboardMap = Object.freeze([
	Object.freeze({
		up: 'ArrowUp',
		down: 'ArrowDown',
		left: 'ArrowLeft',
		right: 'ArrowRight',
		a: 'KeyX',
		b: 'KeyZ',
		select: 'ShiftRight',
		start: 'Enter',
		turboA: 'KeyS',
		turboB: 'KeyA'
	})
]);

const buttonsByName = {
	a: Button.A,
	b: Button.B,
	select: Button.Select,
	start: Button.Start,
	up: Button.Up,
	down: Button.Down,
	left: Button.Left,
	right: Button.Right,
	turboA: Button.TurboA,
	turboB: Button.TurboB,
	microphone: Button.Microphone
};

//Standard gamepad layout: [button index, NES button]
const gamepadButtons = [
	[0, Button.B],
	[1, Button.A],
	[2, Button.TurboB],
	[3, Button.TurboA],
	[8, Button.Select],
	[9, Button.Start],
	[12, Button.Up],
	[13, Button.Down],
	[14, Button.Left],
	[15, Button.Right]
];

const maxFramesPerTick = 8;

/**
 * Stores battery saves in the browser's IndexedDB. Pass the result as the `saveStorage` option.
 */
export function createIndexedDbStorage(databaseName = 'mesen-nes') {
	const run = (mode, action) => new Promise((resolve, reject) => {
		const open = indexedDB.open(databaseName, 1);
		open.onupgradeneeded = () => open.result.createObjectStore('saves');
		open.onerror = () => reject(open.error);
		open.onsuccess = () => {
			const db = open.result;
			const tx = db.transaction('saves', mode);
			const request = action(tx.objectStore('saves'));
			tx.oncomplete = () => {
				db.close();
				resolve(request.result);
			};
			tx.onerror = tx.onabort = () => {
				db.close();
				reject(tx.error);
			};
		};
	});

	return {
		load: (key) => run('readonly', (store) => store.get(key)),
		save: (key, files) => run('readwrite', (store) => store.put(files, key))
	};
}

function hashFiles(files) {
	//FNV-1a, used to detect changes in the save data
	let hash = 0x811c9dc5;
	for(const name of Object.keys(files).sort()) {
		const data = files[name];
		for(let i = 0; i < name.length; i++) {
			hash = Math.imul(hash ^ name.charCodeAt(i), 0x01000193);
		}
		for(let i = 0; i < data.length; i++) {
			hash = Math.imul(hash ^ data[i], 0x01000193);
		}
	}
	return hash >>> 0;
}

//Queue used when AudioWorklet isn't available (e.g. pages served over plain http)
class FallbackAudioOutput {
	constructor(context, destination, targetFrames, maxFrames) {
		let capacity = 1;
		while(capacity < maxFrames * 2) {
			capacity *= 2;
		}
		this.mask = capacity - 1;
		this.samples = new Int16Array(capacity * 2);
		this.readPos = this.writePos = this.queued = 0;
		this.targetFrames = targetFrames;
		this.maxFrames = maxFrames;
		this.started = false;

		this.node = context.createScriptProcessor(1024, 0, 2);
		this.node.onaudioprocess = (e) => this._process(e.outputBuffer);
		this.node.connect(destination);
	}

	push(samples) {
		const frames = samples.length >> 1;
		for(let i = 0; i < frames; i++) {
			this.samples[this.writePos * 2] = samples[i * 2];
			this.samples[this.writePos * 2 + 1] = samples[i * 2 + 1];
			this.writePos = (this.writePos + 1) & this.mask;
		}
		this.queued += frames;
		if(this.queued > this.maxFrames) {
			const drop = this.queued - this.targetFrames;
			this.readPos = (this.readPos + drop) & this.mask;
			this.queued -= drop;
		}
	}

	_process(output) {
		const left = output.getChannelData(0);
		const right = output.getChannelData(1);
		left.fill(0);
		right.fill(0);

		if(!this.started && this.queued >= this.targetFrames) {
			this.started = true;
		}
		if(this.started) {
			const count = Math.min(left.length, this.queued);
			for(let i = 0; i < count; i++) {
				left[i] = this.samples[this.readPos * 2] / 32768;
				right[i] = this.samples[this.readPos * 2 + 1] / 32768;
				this.readPos = (this.readPos + 1) & this.mask;
			}
			this.queued -= count;
			if(count < left.length) {
				this.started = false;
			}
		}
	}

	reset() {
		this.readPos = this.writePos = this.queued = 0;
		this.started = false;
	}

	getQueuedFrames() {
		return this.queued;
	}

	close() {
		this.node.onaudioprocess = null;
		this.node.disconnect();
	}
}

class WorkletAudioOutput {
	constructor(context, destination, targetFrames, maxFrames) {
		this.context = context;
		this.sentFrames = 0;
		this.report = { played: 0, dropped: 0, started: false, time: 0 };

		this.node = new AudioWorkletNode(context, 'mesen-nes-audio', {
			numberOfInputs: 0,
			numberOfOutputs: 1,
			outputChannelCount: [2],
			processorOptions: { targetFrames, maxFrames }
		});
		this.node.port.onmessage = (e) => {
			this.report = e.data;
		};
		this.node.connect(destination);
	}

	push(samples) {
		//The view points to the emulator's memory: send a copy
		const copy = samples.slice();
		this.sentFrames += copy.length >> 1;
		this.node.port.postMessage(copy, [copy.buffer]);
	}

	reset() {
		this.node.port.postMessage({ type: 'reset' });
		this.sentFrames = this.report.played + this.report.dropped;
	}

	getQueuedFrames() {
		//The worklet reports its position every ~10ms, estimate what was played since
		const report = this.report;
		const elapsed = report.started ? Math.max(0, this.context.currentTime - report.time) * this.context.sampleRate : 0;
		return Math.max(0, this.sentFrames - report.played - report.dropped - elapsed);
	}

	close() {
		this.node.port.onmessage = null;
		this.node.disconnect();
	}
}

export class MesenNesPlayer {
	/**
	 * Creates a player. `options.canvas` is required - see README.md for the other options.
	 */
	static async create(options = {}) {
		if(!options.canvas) {
			throw new MesenError('The "canvas" option is required');
		}
		const core = await createMesenNes(options);
		const player = new MesenNesPlayer(core, options);
		await player._initAudio();
		return player;
	}

	constructor(core, options) {
		this._core = core;
		this._options = options;
		this._canvas = options.canvas;
		this._context2d = this._canvas.getContext('2d', { alpha: false });
		this._imageData = null;
		this._lastFrameId = -1;
		this._aspectRatio = 0;

		this._running = false;
		this._rafId = 0;
		this._lastTime = 0;
		this._frameDebt = 0;
		this._refreshMs = 0;
		this._speed = 1;

		this._audioContext = null;
		this._gain = null;
		this._audio = null;
		this._volume = options.volume === undefined ? 1 : options.volume;
		this._muted = !!options.muted;
		this._audioLatency = options.audioLatency || 60;

		this._keyboardMap = options.keyboard === false ? [] : (Array.isArray(options.keyboard) ? options.keyboard : defaultKeyboardMap);
		this._keyButtons = new Map();
		this._keyState = [0, 0, 0, 0];
		this._useGamepads = options.gamepad !== false;
		this._extraButtons = [0, 0, 0, 0];
		this._zapper = { x: -1, y: -1, trigger: false, connected: false };

		this._saveStorage = options.saveStorage || null;
		this._saveHash = null;
		this._framesSinceSaveCheck = 0;

		/** Called after each animation frame in which the emulation ran */
		this.onFrame = options.onFrame || null;

		if(!options.smoothing) {
			this._canvas.style.imageRendering = 'pixelated';
		}

		this._tick = this._tick.bind(this);
		this._listeners = [];
		this._setKeyboardMap(this._keyboardMap);
		this._attachEvents(options.keyboardTarget || window);
	}

	//--- Setup ------------------------------------------------------------------------------

	_listen(target, type, handler, options) {
		target.addEventListener(type, handler, options);
		this._listeners.push(() => target.removeEventListener(type, handler, options));
	}

	_attachEvents(keyboardTarget) {
		const onKey = (pressed) => (e) => {
			const mapping = this._keyButtons.get(e.code);
			if(!mapping || !this._running || e.ctrlKey || e.metaKey || e.altKey) {
				return;
			}
			const tag = e.target && e.target.tagName;
			if(tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable)) {
				return;
			}
			e.preventDefault();
			for(const [port, button] of mapping) {
				this._keyState[port] = pressed ? (this._keyState[port] | button) : (this._keyState[port] & ~button);
			}
		};
		this._listen(keyboardTarget, 'keydown', onKey(true));
		this._listen(keyboardTarget, 'keyup', onKey(false));
		this._listen(window, 'blur', () => this._keyState.fill(0));

		//Browsers only allow audio to start after the user interacts with the page
		const unlock = () => this._resumeAudio();
		this._listen(window, 'pointerdown', unlock);
		this._listen(window, 'keydown', unlock);

		//Zapper: aim with the pointer, press to fire
		const canvas = this._canvas;
		const aim = (e) => {
			const rect = canvas.getBoundingClientRect();
			this._zapper.x = rect.width > 0 ? (e.clientX - rect.left) / rect.width : -1;
			this._zapper.y = rect.height > 0 ? (e.clientY - rect.top) / rect.height : -1;
		};
		this._listen(canvas, 'pointermove', aim);
		this._listen(canvas, 'pointerdown', (e) => {
			aim(e);
			this._zapper.trigger = true;
		});
		this._listen(window, 'pointerup', () => {
			this._zapper.trigger = false;
		});
		this._listen(canvas, 'pointerleave', () => {
			this._zapper.x = this._zapper.y = -1;
		});

		this._listen(document, 'visibilitychange', () => {
			if(document.visibilityState === 'hidden') {
				this._persistSaves();
			}
		});
		this._listen(window, 'pagehide', () => this._persistSaves());
	}

	_setKeyboardMap(maps) {
		this._keyButtons.clear();
		maps.forEach((map, port) => {
			for(const [name, code] of Object.entries(map || {})) {
				const button = buttonsByName[name];
				if(button === undefined || port > 3) {
					throw new MesenError(`Invalid keyboard mapping: ${name}`);
				}
				for(const keyCode of Array.isArray(code) ? code : [code]) {
					if(!this._keyButtons.has(keyCode)) {
						this._keyButtons.set(keyCode, []);
					}
					this._keyButtons.get(keyCode).push([port, button]);
				}
			}
		});
		this._keyState.fill(0);
	}

	async _initAudio() {
		const AudioContextClass = this._options.audio === false ? null : (window.AudioContext || window.webkitAudioContext);
		if(!AudioContextClass) {
			return;
		}

		const context = new AudioContextClass({ latencyHint: 'interactive' });
		this._audioContext = context;
		this._core.sampleRate = context.sampleRate;
		this._core.setOption('audioLatency', this._audioLatency);

		this._gain = context.createGain();
		this._gain.connect(context.destination);
		this._updateGain();

		const targetFrames = Math.round(context.sampleRate * this._audioLatency / 1000);
		const maxFrames = targetFrames * 4;
		try {
			const workletUrl = this._options.audioWorkletUrl || new URL('./mesen-nes-audio-worklet.js', import.meta.url);
			await context.audioWorklet.addModule(workletUrl);
			this._audio = new WorkletAudioOutput(context, this._gain, targetFrames, maxFrames);
		} catch(e) {
			//AudioWorklet needs a secure context (https or localhost) - use the older API otherwise
			this._audio = new FallbackAudioOutput(context, this._gain, targetFrames, maxFrames);
		}
	}

	_resumeAudio() {
		const context = this._audioContext;
		if(context && this._running && context.state === 'suspended') {
			context.resume().catch(() => {});
		}
	}

	_updateGain() {
		if(this._gain) {
			this._gain.gain.value = this._muted ? 0 : this._volume;
		}
	}

	//--- Public API -------------------------------------------------------------------------

	/** The underlying emulator (MesenNes) - use it for save states, options, cheats, etc. */
	get core() {
		return this._core;
	}

	get canvas() {
		return this._canvas;
	}

	/** True while the emulation is running (i.e. after start(), until pause() or stop()) */
	get running() {
		return this._running;
	}

	/**
	 * Loads a game. `source` can be a URL, a File/Blob, an ArrayBuffer or a Uint8Array.
	 * `fileName` is only needed when it can't be found from the source (its extension matters).
	 */
	async loadRom(source, fileName, options = {}) {
		let data = source;
		if(typeof source === 'string' || source instanceof URL) {
			const response = await fetch(source);
			if(!response.ok) {
				throw new MesenError(`Could not download ${source} (HTTP ${response.status})`);
			}
			data = await response.arrayBuffer();
			fileName = fileName || decodeURIComponent(new URL(source, location.href).pathname.split('/').pop());
		} else if(typeof Blob !== 'undefined' && source instanceof Blob) {
			data = await source.arrayBuffer();
			fileName = fileName || source.name;
		}
		fileName = fileName || 'game.nes';

		const core = this._core;
		await this._persistSaves();
		core.stop();
		core.deleteFile('Saves');
		this._saveHash = null;

		const saveKey = fileName.replace(/\.[^.]*$/, '');
		let saveFiles = options.saveFiles;
		if(!saveFiles && this._saveStorage) {
			saveFiles = await this._saveStorage.load(saveKey);
		}
		if(saveFiles) {
			core.setSaveFiles(saveFiles);
		}

		const info = core.loadRom(data, fileName, options);
		this._saveKey = saveKey;
		this._saveHash = hashFiles(core.getSaveFiles());
		this._zapper.connected = [info.port1, info.port2, info.expansionPort].some((type) => type.includes('Zapper'));
		this._lastFrameId = -1;
		this._frameDebt = 0;
		if(this._audio) {
			this._audio.reset();
		}
		return info;
	}

	/** Starts (or resumes) the emulation. Call it from a click/key handler to allow audio to play. */
	start() {
		if(!this._running) {
			this._running = true;
			this._lastTime = 0;
			this._frameDebt = 0;
			this._resumeAudio();
			this._rafId = requestAnimationFrame(this._tick);
		}
	}

	/** Pauses the emulation. */
	pause() {
		if(this._running) {
			this._running = false;
			cancelAnimationFrame(this._rafId);
			this._keyState.fill(0);
			if(this._audio) {
				this._audio.reset();
			}
			this._persistSaves();
		}
	}

	/** Pauses the emulation and unloads the game. */
	async stop() {
		this.pause();
		await this._persistSaves();
		this._core.stop();
		this._saveKey = null;
	}

	/** Emulation speed: 1 is normal speed, 2 is twice as fast, 0.5 is half speed. */
	get speed() {
		return this._speed;
	}

	set speed(value) {
		this._speed = Math.min(Math.max(Number(value) || 1, 0.1), 10);
		this._core.setOption('emulationSpeed', Math.round(this._speed * 100));
		this._frameDebt = 0;
	}

	/** Volume, from 0 to 1 */
	get volume() {
		return this._volume;
	}

	set volume(value) {
		this._volume = Math.min(Math.max(Number(value) || 0, 0), 1);
		this._updateGain();
	}

	get muted() {
		return this._muted;
	}

	set muted(value) {
		this._muted = !!value;
		this._updateGain();
	}

	/** Changes the keyboard mapping (same format as the `keyboard` option). */
	setKeyboardMap(maps) {
		this._setKeyboardMap(maps);
	}

	/**
	 * Holds buttons on a controller, in addition to the keyboard/gamepads (e.g. for on-screen buttons).
	 * buttons: combination of Button values (0 to release everything)
	 */
	setButtons(port, buttons) {
		this._extraButtons[port] = buttons;
	}

	/** Saves the battery-backed save data to the `saveStorage`, if it changed. */
	async flushSaves() {
		await this._persistSaves();
	}

	/** Stops everything and releases the emulator. */
	destroy() {
		this.pause();
		for(const remove of this._listeners) {
			remove();
		}
		this._listeners = [];
		if(this._audio) {
			this._audio.close();
		}
		if(this._audioContext) {
			this._audioContext.close().catch(() => {});
		}
		this._core.destroy();
	}

	//--- Main loop --------------------------------------------------------------------------

	_tick(now) {
		if(!this._running) {
			return;
		}
		this._rafId = requestAnimationFrame(this._tick);

		const core = this._core;
		if(!core.isRunning) {
			return;
		}

		const frameMs = 1000 / (core.fps * this._speed);
		let frames = 1;
		if(this._lastTime > 0) {
			const elapsed = now - this._lastTime;
			if(elapsed < 100) {
				//Smoothed interval between 2 screen refreshes
				this._refreshMs = this._refreshMs ? this._refreshMs + (elapsed - this._refreshMs) * 0.05 : elapsed;
			}

			if(Math.abs(this._refreshMs - frameMs) < frameMs * 0.01) {
				//The screen's refresh rate matches the game's: run exactly 1 frame per refresh for smooth scrolling
				//(the core's dynamic audio rate control absorbs the small difference in speed)
				frames = elapsed > frameMs * 1.5 ? Math.round(elapsed / frameMs) : 1;
				this._frameDebt = 0;
			} else {
				this._frameDebt += elapsed / frameMs;
				frames = Math.floor(this._frameDebt);
				this._frameDebt -= frames;
			}

			if(frames > maxFramesPerTick) {
				//Too far behind (slow device, or the page was in the background): don't try to catch up
				frames = this._speed > 1 ? maxFramesPerTick : 1;
				this._frameDebt = 0;
			}
		}
		this._lastTime = now;

		if(frames > 0) {
			this._updateInput();
			this._runFrames(frames);
			this._draw();
			if(this.onFrame) {
				this.onFrame(this);
			}
		}
	}

	_runFrames(count) {
		const core = this._core;
		const audio = this._audio;
		const playAudio = audio && this._audioContext.state === 'running';

		for(let i = 0; i < count; i++) {
			if(playAudio) {
				core.setAudioQueueMs(audio.getQueuedFrames() * 1000 / this._audioContext.sampleRate);
			} else {
				core.setAudioQueueMs(-1);
			}

			if(!core.runFrame()) {
				break;
			}

			if(playAudio) {
				const samples = core.getAudio();
				if(samples.length > 0) {
					audio.push(samples);
				}
			}
		}

		this._framesSinceSaveCheck += count;
		if(this._framesSinceSaveCheck >= 600) {
			this._persistSaves();
		}
	}

	_updateInput() {
		const core = this._core;
		const state = [0, 0, 0, 0];
		for(let port = 0; port < 4; port++) {
			state[port] = this._keyState[port] | this._extraButtons[port];
		}

		if(this._useGamepads && navigator.getGamepads) {
			let port = 0;
			for(const pad of navigator.getGamepads()) {
				if(!pad || !pad.connected || port > 3) {
					continue;
				}
				let buttons = 0;
				for(const [index, button] of gamepadButtons) {
					if(pad.buttons[index] && pad.buttons[index].pressed) {
						buttons |= button;
					}
				}
				if(pad.axes.length >= 2) {
					buttons |= pad.axes[0] < -0.5 ? Button.Left : (pad.axes[0] > 0.5 ? Button.Right : 0);
					buttons |= pad.axes[1] < -0.5 ? Button.Up : (pad.axes[1] > 0.5 ? Button.Down : 0);
				}
				state[port++] |= buttons;
			}
		}

		for(let port = 0; port < 4; port++) {
			core.setController(port, state[port]);
		}

		if(this._zapper.connected) {
			core.setZapper(this._zapper.x, this._zapper.y, this._zapper.trigger);
		}
	}

	_draw() {
		const core = this._core;
		const frameId = core.frameId;
		if(frameId === this._lastFrameId) {
			return;
		}
		this._lastFrameId = frameId;

		const canvas = this._canvas;
		const width = core.frameWidth;
		const height = core.frameHeight;
		if(canvas.width !== width || canvas.height !== height) {
			canvas.width = width;
			canvas.height = height;
		}

		if(this._options.applyAspectRatio !== false) {
			const aspectRatio = core.aspectRatio;
			if(aspectRatio !== this._aspectRatio) {
				this._aspectRatio = aspectRatio;
				canvas.style.aspectRatio = String(aspectRatio);
			}
		}

		//The ImageData uses the emulator's memory directly (no copy) - it must be recreated if that memory moves
		const pixels = core.getFrame();
		if(!this._imageData || this._imageData.data !== pixels) {
			this._imageData = new ImageData(pixels, width, height);
		}
		this._context2d.putImageData(this._imageData, 0, 0);
	}

	//--- Battery saves ----------------------------------------------------------------------

	async _persistSaves() {
		this._framesSinceSaveCheck = 0;
		if(!this._saveStorage || !this._saveKey || !this._core.isRunning) {
			return;
		}

		const files = this._core.getSaveFiles();
		const hash = hashFiles(files);
		if(hash !== this._saveHash) {
			this._saveHash = hash;
			try {
				await this._saveStorage.save(this._saveKey, files);
			} catch(e) {
				console.warn('Mesen: could not store the save data', e);
			}
		}
	}
}
