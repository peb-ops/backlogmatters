import { describe, expect, it } from 'vitest';
import spec from '../../docs/openapi.json';
import { createApp } from '../src/app';
import { openDb } from '../src/db';
import { Store } from '../src/store';

type Layer = { regexp: RegExp & { fast_slash?: boolean }; handle: { stack?: Layer[] }; route?: { path: string; methods: Record<string, boolean> } };

/** The routes the app really serves under /api/v1, read from Express itself. */
function servedRoutes(): string[] {
  const app = createApp(new Store(openDb(':memory:')), { accounts: true }) as unknown as { _router: { stack: Layer[] } };
  const mounted = (stack: Layer[], path: string) => stack.filter((l) => !l.route && l.handle.stack && !l.regexp.fast_slash && l.regexp.test(path)).flatMap((l) => l.handle.stack!);
  return mounted(mounted(app._router.stack, '/api'), '/v1')
    .filter((l) => l.route)
    .flatMap(({ route }) => Object.keys(route!.methods).map((m) => `${m.toUpperCase()} ${route!.path.replace(/:(\w+)/g, '{$1}')}`))
    .sort();
}

type Operation = { operationId: string; parameters?: { $ref?: string; name?: string; in?: string }[] };
const operations = Object.entries(spec.paths).flatMap(([path, methods]) =>
  Object.entries(methods as Record<string, Operation>).map(([method, operation]) => ({ name: `${method.toUpperCase()} ${path}`, path, method, operation })),
);

describe('docs/openapi.json', () => {
  it('describes every v1 route, and no others', () => {
    const served = servedRoutes();
    expect(served).toContain('GET /projects/{id}/items');
    // Missing here: describe the new route in docs/openapi.json.
    expect(operations.map((o) => o.name).sort()).toEqual(served);
  });

  it('names the path parameters and the header of every request', () => {
    for (const { name, path, method, operation } of operations) {
      const params = operation.parameters ?? [];
      const inPath = params.filter((p) => p.in === 'path').map((p) => p.name);
      expect(inPath, name).toEqual([...path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]));
      expect(params.some((p) => p.$ref === '#/components/parameters/AppHeader'), name).toBe(method !== 'get');
    }
    expect(new Set(operations.map((o) => o.operation.operationId)).size).toBe(operations.length);
  });

  it('only refers to parts that exist', () => {
    for (const [, ref] of JSON.stringify(spec).matchAll(/"\$ref":"#\/([^"]+)"/g)) {
      expect(ref.split('/').reduce<any>((part, key) => part?.[key], spec), ref).toBeDefined();
    }
  });
});
