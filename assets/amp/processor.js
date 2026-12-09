import createNamModule from './nam.js';
import {NamWasmModule} from './NamWasmModule.js';

class GuitarAmp extends AudioWorkletProcessor {
  constructor() {
    super();
    this.port.onmessage = async ({data}) => {
      if (data.type === 'dispose') {
        this.disposed = true;
        if (this.amp) {
          this.amp.destroyInstance(this.id);
          this.amp.dispose();
          this.amp = null;
        }
        return;
      }
      try {
        const module = await createNamModule({wasmBinary: data.bytes, locateFile: name => name});
        if (this.disposed) return;
        const amp = NamWasmModule.fromModule(module);
        amp.setSampleRate(sampleRate);
        const id = amp.createInstance();
        if (!amp.loadModel(id, data.model)) {
          amp.destroyInstance(id);
          amp.dispose();
          throw new Error('The NAM engine rejected the model');
        }
        this.amp = amp;
        this.id = id;
        this.port.postMessage({ready: true});
      } catch (error) {
        this.port.postMessage({error: error.message});
      }
    };
  }

  process(inputs, outputs) {
    if (this.disposed) return false;
    const input = inputs[0][0];
    const output = outputs[0][0];
    if (input && this.amp) this.amp.process(this.id, input, output);
    return true;
  }
}

registerProcessor('puppy-nam-amp', GuitarAmp);
