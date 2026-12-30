import { describe, expect, it } from "vitest";
import { gltfToGlb, gltfTriangles, parseGlb, resolveBuffers, type GltfJson } from "@/tools/engineering/gltf";

const asset = { version: "2.0" };
const triangle = new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer);
const model = (nodes: GltfJson["nodes"], count = 3): GltfJson => ({
  asset,
  buffers: [{ byteLength: 36 }],
  bufferViews: [{ buffer: 0, byteLength: 36 }],
  accessors: [{ bufferView: 0, componentType: 5126, count, type: "VEC3" }],
  meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
  nodes,
});

describe("glTF review", () => {
  it("moves the buffers of compressed views and keeps their stand-in", () => {
    const json = {
      asset,
      buffers: [
        { uri: "a.bin", byteLength: 6 },
        { uri: "b.bin", byteLength: 5 },
        { byteLength: 1000, extensions: { EXT_meshopt_compression: { fallback: true } } },
      ],
      bufferViews: [{ buffer: 2, byteOffset: 16, byteLength: 480, extensions: { EXT_meshopt_compression: { buffer: 1, byteOffset: 1, byteLength: 4, count: 3 } } }],
    } as GltfJson;
    const files = new Map([["a.bin", new Uint8Array(6)], ["b.bin", Uint8Array.of(9, 1, 2, 3, 4)]]);
    const r = gltfToGlb(json, files);
    expect(r.missing).toEqual([]);
    const { json: out, bin } = parseGlb(r.glb);
    expect(out.buffers!.map((b) => b.byteLength)).toEqual([16, 1000]);
    const view = out.bufferViews![0]! as unknown as { buffer: number; byteOffset: number; extensions: { EXT_meshopt_compression: { buffer: number; byteOffset: number } } };
    expect([view.buffer, view.byteOffset]).toEqual([1, 16]);
    const packed = view.extensions.EXT_meshopt_compression;
    expect(packed.buffer).toBe(0);
    expect([...bin!.subarray(packed.byteOffset, packed.byteOffset + 4)]).toEqual([1, 2, 3, 4]);
    expect(resolveBuffers(out, bin).missing).toEqual([]);
  });

  it("draws trees in order, with the parents' places", () => {
    const m = gltfTriangles(model([{ translation: [1, 0, 0], children: [1, 2] }, { mesh: 0 }, { mesh: 0, translation: [0, 5, 0] }]), [triangle]);
    expect([...m.positions.slice(0, 3), ...m.positions.slice(9, 12)]).toEqual([1, 0, 0, 1, 5, 0]);
  });

  it("isn't stopped by nodes that repeat, long chains or huge counts", () => {
    const start = performance.now();
    const twice = Array.from({ length: 60 }, (_, i) => ({ children: [i + 1, i + 1] }));
    expect(gltfTriangles(model([...twice, { mesh: 0 }]), [triangle]).positions).toHaveLength(9);
    const chain = Array.from({ length: 50_000 }, (_, i) => ({ children: [i + 1] }));
    expect(gltfTriangles(model([...chain, { mesh: 0 }]), [triangle]).positions).toHaveLength(9);
    expect(() => gltfTriangles(model([{ mesh: 0 }], 1e9), [triangle])).toThrow(/too_many/);
    expect(gltfTriangles(model([{ mesh: 0 }], 1e6), [triangle]).skipped).toBe(1);
    expect(() => gltfToGlb({ asset, buffers: [{ uri: "x", byteLength: 1e15 }] }, new Map())).toThrow(/bad_reference/);
    expect(performance.now() - start).toBeLessThan(3000);
  });
});
