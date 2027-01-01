/**
 * Pure gameplay logic for the Death Adaptation addon.
 * No @minecraft/server imports here: everything in this file is deterministic,
 * side-effect free (given an rng), and directly unit-testable.
 */

export const STATE_KEY = 'adaptation:state';
export const LEGACY_STATE_PREFIX = 'adaptation:resist_';
export const BACKUP_KEY = 'adaptation:state.bak';
export const STATE_VERSION = 1;

export const CONFIG = Object.freeze({
    /** Lowest multiplier a category can reach (55% damage reduction). */
    minFactor: 0.45,
    /** Highest multiplier (never worse than unadapted vanilla damage). */
    maxFactor: 1.0,
    /** Probability of a beneficial adaptation while headroom is full. */
    beneficialChance: 0.62,
    /** Probability of a rare unfavorable adjustment. */
    unfavorableChance: 0.12,
    /** Size of a typical adaptation early on, as a fraction of reference damage. */
    earlyStep: 0.024,
    /** Upper bound on a single adaptation's magnitude (fraction of reference damage). */
    lateStep: 0.055,
    /** Total-death ramp: early deaths are deliberately extra cautious. */
    earlyDeathRamp: 8,
    /** Per-category successes needed to reach full step magnitude. */
    categoryMaturity: 12,
    /** Fraction of a beneficial step still applied when approaching the damage floor. */
    headroomFloor: 0.30,
    /** Unfavorable steps are a fraction of a beneficial step of the same roll. */
    unfavorableRatio: 0.34,
    /** Hurt history window (ticks) used to identify the lethal hit. */
    historyWindowTicks: 80,
    /** Maximum number of recent hurt events retained per player. */
    historyMax: 8,
    /** Smallest |delta factor| that is called a full adaptation in the reveal. */
    minorThreshold: 0.011,
});

export const ZOMBIE_TYPES = Object.freeze(new Set([
    'minecraft:zombie',
    'minecraft:husk',
    'minecraft:drowned',
    'minecraft:zombie_villager',
    'minecraft:zombified_piglin',
    'minecraft:zombie_horse',
]));

export const SKELETON_TYPES = Object.freeze(new Set([
    'minecraft:skeleton',
    'minecraft:stray',
    'minecraft:bogged',
    'minecraft:wither_skeleton',
]));

export const ARROW_TYPES = Object.freeze(new Set([
    'minecraft:arrow',
    'minecraft:spectral_arrow',
]));

/**
 * Independent adaptation buckets. `baseHearts` is the vanilla reference hit used
 * for the cinematic reveal and the status screen; actual damage is always scaled
 * from the engine's real damage value by the category factor.
 */
export const CATEGORIES = Object.freeze({
    zombie: {
        label: 'ZOMBIE DAMAGE',
        baseHearts: 3.0,
        adaptable: true,
        description: 'Zombies, husks, drowned, zombie villagers, zombified piglins',
    },
    skeleton: {
        label: 'SKELETON DAMAGE',
        baseHearts: 2.5,
        adaptable: true,
        description: 'Skeletons, strays, bogged and wither skeletons',
    },
    creeper: {
        label: 'CREEPER EXPLOSIONS',
        baseHearts: 12.0,
        adaptable: true,
        description: 'Creeper blasts',
    },
    explosion: {
        label: 'EXPLOSION DAMAGE',
        baseHearts: 10.0,
        adaptable: true,
        description: 'TNT, beds, end crystals, wither and other blasts',
    },
    melee: {
        label: 'CREATURE ATTACKS',
        baseHearts: 3.0,
        adaptable: true,
        description: 'Other hostile creatures and melee impacts',
    },
    projectile: {
        label: 'PROJECTILE DAMAGE',
        baseHearts: 3.0,
        adaptable: true,
        description: 'Fireballs, tridents, spit and other projectiles',
    },
    fall: {
        label: 'FALL DAMAGE',
        baseHearts: 10.0,
        adaptable: true,
        description: 'Landing from a fall',
    },
    fire: {
        label: 'FIRE & LAVA',
        baseHearts: 2.0,
        adaptable: true,
        description: 'Burning, lava, magma, campfires and soul campfires',
    },
    drowning: {
        label: 'DROWNING & SUFFOCATION',
        baseHearts: 1.0,
        adaptable: true,
        description: 'Running out of air or suffocating in blocks',
    },
    magic: {
        label: 'ARCANE DAMAGE',
        baseHearts: 3.0,
        adaptable: true,
        description: 'Magic, wither, sonic booms, lightning and thorns',
    },
    environment: {
        label: 'ENVIRONMENTAL DAMAGE',
        baseHearts: 2.0,
        adaptable: true,
        description: 'Anvils, falling blocks, cactus, freezing, starvation, void, elytra crashes',
    },
    unknown: {
        label: 'UNKNOWN DAMAGE',
        baseHearts: 0,
        adaptable: false,
        description: 'Unclassifiable or scripted damage — no adaptation',
    },
});

export const CATEGORY_IDS = Object.freeze(Object.keys(CATEGORIES));

const CAUSE_CATEGORY = Object.freeze({
    entityAttack: 'melee',
    ramAttack: 'melee',
    maceSmash: 'melee',
    projectile: 'projectile',
    entityExplosion: 'explosion',
    blockExplosion: 'explosion',
    fireworks: 'explosion',
    fall: 'fall',
    fire: 'fire',
    fireTick: 'fire',
    lava: 'fire',
    magma: 'fire',
    campfire: 'fire',
    soulCampfire: 'fire',
    drowning: 'drowning',
    suffocation: 'drowning',
    magic: 'magic',
    wither: 'magic',
    sonicBoom: 'magic',
    lightning: 'magic',
    thorns: 'magic',
    anvil: 'environment',
    fallingBlock: 'environment',
    stalactite: 'environment',
    stalagmite: 'environment',
    piston: 'environment',
    contact: 'environment',
    freezing: 'environment',
    starve: 'environment',
    temperature: 'environment',
    void: 'environment',
    flyIntoWall: 'environment',
    charging: 'environment',
});

export function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

export function round6(value) {
    return Math.round(value * 1e6) / 1e6;
}

/**
 * Map a Bedrock damage source to an adaptation category. Entity identities take
 * precedence over the generic damage cause so zombie variants, skeleton arrows
 * and creeper blasts get their own progression.
 *
 * @param {string} cause EntityDamageCause string value
 * @param {string|undefined} damagingEntityTypeId typeId of damagingEntity
 * @param {string|undefined} damagingProjectileTypeId typeId of damagingProjectile
 */
export function classifyDamage(cause, damagingEntityTypeId, damagingProjectileTypeId) {
    const entity = typeof damagingEntityTypeId === 'string' ? damagingEntityTypeId : '';
    const projectile = typeof damagingProjectileTypeId === 'string' ? damagingProjectileTypeId : '';
    const key = typeof cause === 'string' ? cause : '';

    if (key === 'entityExplosion' && entity === 'minecraft:creeper') {
        return 'creeper';
    }
    if (ZOMBIE_TYPES.has(entity)) {
        return 'zombie';
    }
    if (SKELETON_TYPES.has(entity)) {
        return 'skeleton';
    }
    // Arrows whose shooter isn't reported (or where the engine reports the arrow
    // itself as damagingEntity) still belong to the skeleton archer family.
    if ((key === 'projectile' || key === 'entityAttack') && ARROW_TYPES.has(projectile) &&
        (!entity || ARROW_TYPES.has(entity))) {
        return 'skeleton';
    }
    if (key === 'projectile' && ARROW_TYPES.has(entity)) {
        return 'skeleton';
    }
    return CAUSE_CATEGORY[key] || 'unknown';
}

export function classifyDamageSource(source) {
    if (!source || typeof source !== 'object') {
        return 'unknown';
    }
    // typeId reads can throw on invalid entities (e.g. a projectile that was
    // already removed). Never let classification break the damage pipeline.
    let entityTypeId;
    let projectileTypeId;
    try {
        entityTypeId = source.damagingEntity?.typeId;
    } catch {
        entityTypeId = undefined;
    }
    try {
        projectileTypeId = source.damagingProjectile?.typeId;
    } catch {
        projectileTypeId = undefined;
    }
    return classifyDamage(source.cause, entityTypeId, projectileTypeId);
}

export function categoryLabel(categoryId) {
    return CATEGORIES[categoryId]?.label || 'UNKNOWN DAMAGE';
}

export function createCategoryEntry() {
    return { factor: CONFIG.maxFactor, successes: 0, attempts: 0, deaths: 0 };
}

export function createState() {
    const categories = {};
    for (const id of CATEGORY_IDS) {
        categories[id] = createCategoryEntry();
    }
    return { version: STATE_VERSION, deaths: 0, categories };
}

function toCount(value, max = 1000000) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        return 0;
    }
    return Math.min(max, Math.floor(value));
}

/**
 * Safely normalize persisted data. Never throws; corrupt fields fall back to
 * defaults while valid accumulated adaptations are preserved.
 */
export function sanitizeState(raw) {
    const state = createState();
    if (!raw || typeof raw !== 'object') {
        return state;
    }
    state.version = toCount(raw.version, 1000) || STATE_VERSION;
    state.deaths = toCount(raw.deaths);
    if (raw.categories && typeof raw.categories === 'object') {
        for (const id of CATEGORY_IDS) {
            const entry = raw.categories[id];
            if (!entry || typeof entry !== 'object') {
                continue;
            }
            const factor = Number(entry.factor);
            state.categories[id] = {
                factor: Number.isFinite(factor)
                    ? round6(clamp(factor, CONFIG.minFactor, CONFIG.maxFactor))
                    : CONFIG.maxFactor,
                successes: toCount(entry.successes),
                attempts: toCount(entry.attempts),
                deaths: toCount(entry.deaths),
            };
        }
    }
    return state;
}

export function parseStateJson(text) {
    if (typeof text !== 'string' || !text) {
        return null;
    }
    try {
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || !parsed.categories) {
            return null;
        }
        return sanitizeState(parsed);
    } catch {
        return null;
    }
}

export function serializeState(state) {
    return JSON.stringify(sanitizeState(state));
}

/**
 * Recover per-category factors from older flat dynamic properties.
 * `getProperty` is injected so this stays pure and testable.
 */
export function migrateLegacy(getProperty) {
    const state = createState();
    let found = false;
    for (const id of CATEGORY_IDS) {
        if (id === 'unknown') {
            continue;
        }
        let raw;
        try {
            raw = getProperty(LEGACY_STATE_PREFIX + id);
        } catch {
            continue;
        }
        const factor = Number(raw);
        if ((typeof raw === 'number' || typeof raw === 'string') && Number.isFinite(factor)) {
            state.categories[id].factor = round6(clamp(factor, CONFIG.minFactor, CONFIG.maxFactor));
            found = true;
        }
    }
    return found ? state : null;
}

/**
 * Decide the outcome of a lethal death without mutating state.
 *
 * Beneficial adjustments are more likely than unfavorable ones, magnitudes are
 * randomized, and both the chance and size of improvement shrink as resistance
 * accumulates. Early deaths use an extra caution ramp so a handful of deaths
 * cannot meaningfully change the game.
 */
export function rollAdaptation(state, categoryId, rng = Math.random) {
    const category = CATEGORIES[categoryId];
    const entry = state.categories[categoryId];
    const oldFactor = round6(clamp(entry?.factor ?? CONFIG.maxFactor, CONFIG.minFactor, CONFIG.maxFactor));
    const baseHearts = category?.baseHearts || 0;
    const oldHearts = baseHearts * oldFactor;

    const emptyResult = (outcome, descriptor, reason) => ({
        outcome,
        descriptor,
        reason,
        categoryId,
        label: categoryLabel(categoryId),
        baseHearts,
        oldFactor,
        newFactor: oldFactor,
        oldHearts,
        newHearts: oldHearts,
        deltaHearts: 0,
        deltaFactor: 0,
        beneficialChance: 0,
    });

    if (!category || !category.adaptable || !entry) {
        return emptyResult('none', 'NO ADAPTATION THIS TIME', 'unadaptable');
    }

    const headroom = clamp((oldFactor - CONFIG.minFactor) / (CONFIG.maxFactor - CONFIG.minFactor), 0, 1);
    const deathRamp = 0.35 + 0.65 * Math.min(1, (state.deaths + 1) / CONFIG.earlyDeathRamp);
    const maturity = Math.min(1, entry.successes / CONFIG.categoryMaturity);
    const stepScale = (CONFIG.earlyStep + (CONFIG.lateStep - CONFIG.earlyStep) * maturity) * deathRamp;
    const noise = 0.35 + 0.65 * rng();
    const baseMagnitude = stepScale * noise;

    const beneficialChance = CONFIG.beneficialChance * (0.35 + 0.65 * headroom);
    const unfavorableChance = CONFIG.unfavorableChance * (1 - 0.4 * maturity);
    const roll = rng();

    let deltaFactor = 0;
    let outcome = 'none';
    let descriptor = 'NO ADAPTATION THIS TIME';
    let reason = 'neutral';

    if (roll < beneficialChance) {
        const headroomScale = CONFIG.headroomFloor + (1 - CONFIG.headroomFloor) * headroom;
        const available = oldFactor - CONFIG.minFactor;
        deltaFactor = -Math.min(baseMagnitude * headroomScale, available);
        if (deltaFactor < -1e-6) {
            outcome = 'improved';
            descriptor = Math.abs(deltaFactor) < CONFIG.minorThreshold
                ? 'MINOR ADAPTATION'
                : 'RESISTANCE IMPROVED';
            reason = 'beneficial';
        } else {
            reason = 'floor';
        }
    } else if (roll < beneficialChance + unfavorableChance) {
        const available = CONFIG.maxFactor - oldFactor;
        deltaFactor = Math.min(baseMagnitude * CONFIG.unfavorableRatio * (0.5 + rng()), available);
        if (deltaFactor > 1e-6) {
            outcome = 'regressed';
            descriptor = Math.abs(deltaFactor) < CONFIG.minorThreshold
                ? 'SLIGHT SENSITIVITY'
                : 'ADAPTATION FALTERED';
            reason = 'unfavorable';
        } else {
            reason = 'baseline';
        }
    }

    const newFactor = round6(clamp(oldFactor + deltaFactor, CONFIG.minFactor, CONFIG.maxFactor));
    const appliedDelta = round6(newFactor - oldFactor);
    const newHearts = baseHearts * newFactor;

    return {
        outcome,
        descriptor,
        reason,
        categoryId,
        label: category.label,
        baseHearts,
        oldFactor,
        newFactor,
        oldHearts,
        newHearts,
        deltaHearts: newHearts - oldHearts,
        deltaFactor: appliedDelta,
        beneficialChance,
    };
}

/**
 * Apply a death to a state, returning a new state plus the reveal result.
 */
export function resolveDeath(state, categoryId, rng = Math.random) {
    const next = sanitizeState(state);
    next.deaths += 1;
    const entry = next.categories[categoryId];
    if (entry && CATEGORIES[categoryId]?.adaptable) {
        entry.deaths += 1;
        entry.attempts += 1;
    }
    const result = rollAdaptation(next, categoryId, rng);
    if (entry && result.outcome === 'improved') {
        entry.factor = result.newFactor;
        entry.successes += 1;
    } else if (entry && result.outcome === 'regressed') {
        entry.factor = result.newFactor;
    }
    return { state: next, result };
}

/**
 * Given a death event and the recent hurt history, identify the category of the
 * hit that actually killed the player. The death event's damageSource is used
 * when specific, otherwise the most recent lethal/subtle hit in the window wins.
 */
export function attributeDeath(deathSource, history, currentTick) {
    const deathCategory = classifyDamageSource(deathSource);
    const recent = Array.isArray(history)
        ? history.filter((h) => h && currentTick - h.tick <= CONFIG.historyWindowTicks)
        : [];

    // A history entry that dropped the player to <= 0 HP is the strongest signal.
    for (let i = recent.length - 1; i >= 0; i--) {
        const hit = recent[i];
        if (hit.hpAfter !== undefined && hit.hpAfter <= 0 && hit.category && hit.category !== 'unknown') {
            return hit.category;
        }
    }

    // The death event often carries the full source (entity/projectile); prefer it
    // when it identifies something more specific than a generic history entry.
    if (deathCategory !== 'unknown') {
        return deathCategory;
    }
    // Only fall back to history when the death source is genuinely generic
    // ('none' / missing). Explicitly unadaptable causes such as /kill
    // (selfDestruct) or script overrides must never inherit a recent hit's
    // category — that would grant adaptation for a death the player did not
    // actually die from.
    const cause = deathSource && typeof deathSource === 'object' ? deathSource.cause : undefined;
    if (cause !== undefined && cause !== null && cause !== '' && cause !== 'none') {
        return 'unknown';
    }
    for (let i = recent.length - 1; i >= 0; i--) {
        const hit = recent[i];
        if (hit.category && hit.category !== 'unknown') {
            return hit.category;
        }
    }
    return deathCategory;
}

export function formatHearts(hearts) {
    return `${Number(hearts).toFixed(2)} ♥`;
}

export function resistancePercent(factor) {
    return ((1 - clamp(factor, CONFIG.minFactor, CONFIG.maxFactor)) * 100).toFixed(1);
}

/**
 * Build the exact centered reveal lines. Uses two decimals so even a 0.02-heart
 * adjustment is visible.
 */
export function buildAnnouncement(result) {
    const color = result.outcome === 'improved'
        ? '§b'
        : result.outcome === 'regressed'
            ? '§c'
            : '§7';
    const lines = ['§8§lDEATH ADAPTATION§r'];
    if (result.outcome === 'none' && result.reason === 'unadaptable') {
        lines.push('§7UNCLASSIFIABLE DEATH§r');
        lines.push('§7NO ADAPTATION THIS TIME§r');
    } else {
        lines.push(`${color}${result.label}§r`);
        lines.push(`§f${formatHearts(result.oldHearts)} §7→§r ${color}${formatHearts(result.newHearts)}§r`);
        lines.push(`${color}${result.descriptor}§r`);
    }
    return {
        title: lines[0],
        subtitle: lines.slice(1).join('\n'),
        lines,
    };
}
