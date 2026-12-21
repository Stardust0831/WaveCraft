import { useCallback, useEffect, useRef } from 'react';
import { api } from '../api/client';
import type { DualIsosurfaceResult } from '../types/quantum';

export function useIsosurfaceRequest(
  cubeId: string | null,
  onResult: (result: DualIsosurfaceResult) => void,
  onError: (message: string) => void,
) {
  const pending = useRef<AbortController | null>(null);
  const cancel = useCallback(() => pending.current?.abort(), []);
  useEffect(() => cancel, [cancel, cubeId]);

  function request(value: number, opts?: Parameters<typeof api.getCubeIsosurface>[2]) {
    cancel();
    if (!cubeId) return;
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    const timer = window.setTimeout(async () => {
      try {
        const surface = await api.getCubeIsosurface(cubeId, value, opts, signal);
        if (!signal.aborted) onResult(surface);
      } catch (error) {
        if (!signal.aborted) onError(error instanceof Error ? error.message : String(error));
      }
    }, 80);
    signal.addEventListener('abort', () => window.clearTimeout(timer), { once: true });
  }
  return { request, cancel };
}
