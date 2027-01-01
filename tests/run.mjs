import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

for (const script of [
    'Adaptation_BP/scripts/core.js',
    'Adaptation_BP/scripts/cinematic.js',
    'Adaptation_BP/scripts/main.js',
]) {
    const result = spawnSync(process.execPath, ['--check', path.join(root, script)], { stdio: 'inherit' });
    if (result.status !== 0) {
        process.exit(result.status || 1);
    }
}

for (const suite of ['tests/core.test.mjs', 'tests/integration.test.mjs']) {
    const result = spawnSync(process.execPath, [path.join(root, suite)], { stdio: 'inherit' });
    if (result.status !== 0) {
        process.exit(result.status || 1);
    }
}

console.log('All checks passed.');
