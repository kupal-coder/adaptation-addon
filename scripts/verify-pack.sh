#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

python3 - <<'PY'
import glob, json, os, re, zipfile

def jload(path):
    with open(path) as f:
        return json.load(f)

# 1. All JSON parses cleanly.
json_files = sorted(glob.glob('Adaptation_BP/**/*.json', recursive=True) +
                    glob.glob('Adaptation_RP/**/*.json', recursive=True))
for p in json_files:
    jload(p)

bp = jload('Adaptation_BP/manifest.json')
rp = jload('Adaptation_RP/manifest.json')
assert bp['format_version'] == 2 and rp['format_version'] == 2
assert bp['header']['min_engine_version'] == [1, 26, 10]
assert rp['header']['min_engine_version'] == [1, 26, 10]
assert bp['header']['version'] == [1, 0, 0] == rp['header']['version']

uuids = [bp['header']['uuid'], bp['modules'][0]['uuid'], rp['header']['uuid'], rp['modules'][0]['uuid']]
assert len(set(uuids)) == 4, 'manifest UUIDs must be distinct'
assert any(d.get('uuid') == bp['header']['uuid'] for d in rp['dependencies']), 'RP must depend on BP'
deps = {(d['module_name'], d['version']) for d in bp['dependencies']}
assert ('@minecraft/server', '2.6.0') in deps
assert ('@minecraft/server-ui', '2.0.0') in deps

# 2. Particles and texture referenced by script actually exist in the RP.
main = open('Adaptation_BP/scripts/main.js').read()
referenced = set(re.findall(r"PARTICLE_\w+\s*=\s*'([\w:]+)'", main))
particle_ids = set()
for p in glob.glob('Adaptation_RP/particles/*.json'):
    particle_ids.add(jload(p)['particle_effect']['description']['identifier'])
    tex = jload(p)['particle_effect']['description']['basic_render_parameters']['texture']
    assert os.path.isfile(os.path.join('Adaptation_RP', tex + '.png')), f'missing texture {tex}'
assert referenced == particle_ids, f'particle mismatch: script={referenced}, rp={particle_ids}'

for icon in ('Adaptation_BP/pack_icon.png', 'Adaptation_RP/pack_icon.png'):
    assert open(icon, 'rb').read(8) == b'\x89PNG\r\n\x1a\n', f'bad PNG {icon}'

# 3. Single current archive, and it matches the source tree byte for byte.
archives = sorted(glob.glob('Adaptation_v*.mcaddon'))
assert len(archives) == 1, f'expected exactly one archive, found {archives}'
source_files = sorted(
    glob.glob('Adaptation_BP/**/*', recursive=True) + glob.glob('Adaptation_RP/**/*', recursive=True)
)
source_files = [p for p in source_files if os.path.isfile(p)]
with zipfile.ZipFile(archives[0]) as zf:
    names = sorted(i.filename for i in zf.infolist() if not i.is_dir())
    assert names == source_files, f'archive/source mismatch:\n{names}\n{source_files}'
    for p in source_files:
        assert zf.read(p) == open(p, 'rb').read(), f'archive content differs: {p}'

print(f'Pack verified: {len(json_files)} JSON files, {len(particle_ids)} particles, {archives[0]}')
PY

for script in Adaptation_BP/scripts/*.js; do
    node --check "$script"
done
