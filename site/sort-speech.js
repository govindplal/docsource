// Whisper, run in a worker so the sort page stays responsive while it listens.
// The page sends 16 kHz mono audio; this sends back what's said in it.

import { pipeline, env } from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2";

env.allowLocalModels = false;

// WebGPU leaves the CPU free for Gemini Nano; without it, a smaller model on the CPU
const MODELS = {
  small: { id: "onnx-community/whisper-small", webgpu: { encoder_model: "fp32", decoder_model_merged: "q4" }, wasm: "q8" },
  base: { id: "onnx-community/whisper-base", webgpu: { encoder_model: "fp32", decoder_model_merged: "q4" }, wasm: "q8" },
};

let asr = null;
let label = "";

async function load({ model, device }) {
  const spec = MODELS[model] || MODELS.small;
  const files = {};
  asr = await pipeline("automatic-speech-recognition", spec.id, {
    device,
    dtype: device === "webgpu" ? spec.webgpu : spec.wasm,
    progress_callback: (p) => {
      if (p.status === "progress" && p.file && p.total) {
        files[p.file] = [p.loaded || 0, p.total];
        let loaded = 0, total = 0;
        for (const [l, t] of Object.values(files)) { loaded += l; total += t; }
        postMessage({ type: "progress", loaded, total });
      }
    },
  });
  label = `${spec.id.split("/")[1]} on ${device === "webgpu" ? "the GPU" : "the CPU"}`;
  // A second of silence warms the model up so the first real post isn't slow
  await asr(new Float32Array(16000), { language: "english" });
  return label;
}

// Share of letters outside the Latin alphabet: Malayalam, Hindi, Tamil and so on
function nonLatinShare(text) {
  const letters = text.match(/\p{L}/gu) || [];
  if (!letters.length) return 0;
  return letters.filter((c) => !/\p{Script=Latin}/u.test(c)).length / letters.length;
}

// Whisper fills music and silence with "you", "Thank you" or "[Music]": that isn't speech
function meaningful(text) {
  const rest = text.toLowerCase()
    .replace(/\[[^\]]*\]|\([^)]*\)|[♪♫]/g, " ")
    .replace(/\b(music|you|thank you|thanks for watching|applause|laughter|so|okay|oh)\b/g, " ");
  return (rest.match(/\p{L}+/gu) || []).length >= 3;
}

async function transcribe(audio) {
  const opts = { chunk_length_s: 30, stride_length_s: 5 };
  let said = (await asr(audio, { ...opts, task: "transcribe" })).text.trim();
  if (!meaningful(said)) said = "";
  // Gemini Nano reads English best, so it also gets an English version of other languages
  let english = said;
  if (said && nonLatinShare(said) > 0.3) {
    english = (await asr(audio, { ...opts, task: "translate" })).text.trim();
  }
  return { said, english };
}

let chain = Promise.resolve();

onmessage = (event) => {
  const msg = event.data;
  chain = chain.then(async () => {
    try {
      if (msg.type === "load") {
        postMessage({ type: "loaded", id: msg.id, label: await load(msg) });
      } else if (msg.type === "transcribe") {
        postMessage({ type: "done", id: msg.id, ...(await transcribe(msg.audio)) });
      }
    } catch (e) {
      postMessage({ type: "error", id: msg.id, error: String(e?.message || e).slice(0, 300) });
    }
  });
};
