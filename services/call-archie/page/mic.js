// Turns the microphone into 16 kHz 16-bit mono, 20 ms at a time.
class Mic extends AudioWorkletProcessor {
  constructor() {
    super();
    this.step = sampleRate / 16000;
    this.position = 0;
    this.out = new Int16Array(320);
    this.filled = 0;
    this.sum = 0;
    this.count = 0;
  }

  process([input]) {
    const samples = input[0];
    if (!samples) return true;
    // Averaging each step's samples is enough of a low-pass filter for speech.
    for (const sample of samples) {
      this.sum += sample;
      this.count += 1;
      this.position += 1;
      if (this.position < this.step) continue;
      this.position -= this.step;
      this.out[this.filled++] = Math.max(-1, Math.min(1, this.sum / this.count)) * 32767;
      this.sum = 0;
      this.count = 0;
      if (this.filled === this.out.length) {
        this.port.postMessage(this.out.buffer.slice(0));
        this.filled = 0;
      }
    }
    return true;
  }
}
registerProcessor("mic", Mic);
