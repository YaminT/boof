import { describe, expect, it } from "vitest";
import { MAX_EXCERPT_SOURCE_BYTES, readExcerptSource, looksSecret } from "./excerpt.js";

// Every canary below is an obviously fake placeholder assembled at runtime so no scanner flags this
// file itself. None is a real credential.
const fill = (c: string, n: number) => c.repeat(n);
const canaries: Record<string, string> = {
  "github classic": `const t = "ghp_${fill("A1", 18)}";`,
  "github oauth": `x = 'gho_${fill("Z9", 18)}'`,
  "github fine-grained": `use("github_pat_${fill("Q", 30)}_${fill("w", 10)}")`,
  "slack bot": `slack("xoxb-${fill("1", 12)}-${fill("F", 12)}")`,
  "slack user": `slack("xoxp-${fill("2", 12)}-FAKEFAKEFAKE")`,
  "aws access key": `id = "AKIA${fill("F", 16)}"`,
  "google api key": `key: "AIza${fill("f", 35)}"`,
  jwt: `const j = "eyJ${fill("a", 12)}.eyJ${fill("b", 12)}.${fill("c", 12)}";`,
  bearer: `headers.authorization = \`Bearer ${fill("fakefake", 4)}\``,
  "long hex in token name": `const authToken = "${fill("ab", 32)}";`,
  "base64 in token name": `clientSecret: "${fill("QUJD", 12)}=="`,
  "unquoted token assignment": `ACCESS_TOKEN=${fill("fake", 8)}`,
  pem: "-----BEGIN PRIVATE KEY-----",
  "pem rsa": "-----BEGIN RSA PRIVATE KEY-----",
  "anthropic key": `k = "sk-ant-${fill("fake", 6)}"`,
  "generic sk key": `k = "sk-${fill("fake", 8)}"`,
  "stripe live": `k = "sk_live_${fill("fake", 8)}"`,
  "password literal": `const password = "hunter22-not-real"`,
  "standalone long mixed token": `call("${fill("a1B2", 12)}")`,
};

describe("excerpt credential screening", () => {
  for (const [name, text] of Object.entries(canaries))
    it(`rejects ${name}`, () => expect(looksSecret(text)).toBe(true));

  it("allows ordinary source", () => {
    for (const text of [
      `export const markup = "<img>";`,
      `import { tokenize } from "./lexer.js";`,
      `const tokenCount = 3;`,
      `function authorize(user: User): boolean { return true }`,
      `// handler for /api/v1/projects/{projectId}/tasks/{taskId}/diff`,
    ])
      expect(looksSecret(text)).toBe(false);
  });
});

function fakeHandle(opts: {
  sizes: number[]; // successive stat sizes
  ino?: number[];
  content: Buffer;
  onRead?: () => void;
}) {
  let stats = 0;
  let reads = 0;
  let readBytes = 0;
  return {
    get reads() {
      return reads;
    },
    get readBytes() {
      return readBytes;
    },
    async stat() {
      const i = Math.min(stats++, opts.sizes.length - 1);
      return {
        dev: 1,
        ino: opts.ino?.[Math.min(i, opts.ino.length - 1)] ?? 7,
        size: opts.sizes[i]!,
        nlink: 1,
        isFile: () => true,
      };
    },
    async read(buffer: Uint8Array, offset: number, length: number, position: number) {
      reads++;
      opts.onRead?.();
      const slice = opts.content.subarray(position, position + length);
      buffer.set(slice, offset);
      readBytes += slice.length;
      return { bytesRead: slice.length };
    },
  };
}

describe("bounded excerpt source read", () => {
  it("reads a normal file fully", async () => {
    const content = Buffer.from("hello world");
    const bytes = await readExcerptSource(fakeHandle({ sizes: [11, 11], content }));
    expect(bytes.toString()).toBe("hello world");
  });

  it("never reads more than admitted size + 1 when the file grows after stat", async () => {
    const content = Buffer.alloc(50 * 1024 * 1024, 97);
    const handle = fakeHandle({ sizes: [10], content });
    await expect(readExcerptSource(handle)).rejects.toMatchObject({
      code: "painter_evidence_stale",
    });
    expect(handle.readBytes).toBeLessThanOrEqual(11);
  });

  it("rejects when the size changes before return", async () => {
    const content = Buffer.from("0123456789");
    await expect(readExcerptSource(fakeHandle({ sizes: [10, 12], content }))).rejects.toMatchObject(
      { code: "painter_evidence_stale" },
    );
  });

  it("rejects when the descriptor identity changes", async () => {
    const content = Buffer.from("0123456789");
    await expect(
      readExcerptSource(fakeHandle({ sizes: [10, 10], ino: [7, 8], content })),
    ).rejects.toMatchObject({ code: "painter_evidence_stale" });
  });

  it("rejects oversize files without reading", async () => {
    const handle = fakeHandle({ sizes: [MAX_EXCERPT_SOURCE_BYTES + 1], content: Buffer.alloc(1) });
    await expect(readExcerptSource(handle)).rejects.toMatchObject({
      code: "painter_evidence_stale",
    });
    expect(handle.reads).toBe(0);
  });
});
