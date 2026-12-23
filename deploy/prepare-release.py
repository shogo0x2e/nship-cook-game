#!/usr/bin/env python3
"""Run in hosted CI: verify the account image, then export a public release."""
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import time
import urllib.error
import urllib.request
import uuid


def run(*args):
    return subprocess.check_output(args, text=True).strip()


CHANNELS = {
    'production': {
        'ref': 'refs/heads/production',
        'prefix': 'production',
        'allowed_origins': 'https://coto.shogo0x2e.com,https://cookgame.shogo0x2e.com',
        'experience_origin': 'https://cookgame.shogo0x2e.com',
        'env': [('DATA_DIR', '/data'), ('ALLOWED_ORIGINS', 'https://coto.shogo0x2e.com,https://cookgame.shogo0x2e.com')],
        'staging': False,
    },
    'staging': {
        'ref': 'refs/heads/main',
        'prefix': 'staging',
        'allowed_origins': 'https://coto-stg.shogo0x2e.com',
        'experience_origin': 'https://coto-stg.shogo0x2e.com',
        'env': [('APP_ENV', 'staging'), ('ROBOTS_NOINDEX', '1'), ('DISABLE_ANALYTICS', '1'),
                ('ALLOWED_ORIGINS', 'https://coto-stg.shogo0x2e.com'),
                ('PORT', '8787'), ('HOST', '0.0.0.0'), ('NODE_ENV', 'production'), ('DATA_DIR', '/data')],
        'staging': True,
    },
}


def verify_image(image, revision, channel):
    name = 'cookgame-ci-' + uuid.uuid4().hex[:12]
    try:
        run('docker', 'run', '-d', '--name', name, '--init', '--read-only',
            '--user', '1000:1000', '--cap-drop', 'ALL',
            '--security-opt', 'no-new-privileges:true', '--memory', '384m',
            '--cpus', '0.5', '--pids-limit', '64',
            '--tmpfs', '/tmp:size=16m,noexec,nosuid',
            '--tmpfs', '/data:uid=1000,gid=1000,mode=0700,size=32m',
            *[arg for key, value in channel['env'] for arg in ('-e', f'{key}={value}')],
            '-p', '127.0.0.1::8787', image)
        port = run('docker', 'port', name, '8787/tcp').rsplit(':', 1)[1]
        base = 'http://127.0.0.1:' + port
        for _ in range(45):
            try:
                with urllib.request.urlopen(urllib.request.Request(base + '/api/version', headers={'Host': 'localhost:8787'}), timeout=2) as response:
                    version = json.load(response)
                    if channel['staging']:
                        assert response.headers.get('X-Robots-Tag') == 'noindex, nofollow'
                    else:
                        assert response.headers.get('X-Robots-Tag') is None
                assert version == {'revision': revision, 'authentication': 'family-account-v1'}, version
                break
            except (OSError, ValueError):
                time.sleep(1)
        else:
            raise RuntimeError('Account image did not become ready')
        if channel['staging']:
            with urllib.request.urlopen(urllib.request.Request(base + '/robots.txt', headers={'Host': 'localhost:8787'}), timeout=5) as response:
                assert response.status == 200
                assert response.headers['Content-Type'] == 'text/plain; charset=utf-8'
                assert response.headers.get('X-Robots-Tag') == 'noindex, nofollow'
                assert response.read() == b'User-agent: *\nDisallow: /\n'
            with urllib.request.urlopen(urllib.request.Request(base + '/api/runtime-config', headers={'Host': 'localhost:8787'}), timeout=5) as response:
                runtime = json.load(response)
            assert runtime == {'appEnv': 'staging', 'robotsNoindex': True, 'disableAnalytics': True, 'analyticsEnabled': False}, runtime
        try:
            urllib.request.urlopen(urllib.request.Request(base + '/api/auth/me', headers={'Host': 'localhost:8787'}), timeout=3)
        except urllib.error.HTTPError as error:
            assert error.code == 401
        else:
            raise RuntimeError('Unauthenticated account access was accepted')
        # The production build must contain both entry points and all generated avatar sprites.
        for path in ['/', '/legacy.html', '/poc.html', '/avatar/background.png', '/avatar/body.png',
                     '/avatar/sleeve.png', '/avatar/hand.png']:
            request = urllib.request.Request(base + path, headers={'Host': 'localhost:8787'})
            with urllib.request.urlopen(request, timeout=5) as response:
                data = response.read()
                assert response.status == 200 and data, path
                if path.endswith('.png'):
                    assert response.headers['Content-Type'] == 'image/png', path
                    assert data.startswith(b'\x89PNG\r\n\x1a\n'), path
                else:
                    assert b'type="module"' in data, path
        # Exercise the anonymous PoC against the actual read-only image and its durable volume.
        with urllib.request.urlopen(urllib.request.Request(base + '/api/experience-version', headers={'Host': 'localhost:8787'}), timeout=5) as response:
            flow = json.load(response)
        assert flow['flow'] == 'anonymous-poc-v1' and flow['persistence'] == 'sqlite'
        experience_id, key = '7K3M9R', uuid.uuid4().hex + uuid.uuid4().hex
        payload = {'questionnaireVersion': flow['questionnaireVersion'], 'recipeVersion': flow['recipeVersion'],
                   'conceptVersion': flow['conceptVersion'], 'deviceId': str(uuid.uuid4()), 'sequence': 1, 'age': 8, 'demo': True, 'stage': 'done',
                   'selectedIngredients': ['rice'], 'evidence': {'rice': {'offered': 1, 'caught': 1}}, 'recipeId': 'curry',
                   'child': {'answers': {'game_fun': 7, 'help_intent': 6}, 'playFrequency': 'two_to_three_days', 'comment': ''},
                   'parent': {'answers': {'task_feasibility': 6, 'continued_use': 5, 'meal_preparation_ease': 5, 'child_initiative': 6}, 'comment': '', 'gameplayStatus': 'smooth', 'gameplayComment': 'CI demo', 'employmentStatus': 'yes'},
                   'serviceFeedback': {'interestedFeatures': ['food_learning'], 'comment': 'CI demo'},
                   'payment': {'kind': 'free', 'maxMonthlyYen': 0}, 'complete': True}
        headers = {'Host': 'localhost:8787', 'Origin': channel['experience_origin'],
                   'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json'}
        request = urllib.request.Request(base + '/api/experiences/' + experience_id, data=json.dumps(payload).encode(), headers=headers, method='PUT')
        with urllib.request.urlopen(request, timeout=5) as response:
            saved = json.load(response)
        assert saved['complete'] and saved['receipt'] == experience_id
        with urllib.request.urlopen(request, timeout=5) as response:
            assert json.load(response)['receipt'] == saved['receipt']
        summary = json.loads(run('docker', 'exec', name, 'node', 'scripts/export-surveys.mjs'))
        assert summary['count'] == 0  # CI/demo answers must not enter the real aggregate.
        summary = json.loads(run('docker', 'exec', name, 'node', 'scripts/export-surveys.mjs', '--include-demo'))
        assert summary['byChildPlayFrequency'] == {'two_to_three_days': 1}
        assert summary['count'] == 1 and summary['featureInterests']['food_learning'] == 1 and summary['browserIdentifiers']['distinctBrowsers'] == 1
        assets = json.loads(Path('src/experience-data.json').read_text())
        paths = [r['image'] for r in assets['recipes']] + list({r['tasks'][0]['photo'] for r in assets['recipes']})
        paths += ['/experience/assets/concept-' + slug + '.webp' for slug in ['game-recipe', 'food-learning', 'challenge-feedback', 'expert-recipes', 'family-schedule']]
        paths += ['/experience/assets/concept-expert-recipes-v3.webp', '/experience/assets/concept-family-schedule-v3.webp', '/experience/assets/concept-family-schedule-v4.webp', '/experience/assets/household-vegetable-storage-v1.webp']
        flow_photos = json.loads(Path('design/recipe-prototype/flow-photo-data.json').read_text())
        paths += sorted({step['photo'] for recipe in flow_photos['recipes'].values() for step in recipe.values()})
        paths += ['/experience/assets/household-fridge-v1.webp', '/experience/assets/intro-flow-v2.webp',
                  '/experience/assets/concept-food-learning-v2.webp', '/experience/assets/concept-challenge-feedback-v2.webp']
        for path in paths:
            with urllib.request.urlopen(urllib.request.Request(base + path, headers={'Host': 'localhost:8787'}), timeout=5) as response:
                assert response.headers['Content-Type'] == 'image/webp' and response.read(4) == b'RIFF', path
        for path in ['/favicon.ico', '/favicon-32.png', '/favicon-192.png']:
            with urllib.request.urlopen(urllib.request.Request(base + path, headers={'Host': 'localhost:8787'}), timeout=5) as response:
                assert response.status == 200 and len(response.read()) > 100, path
    finally:
        subprocess.run(['docker', 'rm', '-f', name], check=False, stdout=subprocess.DEVNULL)


def main():
    channel_name = os.environ.get('RELEASE_CHANNEL', 'production')
    if channel_name not in CHANNELS:
        raise ValueError(f'Unknown RELEASE_CHANNEL: {channel_name}')
    channel = CHANNELS[channel_name]
    revision = os.environ['GITHUB_SHA']
    assert re.fullmatch(r'[0-9a-f]{40}', revision)
    assert os.environ['GITHUB_REPOSITORY'] == 'shogo0x2e/nship-cook-game'
    assert os.environ['GITHUB_REF'] == channel['ref']
    image = 'nship-cook-game:' + channel['prefix'] + '-' + revision
    inspect = json.loads(run('docker', 'image', 'inspect', image))[0]
    assert inspect['Architecture'] == 'amd64' and inspect['Os'] == 'linux'
    assert inspect['Config']['Labels']['org.opencontainers.image.revision'] == revision
    assert 'APP_REVISION=' + revision in inspect['Config']['Env']
    assert inspect['Config']['User'] in ('node', '1000', '1000:1000')
    verify_image(image, revision, channel)
    folder = Path('release')
    folder.mkdir(exist_ok=False)
    archive = folder / 'image.tar.gz'
    with archive.open('wb') as output:
        with gzip.GzipFile(fileobj=output, mode='wb', mtime=0) as compressed:
            process = subprocess.Popen(['docker', 'image', 'save', image], stdout=subprocess.PIPE)
            try:
                while chunk := process.stdout.read(1024 * 1024):
                    compressed.write(chunk)
            finally:
                process.stdout.close()
            if process.wait() != 0:
                raise RuntimeError('Docker export failed')
    with archive.open('rb') as stream:
        digest = hashlib.file_digest(stream, 'sha256').hexdigest()
    manifest = {
        'schema': 1, 'git_sha': revision, 'platform': 'linux/amd64',
        'image': image, 'image_id': inspect['Id'],
        'archive': 'image.tar.gz', 'archive_bytes': archive.stat().st_size,
        'archive_sha256': digest, 'repository_id': 1459657365,
        'workflow_run_id': int(os.environ['GITHUB_RUN_ID']),
        'authentication': 'family-account-v1',
    }
    (folder / 'release.json').write_text(json.dumps(manifest, indent=2) + '\n')
    print('Account image verified; release archive and SHA-256 manifest prepared')


if __name__ == '__main__':
    main()
