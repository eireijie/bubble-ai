// Smart Turn (pipecat-ai, BSD-2) in a thread of its own: is someone done, by how the last seconds sound?
import * as runtime from "onnxruntime-web/wasm";
import wasm from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";
import { BANDS, features, STEPS } from "./features.ts";

export type Ask = { load: string } | { id: number; sound: Float32Array };
export type Answer = { ready: boolean } | { id: number; done: number | null };

/** The little of ONNX Runtime that's used here. */
interface Session { inputNames: readonly string[]; outputNames: readonly string[]; run(feeds: Record<string, unknown>): Promise<Record<string, { data: ArrayLike<number> }>> }
const ort = runtime as unknown as {
  env: { wasm: { numThreads: number; wasmPaths: { wasm: string } } };
  InferenceSession: { create(model: Uint8Array): Promise<Session> };
  Tensor: new (type: "float32", data: Float32Array, dims: number[]) => unknown;
};

// more need a page that's shut off from others, which Bubble's isn't
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = { wasm };
let model: Promise<Session> | null = null;
const tell = (a: Answer) => (self as unknown as Worker).postMessage(a);

self.onmessage = async ({ data }: MessageEvent<Ask>) => {
  if ("load" in data) {
    model = fetch(data.load).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(`${r.status}`)))).then((b) => ort.InferenceSession.create(new Uint8Array(b)));
    return model.then(() => tell({ ready: true }), () => tell({ ready: false }));
  }
  try {
    const m = await model!;
    const out = await m.run({ [m.inputNames[0]!]: new ort.Tensor("float32", features(data.sound), [1, BANDS, STEPS]) });
    tell({ id: data.id, done: Number(out[m.outputNames[0]!]!.data[0]) });
  } catch {
    tell({ id: data.id, done: null });
  }
};
