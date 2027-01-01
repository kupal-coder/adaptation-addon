import assert from 'node:assert/strict';
import {
    CONFIG,
    CATEGORIES,
    CATEGORY_IDS,
    classifyDamage,
    classifyDamageSource,
    attributeDeath,
    rollAdaptation,
    resolveDeath,
    createState,
    sanitizeState,
    parseStateJson,
    serializeState,
    migrateLegacy,
    formatHearts,
    resistancePercent,
    buildAnnouncement,
} from '../Adaptation_BP/scripts/core.js';
import {
    TIMING,
    createCinematic,
    isActive,
    startCinematic,
    stepCinematic,
    onRespawn,
    abortCinematic,
} from '../Adaptation_BP/scripts/cinematic.js';

let passed = 0;
function test(name, fn) {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
}

function rngFromSeed(seed) {
    let s = seed >>> 0;
    return () => {
        s = (s * 1664525 + 1013904223) >>> 0;
        return s / 4294967296;
    };
}

console.log('core.js + cinematic.js');

test('classifies every requested example damage source', () => {
    assert.equal(classifyDamage('entityAttack', 'minecraft:zombie'), 'zombie');
    assert.equal(classifyDamage('entityAttack', 'minecraft:husk'), 'zombie');
    assert.equal(classifyDamage('entityAttack', 'minecraft:drowned'), 'zombie');
    assert.equal(classifyDamage('projectile', 'minecraft:skeleton', 'minecraft:arrow'), 'skeleton');
    assert.equal(classifyDamage('projectile', 'minecraft:stray', 'minecraft:arrow'), 'skeleton');
    assert.equal(classifyDamage('projectile', undefined, 'minecraft:arrow'), 'skeleton');
    assert.equal(classifyDamage('projectile', 'minecraft:arrow', 'minecraft:arrow'), 'skeleton');
    assert.equal(classifyDamage('projectile', 'minecraft:arrow'), 'skeleton');
    assert.equal(classifyDamage('entityExplosion', 'minecraft:creeper'), 'creeper');
    assert.equal(classifyDamage('entityExplosion', 'minecraft:wither'), 'explosion');
    assert.equal(classifyDamage('blockExplosion', undefined, undefined), 'explosion');
    assert.equal(classifyDamage('fall'), 'fall');
    assert.equal(classifyDamage('fire'), 'fire');
    assert.equal(classifyDamage('fireTick'), 'fire');
    assert.equal(classifyDamage('lava'), 'fire');
    assert.equal(classifyDamage('magma'), 'fire');
    assert.equal(classifyDamage('drowning'), 'drowning');
    assert.equal(classifyDamage('suffocation'), 'drowning');
    assert.equal(classifyDamage('entityAttack', 'minecraft:spider'), 'melee');
    assert.equal(classifyDamage('projectile', 'minecraft:blaze', 'minecraft:small_fireball'), 'projectile');
    assert.equal(classifyDamage('wither'), 'magic');
    assert.equal(classifyDamage('sonicBoom'), 'magic');
    assert.equal(classifyDamage('freezing'), 'environment');
    assert.equal(classifyDamage('void'), 'environment');
    assert.equal(classifyDamage('selfDestruct'), 'unknown');
    assert.equal(classifyDamage('override'), 'unknown');
    assert.equal(classifyDamage('someFutureCause'), 'unknown');
});

test('classifies from a full damageSource object', () => {
    assert.equal(classifyDamageSource({
        cause: 'projectile',
        damagingEntity: { typeId: 'minecraft:bogged' },
        damagingProjectile: { typeId: 'minecraft:arrow' },
    }), 'skeleton');
    assert.equal(classifyDamageSource({ cause: 'entityAttack', damagingEntity: { typeId: 'minecraft:zombie_villager' } }), 'zombie');
    assert.equal(classifyDamageSource(undefined), 'unknown');
});

test('attributes death to the lethal hit rather than just the latest event', () => {
    const tick = 100;
    const history = [
        { tick: 90, category: 'fall', hpAfter: 12 },
        { tick: 96, category: 'fire', hpAfter: 8 },
        { tick: 99, category: 'zombie', hpAfter: 0 },
    ];
    // Death event's damageSource is generic; history pinpoints the lethal zombie hit.
    assert.equal(attributeDeath({ cause: 'none' }, history, tick), 'zombie');
    // Even when death source says something generic like entityAttack, the lethal hit wins.
    assert.equal(attributeDeath({ cause: 'entityAttack' }, history, tick), 'zombie');

    // No lethal hit recorded (engine didn't emit hurt on the final blow): trust death source.
    const nonLethal = [{ tick: 90, category: 'fall', hpAfter: 12 }];
    assert.equal(attributeDeath({ cause: 'lava' }, nonLethal, tick), 'fire');

    // Stale history is ignored.
    assert.equal(attributeDeath({ cause: 'none' }, history, tick + CONFIG.historyWindowTicks + 1), 'unknown');

    // Explicitly unadaptable death causes (/kill, script override) must never
    // inherit a recent non-lethal hit's category.
    const recentOnly = [{ tick: 99, category: 'zombie', hpAfter: 5 }];
    assert.equal(attributeDeath({ cause: 'selfDestruct' }, recentOnly, tick), 'unknown');
    assert.equal(attributeDeath({ cause: 'override' }, recentOnly, tick), 'unknown');
});

test('rollAdaptation favors beneficial outcomes, preserves neutrality and rarity of setbacks', () => {
    const rng = rngFromSeed(12345);
    const counts = { improved: 0, regressed: 0, none: 0 };
    const state = createState();
    state.categories.zombie.factor = 0.8;
    for (let i = 0; i < 20000; i++) {
        const result = rollAdaptation(state, 'zombie', rng);
        counts[result.outcome] += 1;
        assert.ok(result.newFactor >= CONFIG.minFactor && result.newFactor <= CONFIG.maxFactor);
        assert.ok(Math.abs(result.deltaFactor) <= 0.06);
    }
    assert.ok(counts.improved > counts.regressed * 3, JSON.stringify(counts));
    assert.ok(counts.none > 1000, 'occasional neutral outcomes');
    assert.ok(counts.regressed > 100, 'rare unfavorable outcomes');
    assert.ok(counts.improved < 15000, 'improvement not guaranteed');
    console.log(`    distribution over 20k rolls: ${JSON.stringify(counts)}`);
});

test('early deaths are protected by a caution ramp and improvements show diminishing returns', () => {
    const early = createState();
    const late = createState();
    late.deaths = 40;
    late.categories.zombie.successes = 20;
    late.categories.zombie.factor = 0.8;

    const rngA = rngFromSeed(77);
    const rngB = rngFromSeed(77);
    const earlyResult = rollAdaptation(early, 'zombie', rngA);
    const lateResult = rollAdaptation(late, 'zombie', rngB);
    assert.ok(earlyResult.beneficialChance > lateResult.beneficialChance);

    let earlyDeltaSum = 0;
    let earlyHits = 0;
    for (let i = 0; i < 5000; i++) {
        const r = rollAdaptation(early, 'zombie', rngFromSeed(i + 1));
        if (r.outcome === 'improved') {
            earlyDeltaSum += -r.deltaFactor;
            earlyHits += 1;
        }
    }
    const lateRng = rngFromSeed(999);
    let lateDeltaSum = 0;
    let lateHits = 0;
    for (let i = 0; i < 5000; i++) {
        const r = rollAdaptation(late, 'zombie', lateRng);
        if (r.outcome === 'improved') {
            lateDeltaSum += -r.deltaFactor;
            lateHits += 1;
        }
    }
    assert.ok(earlyDeltaSum / earlyHits > 0, 'some improvement possible early');
    assert.ok(earlyDeltaSum / earlyHits < 0.022, 'early improvements are tiny');
    assert.ok(lateDeltaSum / lateHits < 0.04, 'late improvements stay bounded');
});

test('repeated deaths never break caps or become invulnerable', () => {
    let state = createState();
    const rng = rngFromSeed(4242);
    for (let i = 0; i < 3000; i++) {
        state = resolveDeath(state, 'zombie', rng).state;
        for (const id of CATEGORY_IDS) {
            const f = state.categories[id].factor;
            assert.ok(f >= CONFIG.minFactor && f <= CONFIG.maxFactor);
        }
    }
    assert.ok(state.categories.zombie.factor >= CONFIG.minFactor);
    assert.ok(state.categories.zombie.factor <= CONFIG.maxFactor);
    // Untouched categories must remain completely unadapted.
    assert.equal(state.categories.fall.factor, 1.0);
    assert.equal(state.categories.fire.factor, 1.0);
    assert.equal(state.categories.zombie.deaths, 3000);
    assert.equal(state.deaths, 3000);
});

test('unfavorable rolls cannot push damage above vanilla baseline', () => {
    const state = createState();
    // Force the unfavorable branch by using a constant roll in the unfavorable interval.
    const rng = () => 0.70;
    for (let i = 0; i < 10; i++) {
        const result = rollAdaptation(state, 'fall', rng);
        assert.equal(result.outcome, 'none');
        assert.equal(result.newFactor, 1.0);
    }
});

test('resolveDeath does not mutate the previous state', () => {
    const before = createState();
    const snap = serializeState(before);
    const { state: after } = resolveDeath(before, 'zombie', () => 0.01);
    assert.equal(serializeState(before), snap);
    assert.notEqual(after, before);
    assert.ok(after.categories.zombie.factor < before.categories.zombie.factor);
});

test('unadaptable unknown damage produces no adaptation', () => {
    const state = createState();
    const { state: next, result } = resolveDeath(state, 'unknown', () => 0.01);
    assert.equal(result.outcome, 'none');
    assert.equal(result.reason, 'unadaptable');
    assert.equal(next.categories.unknown.factor, 1.0);
    assert.equal(next.deaths, 1);
});

test('sanitizeState recovers from corrupt, missing and out-of-range data', () => {
    assert.deepEqual(sanitizeState(null), createState());
    assert.deepEqual(sanitizeState('garbage'), createState());
    const sanitized = sanitizeState({
        version: '99',
        deaths: -5,
        categories: {
            zombie: { factor: 0.01, successes: NaN, attempts: Infinity, deaths: 7.9 },
            fall: { factor: 5, successes: 3 },
            fire: 'broken',
        },
    });
    assert.equal(sanitized.deaths, 0);
    assert.equal(sanitized.categories.zombie.factor, CONFIG.minFactor);
    assert.equal(sanitized.categories.zombie.successes, 0);
    assert.equal(sanitized.categories.zombie.attempts, 0);
    assert.equal(sanitized.categories.zombie.deaths, 7);
    assert.equal(sanitized.categories.fall.factor, CONFIG.maxFactor);
    assert.equal(sanitized.categories.fall.successes, 3);
    assert.equal(sanitized.categories.fire.factor, 1.0);
    for (const id of CATEGORY_IDS) {
        assert.ok(sanitized.categories[id]);
    }
});

test('serialize/parse roundtrip and invalid JSON handling', () => {
    const state = createState();
    state.deaths = 12;
    state.categories.zombie.factor = 0.873421;
    state.categories.zombie.successes = 4;
    const parsed = parseStateJson(serializeState(state));
    assert.deepEqual(parsed, state);
    assert.equal(parseStateJson('{bad json'), null);
    assert.equal(parseStateJson('{"noCategories":1}'), null);
});

test('legacy per-category properties migrate without losing factors', () => {
    const migrated = migrateLegacy((key) => (key === 'adaptation:resist_fire' ? 0.77 : undefined));
    assert.ok(migrated);
    assert.equal(migrated.categories.fire.factor, 0.77);
    assert.equal(migrated.categories.zombie.factor, 1.0);
    assert.equal(migrateLegacy(() => undefined), null);
    // Numeric strings (dynamic properties can be stored as strings) also migrate.
    const fromString = migrateLegacy((key) => (key === 'adaptation:resist_fall' ? '0.6' : undefined));
    assert.ok(fromString);
    assert.equal(fromString.categories.fall.factor, 0.6);
});

test('announcement formats tiny adjustments with two decimals', () => {
    const state = createState();
    state.deaths = 20;
    const { result } = resolveDeath(state, 'fall', () => 0.01);
    const announcement = buildAnnouncement(result);
    assert.equal(announcement.title, '§8§lDEATH ADAPTATION§r');
    assert.match(announcement.subtitle, /FALL DAMAGE/);
    assert.match(announcement.subtitle, /10\.00 ♥ .*9\.\d\d ♥/);
    assert.match(announcement.subtitle, /ADAPTATION|MINOR/);
    assert.equal(formatHearts(2.8), '2.80 ♥');
    assert.equal(resistancePercent(0.45), '55.0');
    const none = buildAnnouncement(rollAdaptation(createState(), 'unknown'));
    assert.match(none.subtitle, /NO ADAPTATION THIS TIME/);
});

test('cinematic state machine runs fade -> announce -> wait -> disperse -> idle', () => {
    const cine = createCinematic();
    const result = rollAdaptation(createState(), 'zombie', () => 0.01);
    const announcement = buildAnnouncement(result);
    let directives = startCinematic(cine, result, announcement);
    assert.equal(directives[0].type, 'begin_blackout');
    assert.equal(cine.phase, 'fading');

    const seen = new Set(directives.map((d) => d.type));
    for (let i = 0; i < TIMING.fadeTicks; i++) {
        for (const d of stepCinematic(cine)) seen.add(d.type);
    }
    assert.equal(cine.phase, 'announce');
    assert.ok(seen.has('announce'));
    assert.ok(seen.has('veil'));

    for (let i = 0; i < TIMING.announceTicks + 10; i++) {
        stepCinematic(cine);
    }
    assert.equal(cine.phase, 'await_respawn');
    assert.ok(isActive(cine));

    const respawnDirectives = onRespawn(cine);
    assert.deepEqual(respawnDirectives.map((d) => d.type), ['clear_announce', 'begin_disperse', 'smoke']);
    assert.equal(cine.phase, 'dispersing');

    let finished = false;
    for (let i = 0; i < TIMING.disperseTicks; i++) {
        for (const d of stepCinematic(cine)) {
            if (d.type === 'finish') finished = true;
        }
    }
    assert.ok(finished);
    assert.equal(cine.phase, 'idle');
    assert.equal(isActive(cine), false);
});

test('repeated deaths reset the cinematic cleanly and abort clears all state', () => {
    const cine = createCinematic();
    const result = rollAdaptation(createState(), 'fire', () => 0.01);
    const announcement = buildAnnouncement(result);
    const first = startCinematic(cine, result, announcement);
    stepCinematic(cine);
    const second = startCinematic(cine, result, announcement);
    assert.equal(second[0].runId, first[0].runId + 1);
    assert.equal(cine.tick, 0);
    assert.equal(cine.phase, 'fading');
    assert.equal(abortCinematic(cine), true);
    assert.equal(abortCinematic(cine), false);
    assert.equal(cine.phase, 'idle');
    assert.deepEqual(stepCinematic(cine), []);
});

console.log(`  ${passed} assertions passed\n`);
