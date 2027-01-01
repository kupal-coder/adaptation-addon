/**
 * Deterministic cinematic state machine for the death -> blackout -> reveal ->
 * smoke dispersal sequence. Emits presentation directives that main.js renders;
 * keeping the scheduling pure makes the whole sequence testable without a client.
 */

export const TIMING = Object.freeze({
    fadeTicks: 30,           // 1.5s gradual fade to black
    announceTicks: 110,      // 5.5s to read the adaptation reveal
    disperseTicks: 80,       // 4.0s smoke dispersal on respawn
    veilInterval: 5,         // dark smoke puffs during blackout
    holdVeilInterval: 18,    // slow veil maintenance on the death screen
    disperseInterval: 6,     // wisps during dispersal
});

export function createCinematic() {
    return {
        phase: 'idle',
        tick: 0,
        runId: 0,
        result: null,
        announcement: null,
    };
}

export function isActive(cine) {
    return Boolean(cine && cine.phase !== 'idle');
}

/**
 * Begin a new sequence. Safe to call while another sequence is in flight:
 * the runId changes and all phase timers are reset from zero.
 */
export function startCinematic(cine, result, announcement) {
    cine.phase = 'fading';
    cine.tick = 0;
    cine.runId = (cine.runId || 0) + 1;
    cine.result = result;
    cine.announcement = announcement;
    return [
        { type: 'begin_blackout', runId: cine.runId, result },
        { type: 'veil', progress: 0 },
    ];
}

/** Advance one tick; returns directives for this tick (empty array most ticks). */
export function stepCinematic(cine) {
    const directives = [];
    if (!isActive(cine)) {
        return directives;
    }
    cine.tick += 1;

    if (cine.phase === 'fading') {
        if (cine.tick % TIMING.veilInterval === 0) {
            directives.push({ type: 'veil', progress: cine.tick / TIMING.fadeTicks });
        }
        if (cine.tick >= TIMING.fadeTicks) {
            cine.phase = 'announce';
            cine.tick = 0;
            directives.push({ type: 'announce', announcement: cine.announcement, result: cine.result });
            directives.push({ type: 'veil', progress: 1 });
        }
    } else if (cine.phase === 'announce') {
        if (cine.tick % TIMING.veilInterval === 0) {
            directives.push({ type: 'veil', progress: 1 });
        }
        if (cine.tick >= TIMING.announceTicks) {
            cine.phase = 'await_respawn';
            cine.tick = 0;
        }
    } else if (cine.phase === 'await_respawn') {
        // Keep the screen dark and the result readable until the player respawns.
        if (cine.tick % TIMING.holdVeilInterval === 0) {
            directives.push({ type: 'veil', progress: 1, gentle: true });
        }
    } else if (cine.phase === 'dispersing') {
        if (cine.tick % TIMING.disperseInterval === 0) {
            directives.push({
                type: 'smoke',
                progress: Math.min(1, cine.tick / TIMING.disperseTicks),
            });
        }
        if (cine.tick >= TIMING.disperseTicks) {
            cine.phase = 'idle';
            cine.tick = 0;
            cine.result = null;
            cine.announcement = null;
            directives.push({ type: 'finish', runId: cine.runId });
        }
    }
    return directives;
}

/** Called from playerSpawn when the player actually respawns. */
export function onRespawn(cine) {
    const directives = [];
    if (!isActive(cine)) {
        return directives;
    }
    if (cine.phase === 'await_respawn' || cine.phase === 'announce' || cine.phase === 'fading') {
        cine.phase = 'dispersing';
        cine.tick = 0;
        directives.push({ type: 'clear_announce', runId: cine.runId });
        directives.push({ type: 'begin_disperse', runId: cine.runId });
        directives.push({ type: 'smoke', progress: 0 });
    }
    return directives;
}

export function abortCinematic(cine) {
    const hadSequence = isActive(cine);
    cine.phase = 'idle';
    cine.tick = 0;
    cine.result = null;
    cine.announcement = null;
    return hadSequence;
}
