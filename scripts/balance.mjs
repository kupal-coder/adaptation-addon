#!/usr/bin/env node
/**
 * Reproducible balance simulation for the adaptation formula.
 * Prints the expected progression for a player who dies repeatedly to one source.
 */

import { CONFIG, createState, resolveDeath, formatHearts, resistancePercent } from '../Adaptation_BP/scripts/core.js';

function makeRng(seed) {
    let s = seed >>> 0;
    return () => {
        s = (s * 1664525 + 1013904223) >>> 0;
        return s / 4294967296;
    };
}

const CHECKPOINTS = new Set([1, 5, 10, 20, 40, 80, 150, 300]);
const rng = makeRng(20270101);
let state = createState();
let category = 'zombie';

console.log('Death Adaptation — simulated progression (zombie, 3.00 ♥ reference hit)');
console.log('deaths | successes | factor | zombie dmg | resistance');
console.log('-------+-----------+--------+------------+-----------');
for (let i = 1; i <= 300; i++) {
    const outcome = resolveDeath(state, category, rng);
    state = outcome.state;
    if (CHECKPOINTS.has(i)) {
        const e = state.categories[category];
        console.log(
            `${String(i).padStart(6)} | ${String(e.successes).padStart(9)} | ${e.factor.toFixed(4)} | ` +
            `${formatHearts(3.0 * e.factor).padStart(10)} | ${resistancePercent(e.factor).padStart(9)}%`,
        );
    }
}

const factor = state.categories[category].factor;
if (factor < CONFIG.minFactor || factor > CONFIG.maxFactor) {
    throw new Error('Simulation broke resistance bounds');
}
if (state.categories.fall.factor !== 1) {
    throw new Error('Categories are not independent');
}
console.log(`\nCaps: ${resistancePercent(CONFIG.minFactor)}% max resistance; never above vanilla baseline.`);
