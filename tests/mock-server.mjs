/**
 * Mock of the stable @minecraft/server 2.6.0 surface used by the addon.
 * Models the vanilla damage pipeline so tests verify that adaptation composes
 * with armor/enchantments exactly once.
 */

class Signal {
    constructor() {
        this.handlers = [];
    }
    subscribe(fn) {
        this.handlers.push(fn);
        return fn;
    }
    unsubscribe(fn) {
        this.handlers = this.handlers.filter((h) => h !== fn);
    }
    emit(event) {
        for (const fn of [...this.handlers]) {
            fn(event);
        }
    }
}

export class MolangVariableMap {
    constructor() {
        this.variables = {};
    }
    setColorRGBA(name, color) {
        this.variables[name] = { ...color };
    }
    setFloat(name, value) {
        this.variables[name] = value;
    }
}

export const CommandPermissionLevel = { Any: 0, GameDirectors: 1, Admin: 2, Owner: 3 };
export const CustomCommandStatus = { Success: 0, Failure: 1 };

export class MockPlayer {
    constructor(id = 'player-1', name = 'Tester') {
        this.id = id;
        this.name = name;
        this.typeId = 'minecraft:player';
        this.location = { x: 0, y: 64, z: 0 };
        this.props = new Map();
        this.health = { currentValue: 20, effectiveMax: 20 };
        this.cheatsEnabled = false;
        this.commands = [];
        this.sounds = [];
        this.particles = [];
        this.titles = [];
        this.formQueue = [];
        this.dimension = {
            spawnParticle: (identifier, location, molang) => {
                this.particles.push({
                    identifier,
                    location: { ...location },
                    color: molang?.variables?.['variable.adapt_color'],
                    tick: system.currentTick,
                });
            },
        };
        this.onScreenDisplay = {
            setTitle: (title, options) => {
                this.titles.push({ title, options, tick: system.currentTick });
            },
            setActionBar: () => {},
        };
    }
    getDynamicProperty(key) {
        return this.props.has(key) ? this.props.get(key) : undefined;
    }
    setDynamicProperty(key, value) {
        if (value === undefined) {
            this.props.delete(key);
        } else {
            this.props.set(key, value);
        }
    }
    getComponent(id) {
        return id === 'minecraft:health' ? this.health : undefined;
    }
    getHeadLocation() {
        return { x: this.location.x, y: this.location.y + 1.62, z: this.location.z };
    }
    getViewDirection() {
        return { x: 0, y: 0, z: 1 };
    }
    playSound(sound, options) {
        this.sounds.push({ sound, options });
    }
    runCommand(command) {
        this.commands.push(command);
        if (!this.cheatsEnabled) {
            throw new Error('Cheats are disabled');
        }
        return true;
    }
}

export const world = {
    /** Vanilla armor/enchantment reduction applied *after* beforeEvents.entityHurt. */
    armorMultiplier: 1,
    /** Whether entityHurt after event reports lethal damage with hpAfter <= 0. */
    hurtOnLethalHit: true,
    players: [],
    getPlayers() {
        return this.players;
    },
    beforeEvents: {
        entityHurt: new Signal(),
        playerLeave: new Signal(),
    },
    afterEvents: {
        entityHurt: new Signal(),
        entityDie: new Signal(),
        playerSpawn: new Signal(),
        playerLeave: new Signal(),
    },
};

let nextTaskId = 1;
const immediate = [];
const timeouts = [];
const intervals = new Map();

export const system = {
    currentTick: 0,
    beforeEvents: {
        startup: new Signal(),
    },
    afterEvents: {
        scriptEventReceive: new Signal(),
    },
    run(fn) {
        const id = nextTaskId++;
        immediate.push({ id, fn });
        return id;
    },
    runTimeout(fn, ticks = 1) {
        const id = nextTaskId++;
        timeouts.push({ id, due: this.currentTick + Math.max(1, ticks), fn });
        return id;
    },
    runInterval(fn, ticks = 1) {
        const id = nextTaskId++;
        intervals.set(id, { fn, interval: Math.max(1, ticks), next: this.currentTick + Math.max(1, ticks) });
        return id;
    },
    clearRun(id) {
        intervals.delete(id);
        const ti = timeouts.findIndex((t) => t.id === id);
        if (ti >= 0) {
            timeouts.splice(ti, 1);
        }
        const ii = immediate.findIndex((t) => t.id === id);
        if (ii >= 0) {
            immediate.splice(ii, 1);
        }
    },
    /** Drain system.run callbacks (unrestricted execution). */
    flush() {
        let guard = 0;
        while (immediate.length) {
            if (++guard > 500) throw new Error('Immediate queue loop');
            const task = immediate.shift();
            task.fn();
        }
    },
    /** Advance N ticks, running scheduled callbacks in tick order. */
    tick(count = 1) {
        for (let i = 0; i < count; i++) {
            this.currentTick += 1;
            this.flush();
            for (const [id, entry] of [...intervals]) {
                if (entry.next <= this.currentTick) {
                    entry.next = this.currentTick + entry.interval;
                    entry.fn();
                }
            }
            for (let t = 0; t < timeouts.length; t++) {
                if (timeouts[t].due <= this.currentTick) {
                    const task = timeouts.splice(t, 1)[0];
                    t -= 1;
                    task.fn();
                }
            }
            this.flush();
        }
    },
    pendingIntervals() {
        return intervals.size;
    },
};

/** Reset all mock state; does not remove event subscribers. */
export function resetMock() {
    world.players = [];
    world.armorMultiplier = 1;
    world.hurtOnLethalHit = true;
    system.currentTick = 0;
    timeouts.length = 0;
    immediate.length = 0;
    intervals.clear();
    for (const signal of [
        ...Object.values(world.beforeEvents),
        ...Object.values(world.afterEvents),
        system.beforeEvents.startup,
        system.afterEvents.scriptEventReceive,
    ]) {
        signal.handlers.length = 0;
    }
}

export function addPlayer(id, name) {
    const player = new MockPlayer(id, name);
    world.players.push(player);
    return player;
}

export function removePlayer(player) {
    world.players = world.players.filter((p) => p !== player);
    // Real Bedrock fires both; the addon listens to the after-event (id only).
    world.beforeEvents.playerLeave.emit({ player });
    world.afterEvents.playerLeave.emit({ playerId: player.id, playerName: player.name });
}

/**
 * Simulate an incoming hit through the vanilla pipeline:
 * beforeEvents.entityHurt (adaptation) -> armor/enchantments -> health -> afterEvents.
 */
export function hitPlayer(player, rawDamage, damageSource, { lethal = false } = {}) {
    const event = { hurtEntity: player, damage: rawDamage, damageSource };
    world.beforeEvents.entityHurt.emit(event);
    const applied = event.damage * world.armorMultiplier;
    player.health.currentValue = Math.max(0, player.health.currentValue - applied);
    if (!lethal || player.health.currentValue > 0 || world.hurtOnLethalHit) {
        world.afterEvents.entityHurt.emit({ hurtEntity: player, damage: applied, damageSource });
    }
    if (player.health.currentValue <= 0) {
        world.afterEvents.entityDie.emit({ deadEntity: player, damageSource });
    }
    return applied;
}

export function respawnPlayer(player, initialSpawn = false) {
    player.health.currentValue = 20;
    world.afterEvents.playerSpawn.emit({ player, initialSpawn });
}
