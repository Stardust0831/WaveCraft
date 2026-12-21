import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('api client session handshake and error handling', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('performs /api/session handshake and sends X-WaveCraft-Token on protected endpoints', async () => {
    const calls: Array<{ url: string; headers?: HeadersInit }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url, headers: init?.headers });
        if (url === '/api/session') {
          return new Response(JSON.stringify({ token: 'tok_initial' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url === '/api/config') {
          return new Response(JSON.stringify({ multiwfn_threads: 8 }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response('not found', { status: 404 });
      }),
    );

    const { api } = await import('./client');
    const cfg = await api.getConfig();
    expect(cfg).toEqual({ multiwfn_threads: 8 });
    expect(calls.map((c) => c.url)).toEqual(['/api/session', '/api/config']);
    expect((calls[1].headers as Record<string, string>)['X-WaveCraft-Token']).toBe('tok_initial');
  });

  it('refreshes session token once on 401 and retries request', async () => {
    let sessionCalls = 0;
    let configCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/session') {
          sessionCalls += 1;
          return new Response(JSON.stringify({ token: `tok_${sessionCalls}` }), { status: 200 });
        }
        if (url === '/api/config') {
          configCalls += 1;
          const tok = (init?.headers as Record<string, string>)?.['X-WaveCraft-Token'];
          if (tok === 'tok_1') {
            return new Response(JSON.stringify({ error: 'expired' }), { status: 401 });
          }
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        return new Response('{}', { status: 200 });
      }),
    );

    const { api } = await import('./client');
    const res = await api.getConfig();
    expect(res).toEqual({ ok: true });
    expect(sessionCalls).toBe(2);
    expect(configCalls).toBe(2);
  });

  it('surfaces backend JSON error and handles offline engine gracefully', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/health') {
          return new Response(JSON.stringify({ error: 'boom' }), { status: 500 });
        }
        throw new TypeError('Failed to fetch');
      }),
    );

    const { api } = await import('./client');
    await expect(api.health()).rejects.toThrow('boom');
    await expect(api.getConfig()).rejects.toThrow(/无法连接 WaveCraft 本地引擎/);
  });
});
