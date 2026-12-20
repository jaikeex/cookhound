import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { UNDOCUMENTED_ROUTES } from '@/server/utils/api-docs/undocumented';

const API_DIR = path.resolve(import.meta.dirname, '../../../app/api');
const COLLECTOR_PATH = path.resolve(import.meta.dirname, 'collector.ts');

/** Route dirs on disk relative to src/app/api, e.g. `recipes/[id]/appeal`. */
function routesOnDisk(): string[] {
    return readdirSync(API_DIR, { recursive: true, encoding: 'utf8' })
        .map((file) => file.replaceAll('\\', '/'))
        .filter((file) => file.endsWith('/route.ts'))
        .map((file) => file.slice(0, -'/route.ts'.length))
        .filter((route) => !UNDOCUMENTED_ROUTES.has(route))
        .sort();
}

/** Routes the collector imports for their registration side effect. */
function routesImportedByCollector(): string[] {
    const source = readFileSync(COLLECTOR_PATH, 'utf8');
    const imports = source.matchAll(/^import '@\/app\/api\/(.+)\/route';$/gm);

    return [...imports].map(([, route]) => route as string).sort();
}

describe('api-docs collector', () => {
    // Text comparison on purpose: importing the routes would pull in the Next runtime.
    it('imports every API route file', () => {
        expect(routesImportedByCollector()).toEqual(routesOnDisk());
    });
});
