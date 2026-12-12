// Builds a small NES program used by the tests (so that no game needs to be distributed with them).
//
// What the program does:
//  - On power on: reads the frame counter's initial value from battery-backed RAM ($6000),
//    then plays a constant tone on the first square channel.
//  - On every frame (NMI): increments the frame counter and stores it to $6000, reads controller 1,
//    then sets the screen's color:
//      - any of A/B/Select/Start/Up/Down held: palette color = the buttons' bits (A=$01, B=$02, Start=$08, Up=$10...)
//      - otherwise: palette color = $20 + ((frame counter / 8) & $0F)

const NesPalette = [
	0x666666, 0x002A88, 0x1412A7, 0x3B00A4, 0x5C007E, 0x6E0040, 0x6C0600, 0x561D00,
	0x333500, 0x0B4800, 0x005200, 0x004F08, 0x00404D, 0x000000, 0x000000, 0x000000,
	0xADADAD, 0x155FD9, 0x4240FF, 0x7527FE, 0xA01ACC, 0xB71E7B, 0xB53120, 0x994E00,
	0x6B6D00, 0x388700, 0x0C9300, 0x008F32, 0x007C8D, 0x000000, 0x000000, 0x000000,
	0xFFFEFF, 0x64B0FF, 0x9290FF, 0xC676FF, 0xF36AFF, 0xFE6ECC, 0xFE8170, 0xEA9E22,
	0xBCBE00, 0x88D800, 0x5CE430, 0x45E082, 0x48CDDE, 0x4F4F4F, 0x000000, 0x000000,
	0xFFFEFF, 0xC0DFFF, 0xD3D2FF, 0xE8C8FF, 0xFBC2FF, 0xFEC4EA, 0xFECCC5, 0xF7D8A5,
	0xE4E594, 0xCFEF96, 0xBDF4AB, 0xB3F3CC, 0xB5EBF2, 0xB8B8B8, 0x000000, 0x000000
];

/** Returns the 0xRRGGBB color the emulator displays (with its default palette) for a NES palette index. */
export function paletteColor(index) {
	return NesPalette[index & 0x3F];
}

/** Color the test program displays on a given frame when no button is held. */
export function idleColor(frameCounter) {
	return paletteColor(0x20 + ((frameCounter >> 3) & 0x0F));
}

const PrgStart = 0xC000;

function assemble(source) {
	//source: list of bytes, { label }, { rel: label } (branch offset) and { abs: label } (16-bit address)
	const labels = {};
	let address = PrgStart;
	for(const item of source) {
		if(typeof item === 'number') {
			address++;
		} else if(item.label) {
			labels[item.label] = address;
		} else {
			address += item.abs ? 2 : 1;
		}
	}

	const bytes = [];
	for(const item of source) {
		if(typeof item === 'number') {
			bytes.push(item);
		} else if(item.rel) {
			const offset = labels[item.rel] - (PrgStart + bytes.length + 1);
			if(offset < -128 || offset > 127) {
				throw new Error('Branch out of range: ' + item.rel);
			}
			bytes.push(offset & 0xFF);
		} else if(item.abs) {
			bytes.push(labels[item.abs] & 0xFF, labels[item.abs] >> 8);
		}
	}
	return { bytes, labels };
}

export function buildTestRom({ battery = true } = {}) {
	const program = [
		{ label: 'reset' },
		0x78,                         // SEI
		0xD8,                         // CLD
		0xA2, 0xFF,                   // LDX #$FF
		0x9A,                         // TXS
		0xAD, 0x00, 0x60,             // LDA $6000   (frame counter saved by the previous session)
		0x85, 0x10,                   // STA $10
		{ label: 'vblank1' },
		0x2C, 0x02, 0x20,             // BIT $2002
		0x10, { rel: 'vblank1' },     // BPL vblank1
		{ label: 'vblank2' },
		0x2C, 0x02, 0x20,             // BIT $2002
		0x10, { rel: 'vblank2' },     // BPL vblank2
		0xA9, 0x01,                   // LDA #$01
		0x8D, 0x15, 0x40,             // STA $4015   (enable square 1)
		0xA9, 0xBF,                   // LDA #$BF
		0x8D, 0x00, 0x40,             // STA $4000   (50% duty, constant volume 15)
		0xA9, 0x08,                   // LDA #$08
		0x8D, 0x01, 0x40,             // STA $4001   (no sweep)
		0xA9, 0xFD,                   // LDA #$FD
		0x8D, 0x02, 0x40,             // STA $4002   (period low: ~440Hz)
		0xA9, 0x00,                   // LDA #$00
		0x8D, 0x03, 0x40,             // STA $4003
		0xA9, 0x80,                   // LDA #$80
		0x8D, 0x00, 0x20,             // STA $2000   (enable NMI)
		{ label: 'forever' },
		0x4C, { abs: 'forever' },     // JMP forever

		{ label: 'nmi' },
		0xE6, 0x10,                   // INC $10
		0xA5, 0x10,                   // LDA $10
		0x8D, 0x00, 0x60,             // STA $6000
		0xA9, 0x01,                   // LDA #$01
		0x8D, 0x16, 0x40,             // STA $4016   (strobe the controllers)
		0xA9, 0x00,                   // LDA #$00
		0x8D, 0x16, 0x40,             // STA $4016
		0xA2, 0x08,                   // LDX #$08
		{ label: 'readButton' },
		0xAD, 0x16, 0x40,             // LDA $4016
		0x4A,                         // LSR A
		0x66, 0x11,                   // ROR $11     (A ends up in bit 0, Right in bit 7)
		0xCA,                         // DEX
		0xD0, { rel: 'readButton' },  // BNE readButton
		0xAD, 0x02, 0x20,             // LDA $2002
		0xA9, 0x3F,                   // LDA #$3F
		0x8D, 0x06, 0x20,             // STA $2006
		0xA9, 0x00,                   // LDA #$00
		0x8D, 0x06, 0x20,             // STA $2006   (address = $3F00: background color)
		0xA5, 0x11,                   // LDA $11
		0x29, 0x3F,                   // AND #$3F
		0xD0, { rel: 'setColor' },    // BNE setColor
		0xA5, 0x10,                   // LDA $10
		0x4A, 0x4A, 0x4A,             // LSR A (x3)
		0x29, 0x0F,                   // AND #$0F
		0x09, 0x20,                   // ORA #$20
		{ label: 'setColor' },
		0x8D, 0x07, 0x20,             // STA $2007
		0xA9, 0x00,                   // LDA #$00
		0x8D, 0x06, 0x20,             // STA $2006
		0x8D, 0x06, 0x20,             // STA $2006   (address = $0000, so the background color is displayed)
		{ label: 'irq' },
		0x40                          // RTI
	];

	const { bytes, labels } = assemble(program);

	const prgSize = 0x4000;
	const chrSize = 0x2000;
	const rom = new Uint8Array(16 + prgSize + chrSize);
	rom.set([0x4E, 0x45, 0x53, 0x1A, 1, 1, battery ? 0x02 : 0x00, 0x00]);
	rom.set(bytes, 16);

	const vectors = 16 + prgSize - 6;
	rom.set([labels.nmi & 0xFF, labels.nmi >> 8, labels.reset & 0xFF, labels.reset >> 8, labels.irq & 0xFF, labels.irq >> 8], vectors);
	return rom;
}
