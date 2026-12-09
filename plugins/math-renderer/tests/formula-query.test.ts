import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { formulaQuery } from "../client/formula-query";
import { createMathRenderer } from "../server/render";
import { RENDERER_BUSY } from "../shared/contracts";

const input = { tex: "x=1", color: "#222222", fontSize: 16, scale: 1, display: false };
const makeClient = () => new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });

describe("formula query recovery", () => {
  it("finishes a completed reply containing 25 distinct formulas", async () => {
    const renderer = createMathRenderer();
    const client = new QueryClient();
    const rpc = vi.fn(renderer.render);
    try {
      const queries = Array.from({ length: 25 }, (_, i) =>
        formulaQuery({ ...input, tex: "x=" + i }, rpc));
      const results = await Promise.all(queries.map(query => client.fetchQuery(query)));
      expect(results.filter(result => result.ok)).toHaveLength(25);
      expect(rpc.mock.calls.length).toBeGreaterThan(25);
    } finally { client.clear(); renderer.dispose(); }
  });

  it("bounds retries for a busy renderer and allows the next request to recover", async () => {
    const client = makeClient();
    const rpc = vi.fn().mockResolvedValue({ ok: false, reason: RENDERER_BUSY });
    const query = formulaQuery(input, rpc);
    try {
      await expect(client.fetchQuery(query)).rejects.toThrow(RENDERER_BUSY);
      expect(rpc).toHaveBeenCalledTimes(4);
      const rendered = { ok: true, uri: "data:image/png;base64,test", width: 8, height: 8, depth: 2 };
      rpc.mockResolvedValue(rendered);
      await expect(client.fetchQuery(query)).resolves.toEqual(rendered);
      expect(rpc).toHaveBeenCalledTimes(5);
    } finally { client.clear(); }
  });

  it("keeps a permanent source fallback cached without retrying it", async () => {
    const client = makeClient();
    const failure = { ok: false, reason: "Cannot typeset this formula safely; original LaTeX retained" };
    const rpc = vi.fn().mockResolvedValue(failure);
    const query = formulaQuery(input, rpc);
    try {
      await expect(client.fetchQuery(query)).resolves.toEqual(failure);
      await expect(client.fetchQuery(query)).resolves.toEqual(failure);
      expect(rpc).toHaveBeenCalledTimes(1);
    } finally { client.clear(); }
  });
});
