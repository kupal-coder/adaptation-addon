import assert from 'node:assert/strict';
import { register } from 'node:module';
import {
    world,
    system,
    resetMock,
    addPlayer,
    removePlayer,
    hitPlayer,
    respawnPlayer,
} from './mock-server.mjs';
import { CONFIG, CATEGORY_IDS, serializeState, createState } from '../Adaptation_BP/scripts/core.js';
import { TIMING } from '../Adaptation_BP/scripts/cinematic.js';

register('./loader.mjs', import.meta.url);

let passed = 0;
async function test(name, fn) {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
}

let loadCount = 0;
async function loadAddon() {
    await import(`../Adaptation_BP/scripts/main.js?v=${++loadCount}`);
    system.beforeEvents.startup.emit({ customCommandRegistry: registeredCommands });
    system.flush();
}

const registeredCommands = {
    commands: new Map(),
    registerCommand(def, callback) {
        this.commands.set(def.name, { def, callback });
    },
};
registeredCommands.commands.clear();

const ZOMBIE = { cause: 'entityAttack', damagingEntity: { typeId: 'minecraft:zombie' } };
const HUSK = { cause: 'entityAttack', damagingEntity: { typeId: 'minecraft:husk' } };
const FALL = { cause: 'fall' };
const LAVA = { cause: 'lava' };

function seedState(player, mutate) {
    const state = createState();
    mutate(state);
    player.setDynamicProperty('adaptation:state', serializeState(state));
}

function savedState(player) {
    return JSON.parse(player.getDynamicProperty('adaptation:state'));
}

function forceRng(fn) {
    const original = Math.random;
    Math.random = fn;
    return () => { Math.random = original; };
}

console.log('integration: main.js against mock @minecraft/server 2.6.0');

// ---------------------------------------------------------------------------
await test('damage scaling composes with armor exactly once and respects categories', async () => {
    resetMock();
    registeredCommands.commands.clear();
    world.armorMultiplier = 0.5; // models armor/enchantment reduction applied after our hook
    const player = addPlayer('p1', 'Ada');
    seedState(player, (s) => { s.categories.zombie.factor = 0.8; });
    await loadAddon();
    world.afterEvents.playerSpawn.emit({ player, initialSpawn: true });

    const applied = hitPlayer(player, 6, ZOMBIE);
    assert.ok(Math.abs(applied - 2.4) < 1e-9, `expected 6 * 0.8 * 0.5 = 2.4, got ${applied}`);
    assert.equal(player.health.currentValue, 17.6);

    // A different category must not inherit zombie resistance.
    player.health.currentValue = 20;
    const fallDamage = hitPlayer(player, 10, FALL);
    assert.ok(Math.abs(fallDamage - 5) < 1e-9);

    // Zombie variants share the zombie adaptation category.
    player.health.currentValue = 20;
    const huskDamage = hitPlayer(player, 6, HUSK);
    assert.ok(Math.abs(huskDamage - 2.4) < 1e-9);
});

// ---------------------------------------------------------------------------
await test('death triggers persistence, announcement, smoke veil and full cinematic reveal', async () => {
    resetMock();
    registeredCommands.commands.clear();
    const player = addPlayer('p2', 'Eve');
    await loadAddon();
    world.afterEvents.playerSpawn.emit({ player, initialSpawn: true });
    player.health.currentValue = 2;

    const restore = forceRng(() => 0.01); // deterministic beneficial adaptation
    try {
        hitPlayer(player, 6, ZOMBIE);
    } finally {
        restore();
    }

    const state = savedState(player);
    assert.equal(state.deaths, 1);
    assert.equal(state.categories.zombie.deaths, 1);
    assert.equal(state.categories.zombie.attempts, 1);
    assert.equal(state.categories.zombie.successes, 1);
    assert.ok(state.categories.zombie.factor < 1);
    assert.equal(state.categories.fire.factor, 1);
    assert.ok(typeof player.getDynamicProperty('adaptation:state.bak') === 'string');

    // setTitle('') clears the active title in Bedrock; replay the log to get current state.
    const visibleTitles = () => {
        let current = null;
        for (const t of player.titles) {
            current = t.title === '' ? null : t;
        }
        return current ? [current] : [];
    };

    // Initial blackout + veil particles, but announcement is delayed until fade completes.
    assert.equal(visibleTitles().length, 0);
    assert.ok(player.particles.some((p) => p.identifier === 'adaptation:death_veil'));
    assert.equal(system.pendingIntervals(), 1);

    system.tick(TIMING.fadeTicks);
    assert.equal(visibleTitles().length, 1);
    assert.match(visibleTitles()[0].title, /DEATH ADAPTATION/);
    assert.match(visibleTitles()[0].options.subtitle, /ZOMBIE DAMAGE/);
    assert.match(visibleTitles()[0].options.subtitle, /3\.00 ♥/);
    assert.match(visibleTitles()[0].options.subtitle, /RESISTANCE IMPROVED|MINOR ADAPTATION/);
    assert.ok(player.sounds.length > 0);

    system.tick(TIMING.announceTicks + 10);
    // Announcement remains readable until respawn; player is not pushed into gameplay early.
    assert.equal(visibleTitles().length, 1);

    const veilBeforeRespawn = player.particles.length;
    respawnPlayer(player, false);
    assert.equal(visibleTitles().length, 0);
    assert.equal(player.titles.at(-1).title, ''); // announcement cleared
    assert.ok(player.particles.length > veilBeforeRespawn);
    assert.ok(player.particles.slice(veilBeforeRespawn).some((p) => p.identifier === 'adaptation:smoke_disperse'));

    system.tick(TIMING.disperseTicks + 2);
    assert.equal(system.pendingIntervals(), 0);
    const countAfterFinish = player.particles.length;
    system.tick(30);
    assert.equal(player.particles.length, countAfterFinish, 'no lingering FX after reveal');
    assert.equal(visibleTitles().length, 0, 'no lingering titles after reveal');
});

// ---------------------------------------------------------------------------
await test('camera fade is used when cheats are enabled and never crashes when disabled', async () => {
    resetMock();
    registeredCommands.commands.clear();
    const player = addPlayer('p3', 'Fay');
    player.cheatsEnabled = true;
    await loadAddon();
    world.afterEvents.playerSpawn.emit({ player, initialSpawn: true });
    player.health.currentValue = 1;

    hitPlayer(player, 6, LAVA);
    assert.ok(player.commands.some((c) => c.startsWith('camera @s fade time') && c.endsWith('color 0 0 0')));
    system.tick(TIMING.fadeTicks + TIMING.announceTicks + 5);
    respawnPlayer(player, false);
    assert.ok(player.commands.some((c) => c === 'camera @s fade time 0 0 2.8 color 0 0 0'));
    system.tick(TIMING.disperseTicks + 2);
    assert.equal(system.pendingIntervals(), 0);
});

// ---------------------------------------------------------------------------
await test('repeated deaths reset the cinematic without leaking tickers or FX', async () => {
    resetMock();
    registeredCommands.commands.clear();
    const player = addPlayer('p4', 'Gus');
    await loadAddon();
    world.afterEvents.playerSpawn.emit({ player, initialSpawn: true });

    player.health.currentValue = 1;
    hitPlayer(player, 6, FALL);
    system.tick(12);
    respawnPlayer(player, false);
    player.health.currentValue = 1;
    hitPlayer(player, 6, FALL);

    assert.equal(system.pendingIntervals(), 1, 'single cinematic ticker');
    assert.equal(savedState(player).deaths, 2);
    system.tick(TIMING.fadeTicks + 1);
    // Titles: respawn clear, first announce (cleared on respawn), second announce
    assert.ok(player.titles.some((t) => /FALL DAMAGE/.test(t.options?.subtitle || '')));
    respawnPlayer(player, false);
    system.tick(TIMING.disperseTicks + 2);
    assert.equal(system.pendingIntervals(), 0);
});

// ---------------------------------------------------------------------------
await test('attribution uses the lethal hurt event when death source is generic', async () => {
    resetMock();
    registeredCommands.commands.clear();
    const player = addPlayer('p5', 'Hana');
    await loadAddon();
    world.afterEvents.playerSpawn.emit({ player, initialSpawn: true });

    // Non-lethal zombie hit first, then a lethal fall reported with a generic death cause.
    hitPlayer(player, 6, ZOMBIE);
    player.health.currentValue = 2;
    system.tick(5);
    hitPlayer(player, 10, FALL);
    world.afterEvents.entityDie.emit({
        deadEntity: player,
        damageSource: { cause: 'none' },
    });

    const state = savedState(player);
    assert.equal(state.categories.zombie.deaths, 0);
    assert.equal(state.categories.fall.deaths, 1);
    assert.equal(state.categories.fall.attempts, 1);
});

// ---------------------------------------------------------------------------
await test('adaptations survive a full script/world reload', async () => {
    resetMock();
    registeredCommands.commands.clear();
    const player = addPlayer('p6', 'Ivy');
    await loadAddon();
    world.afterEvents.playerSpawn.emit({ player, initialSpawn: true });
    player.health.currentValue = 1;

    const restore = forceRng(() => 0.01);
    try {
        hitPlayer(player, 6, ZOMBIE);
    } finally {
        restore();
    }
    const expectedFactor = savedState(player).categories.zombie.factor;
    assert.ok(expectedFactor < 1);
    const persisted = player.getDynamicProperty('adaptation:state');

    // Fresh process / world reload: dynamic properties are all that carry over.
    resetMock();
    registeredCommands.commands.clear();
    const reloaded = addPlayer('p6', 'Ivy');
    reloaded.setDynamicProperty('adaptation:state', persisted);
    await loadAddon();
    world.afterEvents.playerSpawn.emit({ player: reloaded, initialSpawn: true });

    const applied = hitPlayer(reloaded, 6, ZOMBIE);
    assert.ok(Math.abs(applied - 6 * expectedFactor) < 1e-9);
});

// ---------------------------------------------------------------------------
await test('corrupt primary save recovers from backup and legacy keys migrate', async () => {
    resetMock();
    registeredCommands.commands.clear();
    const player = addPlayer('p7', 'Jules');
    const backup = createState();
    backup.categories.fire.factor = 0.7;
    player.setDynamicProperty('adaptation:state', '{not valid json');
    player.setDynamicProperty('adaptation:state.bak', serializeState(backup));
    await loadAddon();
    world.afterEvents.playerSpawn.emit({ player, initialSpawn: true });
    assert.ok(Math.abs(hitPlayer(player, 4, LAVA) - 4 * 0.7) < 1e-9);
    assert.equal(savedState(player).categories.fire.factor, 0.7);

    resetMock();
    registeredCommands.commands.clear();
    const legacy = addPlayer('p8', 'Kai');
    legacy.setDynamicProperty('adaptation:resist_fall', 0.6);
    await loadAddon();
    world.afterEvents.playerSpawn.emit({ player: legacy, initialSpawn: true });
    assert.ok(Math.abs(hitPlayer(legacy, 10, FALL) - 6) < 1e-9);
    assert.equal(savedState(legacy).categories.fall.factor, 0.6);
});

// ---------------------------------------------------------------------------
await test('custom command and scriptevent open the adaptation menu', async () => {
    resetMock();
    registeredCommands.commands.clear();
    const player = addPlayer('p9', 'Lia');
    await loadAddon();
    world.afterEvents.playerSpawn.emit({ player, initialSpawn: true });

    const registration = registeredCommands.commands.get('adapt:menu');
    assert.ok(registration);
    assert.equal(registration.def.cheatsRequired, false);
    registration.callback({ sourceEntity: player });
    system.flush();

    const menu = player.formQueue.at(-1);
    assert.equal(menu.kind, 'action');
    assert.equal(menu.buttons.length, CATEGORY_IDS.length); // adaptable + help
    assert.match(menu.bodyText, /Deaths:§r 0/);
    menu.respond(CATEGORY_IDS.indexOf('zombie'));
    await Promise.resolve();

    const detail = player.formQueue.at(-1);
    assert.equal(detail.kind, 'message');
    assert.match(detail.bodyText, /Original damage:§r 3\.00 ♥/);
    assert.match(detail.bodyText, /Resistance:§r §b0\.0%/);

    system.afterEvents.scriptEventReceive.emit({ id: 'adaptation:menu', message: '', sourceEntity: player });
    system.flush();
    assert.equal(player.formQueue.at(-1).kind, 'action');
});

// ---------------------------------------------------------------------------
await test('player leaving cleans up cinematics and tickers', async () => {
    resetMock();
    registeredCommands.commands.clear();
    const player = addPlayer('p10', 'Mia');
    await loadAddon();
    world.afterEvents.playerSpawn.emit({ player, initialSpawn: true });
    player.health.currentValue = 1;
    hitPlayer(player, 6, ZOMBIE);
    assert.equal(system.pendingIntervals(), 1);
    removePlayer(player);
    assert.equal(system.pendingIntervals(), 0);
    system.tick(50);
    assert.equal(system.pendingIntervals(), 0);
});

// ---------------------------------------------------------------------------
await test('multiple players maintain independent adaptations and cinematics', async () => {
    resetMock();
    registeredCommands.commands.clear();
    const a = addPlayer('pa', 'Ari');
    const b = addPlayer('pb', 'Bea');
    await loadAddon();
    world.afterEvents.playerSpawn.emit({ player: a, initialSpawn: true });
    world.afterEvents.playerSpawn.emit({ player: b, initialSpawn: true });

    const restore = forceRng(() => 0.01);
    try {
        a.health.currentValue = 1;
        hitPlayer(a, 6, ZOMBIE);
        b.health.currentValue = 1;
        hitPlayer(b, 6, FALL);
    } finally {
        restore();
    }

    assert.ok(savedState(a).categories.zombie.factor < 1);
    assert.equal(savedState(a).categories.fall.factor, 1);
    assert.equal(savedState(b).categories.zombie.factor, 1);
    assert.ok(savedState(b).categories.fall.factor < 1);
    system.tick(TIMING.fadeTicks + 1);
    assert.ok(a.titles.some((t) => /ZOMBIE DAMAGE/.test(t.options?.subtitle || '')));
    assert.ok(b.titles.some((t) => /FALL DAMAGE/.test(t.options?.subtitle || '')));
    respawnPlayer(a, false);
    respawnPlayer(b, false);
    system.tick(TIMING.disperseTicks + 2);
    assert.equal(system.pendingIntervals(), 0);
});

// ---------------------------------------------------------------------------
await test('menu retries cleanly when the player is busy', async () => {
    resetMock();
    registeredCommands.commands.clear();
    const player = addPlayer('pb2', 'Bo');
    await loadAddon();
    world.afterEvents.playerSpawn.emit({ player, initialSpawn: true });

    registeredCommands.commands.get('adapt:menu').callback({ sourceEntity: player });
    system.flush();
    player.formQueue.at(-1).respond(undefined, 'UserBusy');
    await Promise.resolve();
    system.tick(21);
    assert.equal(player.formQueue.length, 2);
    assert.equal(player.formQueue.at(-1).kind, 'action');
});

// ---------------------------------------------------------------------------
await test('veil still renders if the dead player location/dimension handles throw', async () => {
    resetMock();
    registeredCommands.commands.clear();
    const player = addPlayer('p11', 'Nia');
    await loadAddon();
    world.afterEvents.playerSpawn.emit({ player, initialSpawn: true });
    player.getHeadLocation = () => { throw new Error('InvalidEntityError'); };
    Object.defineProperty(player, 'location', { get() { throw new Error('InvalidEntityError'); } });
    Object.defineProperty(player, 'dimension', { get() { throw new Error('InvalidEntityError'); } });
    player.health.currentValue = 1;

    hitPlayer(player, 6, ZOMBIE);
    assert.ok(player.particles.some((p) => p.identifier === 'adaptation:death_veil'));
    system.tick(TIMING.fadeTicks + 2);
    assert.ok(player.titles.some((t) => /DEATH ADAPTATION/.test(t.title)));
    assert.equal(system.pendingIntervals(), 1);
});

console.log(`  ${passed} integration scenarios passed\n`);
