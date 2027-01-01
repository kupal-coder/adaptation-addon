/**
 * Death Adaptation — Minecraft Bedrock addon (stable @minecraft/server 2.6.0).
 *
 * Server wiring only. All probability, categorization and cinematic timing live
 * in core.js / cinematic.js so they can be tested independently.
 */

import {
    world,
    system,
    MolangVariableMap,
    CommandPermissionLevel,
    CustomCommandStatus,
} from '@minecraft/server';
import { ActionFormData, MessageFormData, FormCancelationReason } from '@minecraft/server-ui';
import {
    CONFIG,
    CATEGORIES,
    CATEGORY_IDS,
    STATE_KEY,
    BACKUP_KEY,
    classifyDamageSource,
    attributeDeath,
    resolveDeath,
    createState,
    sanitizeState,
    parseStateJson,
    serializeState,
    migrateLegacy,
    buildAnnouncement,
    formatHearts,
    resistancePercent,
} from './core.js';
import {
    TIMING,
    createCinematic,
    isActive,
    startCinematic,
    stepCinematic,
    onRespawn,
    abortCinematic,
} from './cinematic.js';

const PARTICLE_VEIL = 'adaptation:death_veil';
const PARTICLE_SMOKE = 'adaptation:smoke_disperse';
const PARTICLE_EMBER = 'adaptation:adapt_ember';

const stateCache = new Map();      // player.id -> state
const hurtHistory = new Map();     // player.id -> recent hurt entries
const cinematics = new Map();      // player.id -> cinematic state
const lastLocations = new Map();   // player.id -> last valid location
const lastDimensions = new Map();  // player.id -> last valid dimension
let tickerId = null;

function playerId(entity) {
    if (!entity || typeof entity !== 'object') {
        return null;
    }
    try {
        return typeof entity.id === 'string' ? entity.id : null;
    } catch {
        return null;
    }
}

function isPlayer(entity) {
    if (!entity || typeof entity !== 'object') {
        return false;
    }
    try {
        return entity.typeId === 'minecraft:player';
    } catch {
        return false;
    }
}

function findPlayerById(id) {
    if (!id) {
        return undefined;
    }
    try {
        return world.getPlayers().find((p) => p.id === id);
    } catch {
        return undefined;
    }
}

function asPlayer(entity) {
    if (!isPlayer(entity)) {
        return undefined;
    }
    return findPlayerById(playerId(entity)) || entity;
}

// ---------------------------------------------------------------------------
// Persistent state
// ---------------------------------------------------------------------------

function getState(player) {
    const id = playerId(player);
    if (!id) {
        return createState();
    }
    if (stateCache.has(id)) {
        return stateCache.get(id);
    }
    let state = null;
    let raw = null;
    try {
        raw = player.getDynamicProperty(STATE_KEY);
    } catch {
        raw = null;
    }
    if (typeof raw === 'string') {
        state = parseStateJson(raw);
    }
    // Recover from the last known good snapshot if the primary value is corrupt.
    if (!state) {
        try {
            state = parseStateJson(player.getDynamicProperty(BACKUP_KEY));
        } catch {
            state = null;
        }
    }
    // Migrate flat per-category properties from very old versions.
    if (!state) {
        try {
            state = migrateLegacy((key) => player.getDynamicProperty(key));
        } catch {
            state = null;
        }
    }
    if (!state) {
        state = createState();
    }
    stateCache.set(id, state);
    // Normalize/upgrade storage once on load.
    saveState(player, state, false);
    return state;
}

function saveState(player, state, keepBackup = true) {
    const normalized = sanitizeState(state);
    const id = playerId(player);
    if (id) {
        stateCache.set(id, normalized);
    }
    const text = serializeState(normalized);
    if (keepBackup) {
        try {
            const previous = player.getDynamicProperty(STATE_KEY);
            if (typeof previous === 'string' && parseStateJson(previous)) {
                player.setDynamicProperty(BACKUP_KEY, previous);
            }
        } catch {
            // Backup is best-effort.
        }
    }
    try {
        player.setDynamicProperty(STATE_KEY, text);
    } catch {
        // Storage unavailable (e.g. read-only context); in-memory state still applies.
    }
}

// ---------------------------------------------------------------------------
// Hurt history for lethal-source attribution
// ---------------------------------------------------------------------------

function recordHurt(player, category, damage) {
    const id = playerId(player);
    if (!id) {
        return;
    }
    let hpAfter;
    try {
        hpAfter = player.getComponent('minecraft:health')?.currentValue;
    } catch {
        hpAfter = undefined;
    }
    let entries = hurtHistory.get(id);
    if (!Array.isArray(entries)) {
        entries = [];
        hurtHistory.set(id, entries);
    }
    entries.push({ tick: system.currentTick, category, damage, hpAfter });
    while (entries.length > CONFIG.historyMax) {
        entries.shift();
    }
}

function rememberWhereabouts(player) {
    const id = playerId(player);
    if (!id) {
        return;
    }
    try {
        lastLocations.set(id, { ...player.location });
        lastDimensions.set(id, player.dimension);
    } catch {
        // Keep the last known good values.
    }
}

function cleanupPlayer(id) {
    stateCache.delete(id);
    hurtHistory.delete(id);
    lastLocations.delete(id);
    lastDimensions.delete(id);
    const cine = cinematics.get(id);
    if (cine) {
        abortCinematic(cine);
        cinematics.delete(id);
    }
    if (tickerId !== null && ![...cinematics.values()].some(isActive)) {
        system.clearRun(tickerId);
        tickerId = null;
    }
}

// ---------------------------------------------------------------------------
// Visual presentation (all best-effort, cheats-off compatible)
// ---------------------------------------------------------------------------

function safeCommand(player, command) {
    try {
        player.runCommand(command);
        return true;
    } catch {
        return false;
    }
}

function safeSound(player, sound, options) {
    try {
        player.playSound(sound, options);
    } catch {
        // Sound names or audio state may vary by platform.
    }
}

function eyePosition(player) {
    try {
        const head = player.getHeadLocation();
        const dir = player.getViewDirection();
        return {
            x: head.x + dir.x * 0.45,
            y: head.y + dir.y * 0.45,
            z: head.z + dir.z * 0.45,
        };
    } catch {
        // A dead player's entity handle may become invalid mid-sequence.
    }
    try {
        const loc = player.location;
        return { x: loc.x, y: loc.y + 1.55, z: loc.z };
    } catch {
        const loc = lastLocations.get(playerId(player));
        return { x: loc?.x || 0, y: (loc?.y || 0) + 1.55, z: loc?.z || 0 };
    }
}

function colorMap(rgba) {
    try {
        const map = new MolangVariableMap();
        map.setColorRGBA('variable.adapt_color', rgba);
        return map;
    } catch {
        return undefined;
    }
}

function spawnParticleSafe(player, identifier, location, rgba) {
    try {
        let dimension;
        try {
            dimension = player.dimension;
        } catch {
            dimension = lastDimensions.get(playerId(player));
        }
        if (!dimension) {
            return;
        }
        // Always supply the tint variables so the particle Molang never reads undefined.
        const color = rgba || { red: 0.62, green: 0.63, blue: 0.70, alpha: 0.75 };
        dimension.spawnParticle(identifier, location, colorMap(color));
    } catch {
        // Resource pack may not be active; gameplay never depends on FX.
    }
}

function jitter(center, spread) {
    return {
        x: center.x + (Math.random() - 0.5) * spread,
        y: center.y + (Math.random() - 0.5) * spread,
        z: center.z + (Math.random() - 0.5) * spread,
    };
}

function outcomeColor(result) {
    if (result?.outcome === 'improved') {
        return { red: 0.30, green: 0.86, blue: 0.84, alpha: 0.9 };
    }
    if (result?.outcome === 'regressed') {
        return { red: 0.86, green: 0.26, blue: 0.30, alpha: 0.9 };
    }
    return { red: 0.62, green: 0.63, blue: 0.70, alpha: 0.75 };
}

function spawnVeil(player, progress, gentle) {
    const eye = eyePosition(player);
    const count = gentle ? 1 : 3;
    const rgba = {
        red: 0.015,
        green: 0.015,
        blue: 0.022,
        alpha: 0.97 - 0.12 * (progress || 0),
    };
    for (let i = 0; i < count; i++) {
        spawnParticleSafe(player, PARTICLE_VEIL, jitter(eye, gentle ? 0.25 : 0.45), rgba);
    }
}

function spawnDisperseSmoke(player, progress) {
    const eye = eyePosition(player);
    const count = Math.max(1, Math.round(5 * (1 - progress * 0.8)));
    const spread = 0.5 + progress * 1.7;
    const alpha = 0.92 - progress * 0.55;
    const smokeColor = { red: 0.04, green: 0.045, blue: 0.055, alpha };
    for (let i = 0; i < count; i++) {
        spawnParticleSafe(player, PARTICLE_SMOKE, jitter(eye, spread), smokeColor);
    }
    if (progress < 0.7 && Math.random() < 0.6) {
        spawnParticleSafe(player, PARTICLE_EMBER, jitter(eye, 1.6 + progress), undefined);
    }
}

function spawnOutcomeEmbers(player, result) {
    const eye = eyePosition(player);
    const color = outcomeColor(result);
    for (let i = 0; i < 8; i++) {
        spawnParticleSafe(player, PARTICLE_EMBER, jitter(eye, 1.1), color);
    }
}

function applyDirectives(player, directives) {
    for (const directive of directives) {
        switch (directive.type) {
            case 'begin_blackout':
                safeCommand(player, 'camera @s fade time 1.0 8.0 0.5 color 0 0 0');
                safeCommand(player, 'camerashake add @s 0.35 0.4 positional');
                safeSound(player, 'ambient.weather.thunder', { volume: 0.45, pitch: 0.55 });
                break;
            case 'veil':
                spawnVeil(player, directive.progress, directive.gentle);
                break;
            case 'announce': {
                const { announcement, result } = directive;
                safeSetTitle(player, announcement.title, {
                    fadeInDuration: 8,
                    stayDuration: TIMING.announceTicks + TIMING.disperseTicks + 40,
                    fadeOutDuration: 12,
                    subtitle: announcement.subtitle,
                });
                if (result.outcome === 'improved') {
                    safeSound(player, 'random.orb', { volume: 0.42, pitch: 0.8 });
                } else if (result.outcome === 'regressed') {
                    safeSound(player, 'mob.wither.idle', { volume: 0.35, pitch: 0.7 });
                } else {
                    safeSound(player, 'random.click', { volume: 0.25, pitch: 0.6 });
                }
                spawnOutcomeEmbers(player, result);
                break;
            }
            case 'clear_announce':
                safeSetTitle(player, '');
                break;
            case 'begin_disperse':
                safeCommand(player, 'camera @s fade time 0 0 2.8 color 0 0 0');
                safeSound(player, 'ambient.cave.cave_sound', { volume: 0.25, pitch: 0.6 });
                break;
            case 'smoke':
                spawnDisperseSmoke(player, directive.progress);
                break;
            case 'finish':
                safeSetTitle(player, '');
                break;
            default:
                break;
        }
    }
}

function safeSetTitle(player, title, options) {
    try {
        player.onScreenDisplay.setTitle(title, options);
    } catch {
        try {
            player.onScreenDisplay.setTitle(title);
        } catch {
            // Display unavailable.
        }
    }
}

function ensureTicker() {
    if (tickerId !== null) {
        return;
    }
    tickerId = system.runInterval(() => {
        let anyActive = false;
        for (const [id, cine] of [...cinematics]) {
            if (!isActive(cine)) {
                continue;
            }
            const player = findPlayerById(id);
            if (!player) {
                abortCinematic(cine);
                cinematics.delete(id);
                continue;
            }
            applyDirectives(player, stepCinematic(cine));
            if (isActive(cine)) {
                anyActive = true;
            }
        }
        if (!anyActive && tickerId !== null) {
            system.clearRun(tickerId);
            tickerId = null;
        }
    }, 1);
}

// ---------------------------------------------------------------------------
// Event wiring
// ---------------------------------------------------------------------------

// Pure damage scaling: fires once per incoming hit and multiplies the engine's
// incoming damage value by the category factor. Vanilla armor, enchantments,
// effects and difficulty continue to apply through the normal damage pipeline,
// and other addons' modifiers compose multiplicatively without double
// application. The exact internal order of vanilla mitigation is engine-defined;
// this hook only scales the value the engine hands us.
world.beforeEvents.entityHurt.subscribe((event) => {
    try {
        const player = event.hurtEntity;
        if (!isPlayer(player)) {
            return;
        }
        const damage = event.damage;
        if (typeof damage !== 'number' || !Number.isFinite(damage) || damage <= 0) {
            return;
        }
        const id = playerId(player);
        if (!id) {
            return;
        }
        // Cache is the fast path; lazily load from dynamic properties on a miss
        // (reads are allowed in restricted execution) so the very first hit
        // after a join/reload is still scaled.
        let state = stateCache.get(id);
        if (!state) {
            try {
                state = getState(player);
            } catch {
                return;
            }
        }
        const category = classifyDamageSource(event.damageSource);
        const factor = state.categories[category]?.factor ?? CONFIG.maxFactor;
        if (factor < CONFIG.maxFactor) {
            // factor is always >= 0.45, so the result stays > 0; no clamp needed
            // (a fixed floor could otherwise *increase* tiny incoming damage).
            event.damage = damage * factor;
        }
    } catch {
        // Never break the damage pipeline because of adaptation bookkeeping.
    }
});

world.afterEvents.entityHurt.subscribe((event) => {
    const player = asPlayer(event.hurtEntity);
    if (!player) {
        return;
    }
    getState(player);
    rememberWhereabouts(player);
    const category = classifyDamageSource(event.damageSource);
    recordHurt(player, category, event.damage);
});

world.afterEvents.entityDie.subscribe((event) => {
    const player = asPlayer(event.deadEntity);
    if (!player) {
        return;
    }
    const id = playerId(player);
    getState(player);
    rememberWhereabouts(player);
    const state = stateCache.get(id);
    const history = hurtHistory.get(id) || [];
    const category = attributeDeath(event.damageSource, history, system.currentTick);
    const { state: next, result } = resolveDeath(state, category);
    saveState(player, next);

    let cine = cinematics.get(id);
    if (!cine) {
        cine = createCinematic();
        cinematics.set(id, cine);
    }
    const announcement = buildAnnouncement(result);
    applyDirectives(player, startCinematic(cine, result, announcement));
    ensureTicker();
    hurtHistory.delete(id);
});

world.afterEvents.playerSpawn.subscribe((event) => {
    const player = event.player;
    const id = playerId(player);
    if (!id) {
        return;
    }
    stateCache.delete(id);
    getState(player);
    rememberWhereabouts(player);
    hurtHistory.delete(id);
    const cine = cinematics.get(id);
    if (event.initialSpawn) {
        if (cine) {
            abortCinematic(cine);
            cinematics.delete(id);
        }
        safeSetTitle(player, '');
        return;
    }
    if (!cine) {
        return;
    }
    applyDirectives(player, onRespawn(cine));
    ensureTicker();
});

// After-event (not before): the player object is gone, only the stable id
// remains — which is all cleanup needs. This also keeps cleanup out of
// restricted execution.
world.afterEvents.playerLeave.subscribe((event) => {
    cleanupPlayer(event.playerId);
});

// Load existing players that were already online when the script (re)started.
system.run(() => {
    for (const player of world.getPlayers()) {
        getState(player);
    }
});

// ---------------------------------------------------------------------------
// Player-facing adaptation screen
// ---------------------------------------------------------------------------

function openMenu(player, retries = 0) {
    const state = getState(player);
    const form = new ActionFormData()
        .title('§8§lDEATH ADAPTATION§r')
        .body(
            `§7Every death is a chance to evolve.§r\n\n` +
            `§fDeaths:§r ${state.deaths}\n` +
            `§7Select a damage category for details.§r`,
        );
    for (const id of CATEGORY_IDS) {
        if (id === 'unknown') {
            continue;
        }
        const category = CATEGORIES[id];
        const entry = state.categories[id];
        const current = category.baseHearts * entry.factor;
        form.button(
            `§b${category.label}§r\n` +
            `§7${resistancePercent(entry.factor)}% resist · ${formatHearts(category.baseHearts)} → ${formatHearts(current)}§r`,
        );
    }
    form.button('§7How adaptation works§r');

    form.show(player).then((response) => {
        if (response.cancelationReason === FormCancelationReason.UserBusy && retries < 3) {
            system.runTimeout(() => openMenu(player, retries + 1), 20);
            return;
        }
        if (response.canceled || response.selection === undefined) {
            return;
        }
        const ids = CATEGORY_IDS.filter((id) => id !== 'unknown');
        if (response.selection < ids.length) {
            openCategoryDetails(player, ids[response.selection]);
        } else {
            openHelp(player);
        }
    }).catch(() => {
        // Form dismissed by the engine.
    });
}

function openCategoryDetails(player, categoryId) {
    const state = getState(player);
    const category = CATEGORIES[categoryId];
    const entry = state.categories[categoryId];
    const current = category.baseHearts * entry.factor;
    const form = new MessageFormData()
        .title(`§8§l${category.label}§r`)
        .body(
            `${category.description}\n\n` +
            `§fOriginal damage:§r ${formatHearts(category.baseHearts)}\n` +
            `§fCurrent damage:§r §b${formatHearts(current)}§r\n` +
            `§fResistance:§r §b${resistancePercent(entry.factor)}%§r\n` +
            `§fDeaths to this source:§r ${entry.deaths}\n` +
            `§fAdaptation rolls:§r ${entry.attempts}\n` +
            `§fSuccessful adaptations:§r ${entry.successes}\n\n` +
            `§7Maximum resistance: ${resistancePercent(CONFIG.minFactor)}%.§r`,
        )
        .button1('§7Back§r')
        .button2('§7Close§r');
    form.show(player).then((response) => {
        if (!response.canceled && response.selection === 0) {
            openMenu(player);
        }
    }).catch(() => {});
}

function openHelp(player) {
    const form = new MessageFormData()
        .title('§8§lHOW ADAPTATION WORKS§r')
        .body(
            `When you die, the game identifies what killed you and rolls for an adaptation.\n\n` +
            `§bBenefits§r are slightly more likely than setbacks, and most rolls are tiny or neutral. ` +
            `Resistance builds from repeated deaths to the same source, never from other sources.\n\n` +
            `§7Early adaptations are almost imperceptible. Over a long playthrough they accumulate, ` +
            `with diminishing returns capping resistance at ${resistancePercent(CONFIG.minFactor)}% per category.§r\n\n` +
            `Your progress is permanent and saved to your character.`,
        )
        .button1('§7Back§r')
        .button2('§7Close§r');
    form.show(player).then((response) => {
        if (!response.canceled && response.selection === 0) {
            openMenu(player);
        }
    }).catch(() => {});
}

function commandPlayer(origin, message) {
    if (isPlayer(origin?.sourceEntity)) {
        return origin.sourceEntity;
    }
    const named = typeof message === 'string' ? message.trim() : '';
    if (named) {
        return world.getPlayers().find((p) => p.name === named);
    }
    return undefined;
}

try {
    system.beforeEvents.startup.subscribe((event) => {
        event.customCommandRegistry.registerCommand(
            {
                name: 'adapt:menu',
                description: 'View your death-based adaptations',
                cheatsRequired: false,
                permissionLevel: CommandPermissionLevel.Any,
            },
            (origin) => {
                const player = commandPlayer(origin, '');
                if (!player) {
                    return { status: CustomCommandStatus.Failure };
                }
                system.run(() => openMenu(player));
                return { status: CustomCommandStatus.Success };
            },
        );
    });
} catch {
    // Custom commands unavailable on this build; /scriptevent still works.
}

system.afterEvents.scriptEventReceive.subscribe((event) => {
    if (event.id !== 'adaptation:menu' && event.id !== 'adaptation:status') {
        return;
    }
    const player = commandPlayer(
        { sourceEntity: event.sourceEntity || event.initiator },
        event.message,
    );
    if (player) {
        system.run(() => openMenu(player));
    }
});
