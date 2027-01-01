import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dir = path.dirname(new URL(import.meta.url).pathname);

export async function resolve(specifier, context, nextResolve) {
    if (specifier === '@minecraft/server') {
        return {
            url: pathToFileURL(path.join(dir, 'mock-server.mjs')).href,
            shortCircuit: true,
        };
    }
    if (specifier === '@minecraft/server-ui') {
        return {
            url: pathToFileURL(path.join(dir, 'mock-server-ui.mjs')).href,
            shortCircuit: true,
        };
    }
    return nextResolve(specifier, context);
}
