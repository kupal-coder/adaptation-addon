# Death Adaptation (Minecraft Bedrock Addon)

**Death is not just a setback — it is a chance to evolve.**

Every time you die, the addon identifies the damage source that actually killed you and rolls for a tiny, randomized adaptation to that specific category of danger. Most changes are negligible; some are beneficial, a few are unfavorable, and sometimes nothing happens at all. Over many deaths, the accumulated changes turn a fragile character into one that has visibly hardened against the threats it has faced most often.

Requires **Minecraft Bedrock 1.26.10+** (stable `@minecraft/server` 2.6.0 and `@minecraft/server-ui` 2.0.0 — no experiments, no cheats required for the core feature).

## Install

1. Import `Adaptation_v1.0.0.mcaddon` directly (or copy `Adaptation_BP/` and `Adaptation_RP/` into your `development_behavior_packs` / `development_resource_packs` folders).
2. Activate both **Death Adaptation** (behavior pack) and **Death Adaptation FX** (resource pack) on your world.
3. Die. Watch the reveal. Type `/adapt:menu` whenever you want to inspect your adaptations.

## What the mechanic actually does

### Damage categories are independent

A death to a zombie only builds resistance to zombie-family attacks; it does nothing for arrows, fire, falls, or explosions. Variants are grouped sensibly rather than spawning a separate bucket for every entity:

| Category | Covers | Reference hit |
|---|---|---|
| Zombie damage | Zombie, husk, drowned, zombie villager, zombified piglin, zombie horse | 3.00 ♥ |
| Skeleton damage | Skeleton, stray, bogged, wither skeleton (arrows & melee) | 2.50 ♥ |
| Creeper explosions | Creeper blasts | 12.00 ♥ |
| Explosion damage | TNT, beds, end crystals, other entity/block blasts | 10.00 ♥ |
| Creature attacks | Other hostile melee attacks, ram attacks, mace smashes | 3.00 ♥ |
| Projectile damage | Fireballs, tridents, spit, non-skeleton projectiles | 3.00 ♥ |
| Fall damage | Falling onto the ground | 10.00 ♥ |
| Fire & lava | Fire, burning, lava, magma, campfires, soul campfires | 2.00 ♥ |
| Drowning & suffocation | Out of air, suffocating in blocks | 1.00 ♥ |
| Arcane damage | Magic, wither, sonic booms, lightning, thorns | 3.00 ♥ |
| Environmental damage | Anvils, falling blocks, blocks, freezing, starvation, void, elytra crashes | 2.00 ♥ |
| Unknown | `/kill`, scripted/override damage, unmapped causes — **no adaptation** | — |

### Lethal-source attribution

The engine records a short rolling history of recent hits (including the health remaining after each hit). On death, the addon combines that history with `entityDie.damageSource` so the **hit that actually reduced health to zero** is credited, even if the death event reports a generic cause or a different source fired immediately before death. Explicitly unadaptable deaths (`/kill`, script overrides) never inherit a recent hit's category.

### Randomized, subtly biased progression

Each death rolls once against the lethal category:

- **~62% beneficial** at full headroom, **~26% neutral**, **~12% unfavorable** (at vanilla baseline, unfavorable rolls resolve to neutral so you are never worse than an unadapted player).
- **Magnitude is randomized** per roll and starts tiny: early successful adaptations are typically between **0.005 and 0.02** of the factor (0.015–0.06 ♥ on a 3 ♥ zombie hit).
- **Early caution ramp**: the first several deaths scale all adjustments down so a few unlucky deaths can never make you dramatically stronger.
- **Diminishing returns**: both the chance and the size of improvement shrink as resistance grows, with a hard cap of **55% resistance** (`factor = 0.45`) per category. You can never become invulnerable, and adapting to zombies has zero effect on fire.
- **Unfavorable adjustments** can slightly erode accumulated resistance (at most ~1/3 the size of a beneficial step), keeping long-term progression organic rather than a monotonic ladder.

Example progression for a player who dies *exclusively* to zombies (seeded simulation via `npm run balance`):

| Deaths | Successful adaptations | Zombie damage | Resistance |
|---:|---:|---:|---:|
| 1 | 0 | 3.00 ♥ | 0.0% |
| 5 | 3 | 2.90 ♥ | 3.4% |
| 10 | 7 | 2.64 ♥ | 12.1% |
| 20 | 10 | 2.34 ♥ | 22.0% |
| 40 | 13 | 2.21 ♥ | 26.5% |
| 80 | 23 | 1.69 ♥ | 43.8% |
| 150 | 36 | 1.39 ♥ | 53.7% |

These are illustrative outcomes of one random seed, **not** a fixed sequence. In normal play, deaths are spread across many categories, so each individual resistance grows much more slowly.

### Real damage integration

Adaptation multiplies the player's incoming `damage` in `world.beforeEvents.entityHurt` — the engine's pre-damage hook. There is exactly one multiplication per incoming hit, so:

- vanilla armor, Protection, resistance potions, shields, and i-frames all keep working normally through the standard damage pipeline (the exact internal order of vanilla mitigation is engine-defined; this hook scales the value the engine hands it);
- other addons' damage modifiers compose multiplicatively instead of being overwritten;
- resistance is never applied twice and never leaks to other entities.

## Cinematic death & adaptation reveal

1. **Death** — the lethal source is attributed and the adaptation is rolled and saved immediately.
2. **Blackout** — the screen darkens over ~1.5s while dense dark smoke puffs envelop the view. With cheats ON, `/camera ... fade` reinforces the full-screen fade; with cheats OFF, the custom smoke veil alone provides the transition.
3. **Announcement** — near the center of the screen:

   ```text
   DEATH ADAPTATION
   ZOMBIE DAMAGE
   3.00 ♥ → 2.94 ♥
   MINOR ADAPTATION
   ```

   Values use two decimals so tiny adjustments remain visible. Outcomes read `RESISTANCE IMPROVED`, `MINOR ADAPTATION`, `ADAPTATION FALTERED`, `SLIGHT SENSITIVITY`, or `NO ADAPTATION THIS TIME`, with a subtle tint and sound cue.
4. **Smoke dispersal** — once you respawn, the announcement fades and the dark screen dissolves through drifting, expanding smoke wisps, revealing the respawned player and surroundings over ~4 seconds.
5. **Return to gameplay** — the single per-player ticker stops, all titles/FX clear, and normal control resumes. Dying again mid-sequence resets the cinematic cleanly with no leaked timers.

## Viewing your adaptations

- `/adapt:menu` — opens the adaptation screen (no cheats required). Lists every category with its current resistance percentage and original → current damage. Tap a category for deaths, rolls, successful adaptations, and the 55% cap; tap **How adaptation works** for the rules.
- `/scriptevent adaptation:menu` — alternative trigger for command blocks/NPC dialogue (optionally pass a player name as the message).

Nothing is shown during ordinary gameplay; the death reveal is the primary feedback.

## Persistence

All state is stored on the **player entity** in dynamic properties (`adaptation:state`), so it survives death, respawn, leaving/rejoining, world reload, and game restarts. A rolling backup (`adaptation:state.bak`) is written before each update; corrupt, missing, out-of-range, or legacy flat per-category properties are sanitized or migrated safely without wiping valid accumulated progress.

## Tuning

All balance constants live at the top of `Adaptation_BP/scripts/core.js` in `CONFIG`, plus stage durations in `Adaptation_BP/scripts/cinematic.js` (`TIMING`):

| Knob | Default | Meaning |
|---|---|---|
| `minFactor` | `0.45` | Hard floor = 55% maximum resistance |
| `maxFactor` | `1.0` | Never worse than vanilla damage |
| `beneficialChance` | `0.62` | Beneficial roll chance at full headroom |
| `unfavorableChance` | `0.12` | Unfavorable roll chance |
| `earlyStep` | `0.024` | Early per-adaptation magnitude |
| `lateStep` | `0.055` | Mature per-adaptation magnitude ceiling |
| `earlyDeathRamp` | `8` | Deaths before the early caution ramp reaches 100% |
| `categoryMaturity` | `12` | Successful adaptations to reach full step size |
| `headroomFloor` | `0.30` | Diminishing-returns multiplier near the floor |
| `unfavorableRatio` | `0.34` | Unfavorable step relative to beneficial step |
| `historyWindowTicks` | `80` | Hurt-history window for lethal attribution |

## Development

```bash
npm test            # syntax checks, 15 core assertions, 12 integration scenarios
npm run check       # tests + pack/asset/parity verification
npm run balance     # print a seeded progression curve
npm run assets      # regenerate the smoke texture and pack icons (pure Python, no deps)
npm run pack        # rebuild Adaptation_v1.0.0.mcaddon from source
```

### Architecture

- `Adaptation_BP/scripts/core.js` — pure, side-effect-free classification, attribution, probability, state sanitization/migration, and reveal formatting.
- `Adaptation_BP/scripts/cinematic.js` — pure tick-based state machine emitting presentation directives.
- `Adaptation_BP/scripts/main.js` — Bedrock event wiring, dynamic properties, UI forms, custom command, particles, titles, sounds, and cheats-enhanced camera fades.
- `Adaptation_RP/particles/*.particle.json` + `textures/particle/adaptation_smoke.png` — dark veil, dispersing smoke, and tinted embers.
- `tests/mock-server.mjs`, `tests/mock-server-ui.mjs`, `tests/loader.mjs` — mock of the stable 2.6.0 API surface (including the vanilla damage pipeline) used by the integration suite.

**Engine note:** `min_engine_version` is `[1, 26, 10]` because mutable `world.beforeEvents.entityHurt.damage` (the clean way to scale damage inside vanilla calculations) became stable in `@minecraft/server` 2.6.0. Declaring an older engine version would advertise an API the game cannot provide.
