import { RENDERER_BUSY, type RenderInput, type RenderOutput } from "../shared/contracts";

class RendererBusyError extends Error {}

export function formulaQuery(input: RenderInput, rpc: (input: RenderInput) => Promise<RenderOutput>) {
  return {
    // Older clients cached busy responses as successful results under v2.
    queryKey: ["math-renderer-v3", input],
    queryFn: async () => {
      const result = await rpc(input);
      if (!result.ok && result.reason === RENDERER_BUSY) throw new RendererBusyError(RENDERER_BUSY);
      return result;
    },
    retry: (failures: number, error: unknown) => failures < 3 && error instanceof RendererBusyError,
    staleTime: Infinity,
    gcTime: 60_000,
  };
}
