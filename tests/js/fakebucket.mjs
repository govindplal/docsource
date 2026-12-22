// A small in-memory R2 bucket for tests
export class FakeBucket {
  constructor(files = {}) { this.files = new Map(Object.entries(files).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)])); }
  async get(key) {
    if (!this.files.has(key)) return null;
    const v = this.files.get(key);
    return { body: new Blob([v]).stream(), httpMetadata: { contentType: "x" }, json: async () => JSON.parse(v), text: async () => v, arrayBuffer: async () => new TextEncoder().encode(v).buffer };
  }
  async put(key, value) {
    if (value instanceof ReadableStream) value = await new Response(value).text();
    else if (value instanceof ArrayBuffer) value = new TextDecoder().decode(value);
    this.files.set(key, String(value));
  }
  async delete(keys) { for (const k of [].concat(keys)) this.files.delete(k); }
  async list({ prefix = "", limit = 1000 } = {}) {
    return { objects: [...this.files.keys()].filter((k) => k.startsWith(prefix)).slice(0, limit).map((key) => ({ key })), truncated: false };
  }
  json(key) { return this.files.has(key) ? JSON.parse(this.files.get(key)) : undefined; }
}
