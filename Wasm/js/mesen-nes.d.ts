/** Controller buttons - combine them with | and pass the result to setController(). */
export declare const Button: {
	readonly A: 0x001;
	readonly B: 0x002;
	readonly Select: 0x004;
	readonly Start: 0x008;
	readonly Up: 0x010;
	readonly Down: 0x020;
	readonly Left: 0x040;
	readonly Right: 0x080;
	readonly TurboA: 0x100;
	readonly TurboB: 0x200;
	/** Microphone of the Famicom's 2nd controller */
	readonly Microphone: 0x400;
};

/** Values for the "region" option. */
export declare const Region: {
	readonly Auto: 0;
	readonly Ntsc: 1;
	readonly Pal: 2;
	readonly Dendy: 3;
};

/** Values for the "videoFilter" option. */
export declare const VideoFilter: {
	readonly None: 0;
	readonly NtscBlargg: 1;
	readonly NtscBisqwit: 2;
	readonly LcdGrid: 3;
	readonly xBRZ2x: 4;
	readonly xBRZ3x: 5;
	readonly xBRZ4x: 6;
	readonly xBRZ5x: 7;
	readonly xBRZ6x: 8;
	readonly HQ2x: 9;
	readonly HQ3x: 10;
	readonly HQ4x: 11;
	readonly Scale2x: 12;
	readonly Scale3x: 13;
	readonly Scale4x: 14;
	readonly _2xSai: 15;
	readonly Super2xSai: 16;
	readonly SuperEagle: 17;
	readonly Prescale2x: 18;
	readonly Prescale3x: 19;
	readonly Prescale4x: 20;
	readonly Prescale6x: 21;
	readonly Prescale8x: 22;
	readonly Prescale10x: 23;
};

/** Values for the "aspectRatio" option. */
export declare const AspectRatio: {
	readonly NoStretching: 0;
	readonly Auto: 1;
	readonly Ntsc: 2;
	readonly Pal: 3;
	readonly Standard: 4;
	readonly Widescreen: 5;
	readonly Custom: 6;
};

export type BinaryData = Uint8Array | ArrayBuffer | ArrayBufferView;

/** Save data of a game: file name => content */
export type SaveFiles = Record<string, Uint8Array>;

export interface MissingFirmware {
	/** Name the file must be given when calling setFirmware(), e.g. "disksys.rom" */
	fileName: string;
	/** Expected size of the file, in bytes */
	size: number;
}

/** Error thrown by the API. */
export declare class MesenError extends Error {
	/** Messages produced by the core while processing the call */
	messages: string[];
	/** Set when a game could not be loaded because it needs a firmware file that was not provided */
	missingFirmware: MissingFirmware | null;
}

export interface RomInfo {
	/** File name of the game */
	name: string;
	/** "iNes", "Unif", "Fds", "VsSystem", "VsDualSystem", "Nsf" or "StudyBox" */
	format: string;
	/** e.g. "NesNtsc", "NesPal", "Famicom", "Dendy", "VsSystem", "Playchoice", "FDS" */
	system: string;
	region: 'NTSC' | 'PAL' | 'Dendy';
	fps: number;
	mapper: number;
	subMapper: number;
	crc32: string;
	sha1: string;
	hasBattery: boolean;
	/** True if the game was found in the game database */
	inDatabase: boolean;
	/** True for .nsf/.nsfe files */
	isMusicFile: boolean;
	/** Number of disk sides (Famicom Disk System games only) */
	fdsSideCount: number;
	/** Devices connected to the console, e.g. "NesController", "NesZapper", "FourScore" */
	port1: string;
	port2: string;
	expansionPort: string;
}

export interface AudioTrackInfo {
	gameTitle: string;
	songTitle: string;
	artist: string;
	comment: string;
	/** Position in the track, in seconds */
	position: number;
	/** Length of the track, in seconds (0 or less when unknown) */
	length: number;
	trackNumber: number;
	trackCount: number;
}

export interface CreateOptions {
	/** URL of mesen-nes-core.wasm. By default it is loaded from the folder that contains the JavaScript files. */
	wasmUrl?: string | URL;
	/** Content of mesen-nes-core.wasm, when the host loads it by itself */
	wasmBinary?: ArrayBuffer | Uint8Array;
	/** Called with each message produced by the core ("Game loaded", errors, etc.) */
	onMessage?: (message: string) => void;
	/** Initial values for the emulator's options - see README.md for the list */
	options?: Record<string, number | boolean>;
}

export interface LoadRomOptions {
	/** IPS, UPS or BPS patch to apply to the game */
	patch?: BinaryData;
}

/**
 * Loads the WebAssembly module and returns a ready-to-use emulator.
 * Each call creates an independent instance.
 */
export declare function createMesenNes(options?: CreateOptions): Promise<MesenNes>;

export declare class MesenNes {
	private constructor();

	/** Called with each message produced by the core ("Game loaded", errors, etc.) */
	onMessage: ((message: string) => void) | null;

	/** Version of the Mesen core, e.g. "2.2.1" */
	readonly version: string;
	/** Releases the emulator. The instance can't be used afterwards. */
	destroy(): void;
	/** Returns the core's log (details on the loaded game, warnings, etc.) */
	getLog(): string;

	/** Writes a file to the core's in-memory file system, e.g. "Firmware/disksys.rom" */
	writeFile(path: string, data: BinaryData): void;
	/** Returns the content of a file, or null if it doesn't exist. */
	readFile(path: string): Uint8Array | null;
	deleteFile(path: string): boolean;
	/** Lists the files in a folder and its subfolders. */
	listFiles(folder?: string): string[];
	/** Provides a firmware file, e.g. setFirmware('disksys.rom', data) for the Famicom Disk System BIOS. */
	setFirmware(fileName: string, data: BinaryData): void;

	/**
	 * Loads a game (.nes, .fds, .unf, .nsf, .nsfe, .studybox, or a .zip/.7z archive that contains one).
	 * The file name's extension is used to detect the type of file.
	 * @throws MesenError if the game can't be loaded
	 */
	loadRom(data: BinaryData, fileName?: string, options?: LoadRomOptions): RomInfo;
	/** Stops the current game. Battery saves are written to the "Saves" folder. */
	stop(): void;
	readonly isRunning: boolean;
	/** Information on the current game (null when no game is loaded) */
	readonly romInfo: RomInfo | null;
	/** Presses the console's reset button (applied on the next frame). */
	reset(): void;
	/** Turns the console off and on again (applied on the next frame). */
	powerCycle(): void;

	/**
	 * Returns the current game's battery-backed save data (and other files the core saves, e.g. changes
	 * made to FDS disks). Store it and give it back to setSaveFiles() before loading the game again.
	 */
	getSaveFiles(): SaveFiles;
	/** Restores save data returned by getSaveFiles(). Must be called before loadRom(). */
	setSaveFiles(files: SaveFiles | null | undefined): void;

	/** Runs the emulation for one frame. Returns false if nothing was run (no game loaded, or paused). */
	runFrame(): boolean;
	paused: boolean;
	/** Frames per second of the current game (60.0988 for NTSC, 50.007 for PAL/Dendy) */
	readonly fps: number;
	/** Number of frames emulated since the game was powered on */
	readonly frameCount: number;

	readonly frameWidth: number;
	readonly frameHeight: number;
	/** Changes each time the picture returned by getFrame() changes */
	readonly frameId: number;
	/** Width/height ratio the picture should be displayed with */
	readonly aspectRatio: number;
	/**
	 * Returns the last frame as RGBA pixels (frameWidth x frameHeight, 4 bytes per pixel).
	 * This is a view on the emulator's memory (no copy): it is only valid until the next call to the API.
	 */
	getFrame(): Uint8ClampedArray;

	/**
	 * Returns the audio produced by the last call to runFrame(): interleaved 16-bit stereo samples.
	 * This is a view on the emulator's memory (no copy): it is only valid until the next call to the API.
	 */
	getAudio(): Int16Array;
	/** Sample rate of the audio returned by getAudio() - 48000 by default */
	sampleRate: number;
	/**
	 * Optional: reports how much audio (in milliseconds) is queued for playback. When called before each
	 * frame, the core fine-tunes its output rate to keep the queue close to the "audioLatency" option.
	 * Call with a negative value to turn this off.
	 */
	setAudioQueueMs(queuedMs: number): void;

	/** Sets the buttons held on a controller. port: 0 to 3, buttons: combination of Button values */
	setController(port: number, buttons: number): void;
	/** Zapper: x and y are between 0 and 1 (position on the picture), or negative when pointing off-screen. */
	setZapper(x: number, y: number, trigger: boolean): void;
	/** Famicom Disk System: switches the disk's side. Returns false if not applicable. */
	fdsSwitchDiskSide(): boolean;
	fdsEjectDisk(): boolean;
	/** Inserts a disk side (0 = disk 1 side A, 1 = disk 1 side B, 2 = disk 2 side A...) */
	fdsInsertDisk(sideIndex: number): boolean;
	fdsInsertNextDisk(): boolean;
	/** VS System: inserts a coin. slot: 0 to 3 */
	vsInsertCoin(slot?: number): boolean;
	/** VS System: presses or releases the service button. */
	vsSetServiceButton(pressed: boolean, index?: number): boolean;
	/** Scans a barcode (games that use the Datach or Barcode Battler readers). */
	inputBarcode(digits: string): boolean;

	/** Returns a snapshot of the emulation, or null if no game is loaded. */
	saveState(): Uint8Array | null;
	/** Restores a snapshot returned by saveState(). Returns false if it can't be loaded. */
	loadState(data: BinaryData): boolean;

	/** While true, runFrame() plays the game backwards. Requires the "rewindBufferSize" option. */
	rewinding: boolean;

	/**
	 * Adds a cheat code: Game Genie ("SXIOPO"), Pro Action Rocky ("74C9E5D3") or
	 * "address:value[:compare]" in hexadecimal ("00F5:09"). Returns false if the code is not valid.
	 * Cheats are cleared when a game is loaded.
	 */
	addCheat(code: string): boolean;
	clearCheats(): void;

	/** Returns info on the track being played, or null if the current game is not a music file. */
	getAudioTrackInfo(): AudioTrackInfo | null;
	/** Plays a track (0-based) of a .nsf/.nsfe file */
	selectAudioTrack(track: number): void;

	/**
	 * Sets an option - see README.md for the list.
	 * @throws MesenError if the option doesn't exist
	 */
	setOption(name: string, value: number | boolean): void;
	setOptions(options: Record<string, number | boolean>): void;
	getOption(name: string): number;
	/** Returns all the options and their current values. */
	getOptions(): Record<string, number>;
	/** Sets the color palette: 64 or 512 colors, as 0xRRGGBB numbers. */
	setPalette(colors: ArrayLike<number>): void;

	/**
	 * Runs a recorded test (.mtp file created by the desktop version of Mesen) and compares each frame
	 * to the recording. "passedWithWarnings" means some frames differ, but not the last one.
	 */
	runRecordedTest(data: BinaryData): 'passed' | 'passedWithWarnings' | 'failed';
}
