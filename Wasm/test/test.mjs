// Tests for the WebAssembly build. Run with "make test" (or "node --test test/" once "dist" is built).

import assert from 'node:assert/strict';
import { test } from 'node:test';
import zlib from 'node:zlib';
import { createMesenNes, Button, MesenError, VideoFilter } from '../dist/mesen-nes.js';
import { buildTestRom, idleColor, paletteColor } from './test-rom.mjs';

const rom = buildTestRom();

function createEmulator(options) {
	return createMesenNes(options);
}

function runFrames(emu, count) {
	for(let i = 0; i < count; i++) {
		assert.equal(emu.runFrame(), true);
	}
}

/** Color (0xRRGGBB) of the pixel at the center of the picture */
function centerColor(emu) {
	const frame = emu.getFrame();
	const offset = ((emu.frameHeight >> 1) * emu.frameWidth + (emu.frameWidth >> 1)) * 4;
	assert.equal(frame[offset + 3], 255, 'pixels must be opaque');
	return (frame[offset] << 16) | (frame[offset + 1] << 8) | frame[offset + 2];
}

function hashFrame(emu) {
	return zlib.crc32(emu.getFrame());
}

/** The test program stores its frame counter in battery-backed RAM */
function getProgramCounter(emu) {
	return emu.getSaveFiles()['test.sav'][0];
}

/** Builds a .zip archive that contains a single (uncompressed) file */
function buildZip(fileName, data) {
	const name = Buffer.from(fileName);
	const crc = zlib.crc32(data);

	const local = Buffer.alloc(30);
	local.writeUInt32LE(0x04034b50, 0);
	local.writeUInt16LE(20, 4);
	local.writeUInt32LE(crc, 14);
	local.writeUInt32LE(data.length, 18);
	local.writeUInt32LE(data.length, 22);
	local.writeUInt16LE(name.length, 26);

	const central = Buffer.alloc(46);
	central.writeUInt32LE(0x02014b50, 0);
	central.writeUInt16LE(20, 4);
	central.writeUInt16LE(20, 6);
	central.writeUInt32LE(crc, 16);
	central.writeUInt32LE(data.length, 20);
	central.writeUInt32LE(data.length, 24);
	central.writeUInt16LE(name.length, 28);

	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(1, 8);
	end.writeUInt16LE(1, 10);
	end.writeUInt32LE(central.length + name.length, 12);
	end.writeUInt32LE(local.length + name.length + data.length, 16);

	return new Uint8Array(Buffer.concat([local, name, Buffer.from(data), central, name, end]));
}

test('loads a game and reports its properties', async () => {
	const emu = await createEmulator();
	assert.match(emu.version, /^\d+\.\d+\.\d+$/);
	assert.equal(emu.isRunning, false);
	assert.equal(emu.romInfo, null);
	assert.equal(emu.runFrame(), false);

	const info = emu.loadRom(rom, 'test.nes');
	assert.equal(emu.isRunning, true);
	assert.equal(info.name, 'test.nes');
	assert.equal(info.format, 'iNes');
	assert.equal(info.mapper, 0);
	assert.equal(info.region, 'NTSC');
	assert.equal(info.hasBattery, true);
	assert.equal(info.port1, 'NesController');
	assert.ok(Math.abs(emu.fps - 60.0988) < 0.001);
	assert.match(emu.getLog(), /Mapper: 0/);

	emu.stop();
	assert.equal(emu.isRunning, false);
	assert.equal(emu.runFrame(), false);
	emu.destroy();
});

test('produces video frames that follow the controller', async () => {
	const emu = await createEmulator();
	emu.loadRom(rom, 'test.nes');
	runFrames(emu, 20);

	assert.equal(emu.frameWidth, 256);
	assert.equal(emu.frameHeight, 240);
	assert.equal(emu.getFrame().length, 256 * 240 * 4);
	for(let i = 0; i < 20; i++) {
		runFrames(emu, 1);
		assert.equal(centerColor(emu), idleColor(getProgramCounter(emu)), `frame ${i}`);
	}

	for(const [buttons, color] of [[Button.A, 0x01], [Button.B, 0x02], [Button.Start, 0x08], [Button.Up, 0x10], [Button.A | Button.Start, 0x09]]) {
		emu.setController(0, buttons);
		runFrames(emu, 3);
		assert.equal(centerColor(emu), paletteColor(color), `buttons ${buttons}`);
	}

	//Up+Down at the same time is not possible on a real controller: both are ignored by default
	emu.setController(0, Button.Up | Button.Down | Button.A);
	runFrames(emu, 3);
	assert.equal(centerColor(emu), paletteColor(0x01));

	//The 2nd controller must not affect the 1st
	emu.setController(0, 0);
	emu.setController(1, Button.A);
	runFrames(emu, 3);
	assert.equal(centerColor(emu), idleColor(getProgramCounter(emu)));

	const frameId = emu.frameId;
	runFrames(emu, 1);
	assert.equal(emu.frameId, frameId + 1);
	emu.destroy();
});

test('produces audio at the requested sample rate', async () => {
	const emu = await createEmulator();
	emu.loadRom(rom, 'test.nes');
	runFrames(emu, 30);

	for(const sampleRate of [48000, 44100]) {
		emu.sampleRate = sampleRate;
		runFrames(emu, 10);

		let sampleCount = 0;
		let min = 0;
		let max = 0;
		for(let i = 0; i < 120; i++) {
			runFrames(emu, 1);
			const audio = emu.getAudio();
			assert.equal(audio.length % 2, 0);
			sampleCount += audio.length / 2;
			for(const sample of audio) {
				min = Math.min(min, sample);
				max = Math.max(max, sample);
			}
		}

		const expected = sampleRate / emu.fps * 120;
		assert.ok(Math.abs(sampleCount - expected) < 4, `${sampleCount} samples at ${sampleRate}Hz, expected ${expected}`);
		assert.ok(max > 500 && min < -500, 'the test program plays a tone');
	}
	emu.destroy();
});

test('audio queue feedback adjusts the output rate', async () => {
	const countSamples = async (queueMs) => {
		const emu = await createEmulator();
		emu.loadRom(rom, 'test.nes');
		let count = 0;
		for(let i = 0; i < 600; i++) {
			emu.setAudioQueueMs(queueMs);
			runFrames(emu, 1);
			count += emu.getAudio().length / 2;
		}
		emu.destroy();
		return count;
	};

	//Target is 60ms by default: a queue that is too small must make the core produce more samples, and vice versa
	const low = await countSamples(20);
	const normal = await countSamples(60);
	const high = await countSamples(120);
	assert.ok(low > normal + 100, `${low} > ${normal}`);
	assert.ok(high < normal - 100, `${high} < ${normal}`);
});

test('save states restore the exact state', async () => {
	const emu = await createEmulator();
	assert.equal(emu.saveState(), null);
	emu.loadRom(rom, 'test.nes');
	runFrames(emu, 40);

	const record = () => {
		const frames = [];
		for(let i = 0; i < 40; i++) {
			emu.setController(0, i % 7 === 3 ? Button.B : 0);
			runFrames(emu, 1);
			frames.push([emu.frameCount, hashFrame(emu)]);
		}
		return frames;
	};

	const state = emu.saveState();
	assert.ok(state.length > 500);
	const expected = record();
	runFrames(emu, 100);

	assert.equal(emu.loadState(state), true);
	assert.deepEqual(record(), expected);

	assert.equal(emu.loadState(new Uint8Array([1, 2, 3, 4])), false);
	emu.destroy();
});

test('battery saves survive a reload', async () => {
	const emu = await createEmulator();
	emu.loadRom(rom, 'test.nes');
	runFrames(emu, 100);

	const saves = emu.getSaveFiles();
	assert.deepEqual(Object.keys(saves), ['test.sav']);
	assert.equal(saves['test.sav'].length, 0x2000);
	const counter = saves['test.sav'][0];
	assert.ok(counter > 90 && counter <= 100);
	emu.destroy();

	//Without the save data, the program starts over
	const fresh = await createEmulator();
	fresh.loadRom(rom, 'test.nes');
	runFrames(fresh, 10);
	assert.ok(getProgramCounter(fresh) <= 10);
	fresh.destroy();

	const restored = await createEmulator();
	restored.setSaveFiles(saves);
	restored.loadRom(rom, 'test.nes');
	runFrames(restored, 10);
	const restoredCounter = getProgramCounter(restored);
	assert.ok(restoredCounter > counter && restoredCounter <= counter + 10);
	assert.equal(centerColor(restored), idleColor(restoredCounter));
	restored.destroy();
});

test('reset and power cycle', async () => {
	const emu = await createEmulator();
	emu.loadRom(rom, 'test.nes');
	runFrames(emu, 50);
	assert.ok(emu.frameCount >= 50);

	emu.powerCycle();
	runFrames(emu, 5);
	assert.ok(emu.frameCount <= 6, 'power cycling restarts the console');

	emu.reset();
	runFrames(emu, 20);
	assert.equal(centerColor(emu), idleColor(getProgramCounter(emu)));
	emu.destroy();
});

test('pausing stops the emulation', async () => {
	const emu = await createEmulator();
	emu.loadRom(rom, 'test.nes');
	runFrames(emu, 5);

	emu.paused = true;
	assert.equal(emu.paused, true);
	const frameCount = emu.frameCount;
	assert.equal(emu.runFrame(), false);
	assert.equal(emu.frameCount, frameCount);

	emu.paused = false;
	runFrames(emu, 1);
	assert.equal(emu.frameCount, frameCount + 1);
	emu.destroy();
});

test('rewind plays the game backwards', async () => {
	const emu = await createEmulator({ options: { rewindBufferSize: 16 } });
	emu.loadRom(rom, 'test.nes');
	runFrames(emu, 300);
	const counter = getProgramCounter(emu);

	emu.rewinding = true;
	assert.equal(emu.rewinding, true);
	//The color changes every 8 frames, in a 16-step cycle: while rewinding, the sequence must go backwards
	const cycle = Array.from({ length: 16 }, (_, n) => idleColor(n * 8));
	const isPreviousStep = (from, to) => cycle.some((color, n) => color === from && cycle[(n + 15) % 16] === to);
	let previousColor = null;
	let changeCount = 0;
	for(let i = 0; i < 120; i++) {
		runFrames(emu, 1);
		const color = centerColor(emu);
		if(previousColor !== null && color !== previousColor) {
			assert.ok(isPreviousStep(previousColor, color), `frame ${i}: ${previousColor.toString(16)} => ${color.toString(16)}`);
			changeCount++;
		}
		previousColor = color;
	}
	assert.ok(changeCount >= 8, `${changeCount} color changes`);

	emu.rewinding = false;
	runFrames(emu, 2);
	assert.equal(emu.rewinding, false);
	const rewoundCounter = getProgramCounter(emu);
	assert.ok(((counter - rewoundCounter) & 0xFF) > 60, `went back from ${counter} to ${rewoundCounter}`);
	emu.destroy();
});

test('video filters change the size of the picture', async () => {
	const emu = await createEmulator();
	emu.loadRom(rom, 'test.nes');
	runFrames(emu, 20);

	for(const [filter, width, height] of [[VideoFilter.NtscBlargg, 602, 480], [VideoFilter.NtscBisqwit, 512, 480], [VideoFilter.HQ2x, 512, 480], [VideoFilter.xBRZ3x, 768, 720], [VideoFilter.None, 256, 240]]) {
		emu.setOption('videoFilter', filter);
		runFrames(emu, 2);
		assert.deepEqual([emu.frameWidth, emu.frameHeight], [width, height]);
		assert.equal(emu.getFrame().length, width * height * 4);
	}
	assert.equal(centerColor(emu), idleColor(getProgramCounter(emu)));

	emu.setOptions({ overscanTop: 8, overscanBottom: 8 });
	runFrames(emu, 2);
	assert.deepEqual([emu.frameWidth, emu.frameHeight], [256, 224]);
	emu.destroy();
});

test('custom palettes are applied', async () => {
	const emu = await createEmulator();
	emu.loadRom(rom, 'test.nes');
	const palette = Array.from({ length: 64 }, (_, i) => 0x102030 + i);
	emu.setPalette(palette);
	emu.setController(0, Button.A);
	runFrames(emu, 5);
	assert.equal(centerColor(emu), palette[1]);
	assert.throws(() => emu.setPalette([1, 2, 3]), MesenError);
	emu.destroy();
});

test('options', async () => {
	const emu = await createEmulator({ options: { removeSpriteLimit: true, region: 2 } });
	const options = emu.getOptions();
	assert.equal(options.removeSpriteLimit, 1);
	assert.equal(options.region, 2);
	assert.equal(options.sampleRate, 48000);
	assert.equal(options.masterVolume, 100);

	emu.setOption('brightness', -25);
	assert.equal(emu.getOption('brightness'), -25);
	emu.setOption('panningSquare1', -50);
	assert.equal(emu.getOption('panningSquare1'), -50);
	emu.setOption('masterVolume', 500);
	assert.equal(emu.getOption('masterVolume'), 100, 'values are clamped to the valid range');

	assert.throws(() => emu.setOption('doesNotExist', 1), MesenError);
	assert.throws(() => emu.getOption('doesNotExist'), MesenError);

	//PAL region: 50 fps
	emu.loadRom(rom, 'test.nes');
	assert.equal(emu.romInfo.region, 'PAL');
	assert.ok(Math.abs(emu.fps - 50.007) < 0.001);
	emu.destroy();
});

test('cheat codes', async () => {
	const emu = await createEmulator();
	emu.loadRom(rom, 'test.nes');
	runFrames(emu, 5);

	assert.equal(emu.addCheat('NOT A CODE'), false);
	assert.equal(emu.addCheat('SXIOPO'), true);
	assert.equal(emu.addCheat('74C9E5D3'), true);

	//The program does "AND #$3F" on the buttons at $C058: changing the operand to $02 makes the A button's bit ignored
	const andOperand = 0xC000 + rom.indexOf(0x29, 16) - 16 + 1;
	assert.equal(rom[andOperand - 0xC000 + 16], 0x3F);
	emu.clearCheats();
	assert.equal(emu.addCheat(andOperand.toString(16) + ':02'), true);
	emu.setController(0, Button.A | Button.B);
	runFrames(emu, 3);
	assert.equal(centerColor(emu), paletteColor(0x02));

	emu.clearCheats();
	runFrames(emu, 3);
	assert.equal(centerColor(emu), paletteColor(0x03));
	emu.destroy();
});

test('files', async () => {
	const emu = await createEmulator();
	const data = new Uint8Array([1, 2, 3, 250]);
	emu.writeFile('Firmware/test.bin', data);
	emu.writeFile('HdPacks/Game/sub/hires.txt', new Uint8Array(0));
	assert.deepEqual(emu.readFile('Firmware/test.bin'), data);
	assert.equal(emu.readFile('Firmware/missing.bin'), null);
	assert.deepEqual(emu.listFiles('Firmware'), ['Firmware/test.bin']);
	assert.deepEqual(emu.listFiles('HdPacks'), ['HdPacks/Game/sub/hires.txt']);
	assert.deepEqual(emu.readFile('HdPacks/Game/sub/hires.txt'), new Uint8Array(0));

	assert.equal(emu.deleteFile('Firmware/test.bin'), true);
	assert.equal(emu.deleteFile('Firmware/test.bin'), false);
	assert.equal(emu.readFile('Firmware/test.bin'), null);

	//Paths can't point outside the core's folder
	assert.throws(() => emu.writeFile('../outside.bin', data), MesenError);
	assert.equal(emu.readFile('Saves/../../etc/passwd'), null);
	emu.destroy();
});

test('loads games from zip archives and applies patches', async () => {
	const emu = await createEmulator();
	const info = emu.loadRom(buildZip('inside.nes', rom), 'archive.zip');
	assert.equal(info.name, 'inside.nes');
	assert.equal(info.mapper, 0);
	emu.setController(0, Button.A);
	runFrames(emu, 20);
	assert.equal(centerColor(emu), paletteColor(0x01));

	//IPS patch that replaces the "AND #$3F" operand with $02 (same change as in the cheat code test)
	const offset = rom.indexOf(0x29, 16) + 1;
	const patch = new Uint8Array([0x50, 0x41, 0x54, 0x43, 0x48, offset >> 16, (offset >> 8) & 0xFF, offset & 0xFF, 0, 1, 0x02, 0x45, 0x4F, 0x46]);
	emu.loadRom(rom, 'test.nes', { patch });
	emu.setController(0, Button.A | Button.B);
	runFrames(emu, 20);
	assert.equal(centerColor(emu), paletteColor(0x02));
	emu.destroy();
});

test('reports errors', async () => {
	const messages = [];
	const emu = await createEmulator({ onMessage: (message) => messages.push(message) });

	assert.throws(() => emu.loadRom(new Uint8Array(1000), 'bad.nes'), (e) => e instanceof MesenError && /bad\.nes/.test(e.message));
	assert.equal(emu.isRunning, false);
	assert.ok(messages.some((message) => message.includes('bad.nes')));

	//Files with an unknown extension are identified by their content
	assert.equal(emu.loadRom(rom, 'test.bin').format, 'iNes');

	//FDS games need the BIOS: the error must tell which file is missing
	const fds = new Uint8Array(16 + 65500);
	fds.set([0x46, 0x44, 0x53, 0x1A, 1]);
	assert.throws(() => emu.loadRom(fds, 'game.fds'), (e) => e instanceof MesenError && e.missingFirmware.fileName === 'disksys.rom' && e.missingFirmware.size === 0x2000);
	emu.destroy();
});

test('run-ahead shows the game\'s future frames', async () => {
	const emu = await createEmulator({ options: { runAheadFrames: 2 } });
	emu.loadRom(rom, 'test.nes');
	runFrames(emu, 30);

	//The picture must always be 2 frames ahead of the game's state (the color changes every 8 frames)
	for(let i = 0; i < 32; i++) {
		runFrames(emu, 1);
		assert.equal(centerColor(emu), idleColor(getProgramCounter(emu) + 2), `frame ${i}`);
	}

	emu.setController(0, Button.A);
	runFrames(emu, 1);
	assert.equal(centerColor(emu), paletteColor(0x01));
	emu.destroy();
});

test('plays music files', async () => {
	//Minimal NSF: 2 songs, with init and play routines that return immediately
	const nsf = new Uint8Array(0x80 + 2);
	nsf.set([0x4E, 0x45, 0x53, 0x4D, 0x1A, 1, 2, 1, 0x00, 0x80, 0x00, 0x80, 0x01, 0x80]);
	nsf.set(Buffer.from('Test tune'), 0x0E);
	nsf.set([0x1A, 0x41], 0x6E);
	nsf.set([0x60, 0x60], 0x80);

	const emu = await createEmulator();
	const info = emu.loadRom(nsf, 'music.nsf');
	assert.equal(info.format, 'Nsf');
	assert.equal(info.isMusicFile, true);
	runFrames(emu, 10);

	let track = emu.getAudioTrackInfo();
	assert.equal(track.gameTitle, 'Test tune');
	assert.equal(track.trackCount, 2);
	assert.equal(track.trackNumber, 1);

	emu.selectAudioTrack(1);
	runFrames(emu, 10);
	track = emu.getAudioTrackInfo();
	assert.equal(track.trackNumber, 2);

	//The player's interface is drawn on the picture
	assert.ok(new Set(new Uint32Array(emu.getFrame().slice().buffer)).size > 2);

	emu.loadRom(rom, 'test.nes');
	assert.equal(emu.getAudioTrackInfo(), null);
	emu.destroy();
});

test('loads HD packs', async () => {
	const png = (width, height, rgba) => {
		const chunk = (type, data) => {
			const body = Buffer.concat([Buffer.from(type), data]);
			const out = Buffer.alloc(body.length + 8);
			out.writeUInt32BE(data.length, 0);
			body.copy(out, 4);
			out.writeUInt32BE(zlib.crc32(body), body.length + 4);
			return out;
		};
		const header = Buffer.alloc(13);
		header.writeUInt32BE(width, 0);
		header.writeUInt32BE(height, 4);
		header.set([8, 6, 0, 0, 0], 8);
		const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 4, Buffer.from(rgba))]);
		const pixels = Buffer.concat(Array.from({ length: height }, () => row));
		return Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
	};

	const emu = await createEmulator();
	emu.writeFile('HdPacks/test/hires.txt', Buffer.from('<ver>106\n<scale>2\n<background>bg.png,1.0\n'));
	emu.writeFile('HdPacks/test/bg.png', png(512, 480, [200, 40, 20, 255]));
	emu.loadRom(rom, 'test.nes');
	runFrames(emu, 20);

	//The pack's scale is applied, and its background replaces the game's background color
	assert.deepEqual([emu.frameWidth, emu.frameHeight], [512, 480]);
	assert.equal(centerColor(emu), 0xC82814);

	emu.setOption('enableHdPacks', false);
	emu.loadRom(rom, 'test.nes');
	runFrames(emu, 20);
	assert.deepEqual([emu.frameWidth, emu.frameHeight], [256, 240]);
	emu.destroy();
});

test('instances are independent', async () => {
	const first = await createEmulator();
	const second = await createEmulator();
	first.loadRom(rom, 'test.nes');
	second.loadRom(rom, 'test.nes');
	runFrames(first, 60);
	runFrames(second, 20);
	assert.equal(getProgramCounter(first) - getProgramCounter(second), 40);
	first.destroy();
	runFrames(second, 1);
	second.destroy();
});
