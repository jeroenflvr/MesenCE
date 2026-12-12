import { CreateOptions, LoadRomOptions, MesenNes, RomInfo, SaveFiles } from './mesen-nes.js';

export * from './mesen-nes.js';

/** Names of the buttons that can be mapped to keys */
export type ButtonName = 'up' | 'down' | 'left' | 'right' | 'a' | 'b' | 'select' | 'start' | 'turboA' | 'turboB' | 'microphone';

/** Keyboard mapping for 1 controller: button => KeyboardEvent.code value(s), e.g. { a: 'KeyX', start: ['Enter', 'Space'] } */
export type KeyboardMap = Partial<Record<ButtonName, string | string[]>>;

/** Default keyboard mapping: arrows, X (A), Z (B), right shift (select), enter (start), S/A (turbo A/B) */
export declare const defaultKeyboardMap: readonly KeyboardMap[];

/** Where battery saves are kept between sessions. `key` identifies the game. */
export interface SaveStorage {
	load(key: string): Promise<SaveFiles | null | undefined>;
	save(key: string, files: SaveFiles): Promise<void>;
}

/** Stores battery saves in the browser's IndexedDB. Pass the result as the `saveStorage` option. */
export declare function createIndexedDbStorage(databaseName?: string): SaveStorage;

export interface PlayerOptions extends CreateOptions {
	/** Canvas the game is drawn on. Its width/height are set to the size of the emulator's picture: size it with CSS. */
	canvas: HTMLCanvasElement;
	/** Keyboard mapping, one entry per controller. `false` disables the keyboard. Default: defaultKeyboardMap */
	keyboard?: KeyboardMap[] | false;
	/** Element that receives the keyboard events. Default: window */
	keyboardTarget?: EventTarget;
	/** Use the gamepads connected to the device (1st gamepad = controller 1, etc.). Default: true */
	gamepad?: boolean;
	/** `false` disables audio output. Default: true */
	audio?: boolean;
	/** Volume, from 0 to 1. Default: 1 */
	volume?: number;
	muted?: boolean;
	/** Amount of audio that is buffered, in milliseconds. Lower values react faster but can crackle. Default: 60 */
	audioLatency?: number;
	/** URL of mesen-nes-audio-worklet.js. By default it is loaded from the folder that contains the JavaScript files. */
	audioWorkletUrl?: string | URL;
	/** Smooth the picture when it is scaled, instead of showing sharp pixels. Default: false */
	smoothing?: boolean;
	/** Set the canvas' CSS aspect-ratio to the emulator's. Default: true */
	applyAspectRatio?: boolean;
	/** When set, battery saves are loaded from/stored to this automatically. */
	saveStorage?: SaveStorage;
	/** Called after each animation frame in which the emulation ran */
	onFrame?: (player: MesenNesPlayer) => void;
}

export interface PlayerLoadRomOptions extends LoadRomOptions {
	/** Save data to restore (takes priority over the `saveStorage`) */
	saveFiles?: SaveFiles;
}

/**
 * Ready-made player for web pages: draws to a canvas, plays audio, handles keyboard and gamepads.
 */
export declare class MesenNesPlayer {
	private constructor();

	static create(options: PlayerOptions): Promise<MesenNesPlayer>;

	/** Called after each animation frame in which the emulation ran */
	onFrame: ((player: MesenNesPlayer) => void) | null;

	/** The underlying emulator - use it for save states, options, cheats, etc. */
	readonly core: MesenNes;
	readonly canvas: HTMLCanvasElement;
	/** True while the emulation is running (i.e. after start(), until pause() or stop()) */
	readonly running: boolean;

	/**
	 * Loads a game. `fileName` is only needed when it can't be found from the source (its extension matters).
	 * @throws MesenError if the game can't be loaded
	 */
	loadRom(source: string | URL | Blob | ArrayBuffer | Uint8Array, fileName?: string, options?: PlayerLoadRomOptions): Promise<RomInfo>;
	/** Starts (or resumes) the emulation. Call it from a click/key handler to allow audio to play. */
	start(): void;
	/** Pauses the emulation. */
	pause(): void;
	/** Pauses the emulation and unloads the game. */
	stop(): Promise<void>;

	/** Emulation speed: 1 is normal speed, 2 is twice as fast, 0.5 is half speed. */
	speed: number;
	/** Volume, from 0 to 1 */
	volume: number;
	muted: boolean;

	/** Changes the keyboard mapping (same format as the `keyboard` option). */
	setKeyboardMap(maps: KeyboardMap[]): void;
	/**
	 * Holds buttons on a controller, in addition to the keyboard/gamepads (e.g. for on-screen buttons).
	 * buttons: combination of Button values (0 to release everything)
	 */
	setButtons(port: number, buttons: number): void;
	/** Saves the battery-backed save data to the `saveStorage`, if it changed. */
	flushSaves(): Promise<void>;
	/** Stops everything and releases the emulator. */
	destroy(): void;
}
