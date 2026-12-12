// Audio output for the Mesen NES player: plays the 16-bit stereo samples posted by the main thread.
// Loaded by mesen-nes-player.js with audioContext.audioWorklet.addModule().

class MesenNesAudioProcessor extends AudioWorkletProcessor {
	constructor(options) {
		super();

		const config = options.processorOptions || {};
		//Playback starts once this many sample frames are queued, to absorb timing jitter
		this.targetFrames = config.targetFrames || 2048;
		//When more than this is queued (e.g. fast forward), the oldest audio is dropped
		this.maxFrames = config.maxFrames || this.targetFrames * 4;

		let capacity = 1;
		while(capacity < this.maxFrames * 2) {
			capacity *= 2;
		}
		this.mask = capacity - 1;
		this.left = new Float32Array(capacity);
		this.right = new Float32Array(capacity);
		this.readPos = 0;
		this.writePos = 0;
		this.queued = 0;

		this.started = false;
		this.playedFrames = 0;
		this.droppedFrames = 0;
		this.underruns = 0;
		this.blockCount = 0;

		this.port.onmessage = (e) => {
			const data = e.data;
			if(data instanceof Int16Array) {
				this.push(data);
			} else if(data && data.type === 'reset') {
				this.readPos = this.writePos = this.queued = 0;
				this.started = false;
			}
		};
	}

	push(samples) {
		const frames = samples.length >> 1;
		const left = this.left;
		const right = this.right;
		const mask = this.mask;
		let pos = this.writePos;
		for(let i = 0; i < frames; i++) {
			left[pos] = samples[i * 2] / 32768;
			right[pos] = samples[i * 2 + 1] / 32768;
			pos = (pos + 1) & mask;
		}
		this.writePos = pos;
		this.queued += frames;

		if(this.queued > this.maxFrames) {
			//Too much audio is queued: skip ahead to get back to the target latency
			const drop = this.queued - this.targetFrames;
			this.readPos = (this.readPos + drop) & mask;
			this.queued -= drop;
			this.droppedFrames += drop;
		}
	}

	process(inputs, outputs) {
		const output = outputs[0];
		const outLeft = output[0];
		const outRight = output[1] || outLeft;
		const length = outLeft.length;

		if(!this.started && this.queued >= this.targetFrames) {
			this.started = true;
		}

		if(this.started) {
			const count = Math.min(length, this.queued);
			const left = this.left;
			const right = this.right;
			const mask = this.mask;
			let pos = this.readPos;
			for(let i = 0; i < count; i++) {
				outLeft[i] = left[pos];
				outRight[i] = right[pos];
				pos = (pos + 1) & mask;
			}
			this.readPos = pos;
			this.queued -= count;
			this.playedFrames += count;

			if(count < length) {
				//Ran out of audio: output silence until enough is queued again
				this.started = false;
				this.underruns++;
			}
		}

		//Report the playback position every 4 blocks (~10ms), used to estimate the queue's size
		if((++this.blockCount & 3) === 0) {
			this.port.postMessage({
				played: this.playedFrames,
				dropped: this.droppedFrames,
				underruns: this.underruns,
				started: this.started,
				time: currentTime
			});
		}
		return true;
	}
}

registerProcessor('mesen-nes-audio', MesenNesAudioProcessor);
