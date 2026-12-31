"""Publish the validated main snapshot without running code from the archive."""
import hashlib
import io
import json
import re
import shutil
import tempfile
import zipfile
from pathlib import Path
from urllib.request import Request, urlopen

API = 'https://api.github.com/repos/Mixyun/plugins'
ARCHIVE = 'https://codeload.github.com/Mixyun/plugins/zip/'
ROOT = Path('/var/lib/mixyun-market')
MIB = 1024 * 1024


def fetch(url, limit=2 * MIB):
    request = Request(url, headers={'User-Agent': 'MixYun-market-sync'})
    with urlopen(request, timeout=25) as response:
        if response.geturl() != url:
            raise ValueError('unexpected redirect')
        data = response.read(limit + 1)
    if len(data) > limit:
        raise ValueError('response too large')
    return data


def head():
    sha = json.loads(fetch(API + '/commits?sha=main&per_page=1'))[0]['sha']
    if not re.fullmatch('[0-9a-f]{40}', sha):
        raise ValueError('invalid commit')
    return sha


def validated(sha):
    url = API + '/actions/workflows/validate.yml/runs?branch=main&event=push&per_page=1'
    run = json.loads(fetch(url))['workflow_runs'][0]
    if (run['head_sha'] != sha or run['head_repository']['full_name'] != 'Mixyun/plugins'
            or run['head_branch'] != 'main' or run['event'] != 'push'):
        return False
    jobs = json.loads(fetch(f"{API}/actions/runs/{int(run['id'])}/jobs"))['jobs']
    return any(job['name'] == 'validate' and job['head_sha'] == sha
               and job['conclusion'] == 'success' for job in jobs)


def stage(archive, sha, dest):
    # Only write allowlisted paths, and only as regular files.
    prefix = 'plugins-' + sha + '/'
    def read(name):
        info = archive.getinfo(prefix + name)
        if info.file_size > 8 * MIB or info.is_dir():
            raise ValueError(name)
        return archive.read(info)

    raw = read('registry.json')
    registry = json.loads(raw)
    if registry['version'] != 2 or registry.get('baseUrl') or not registry['plugins']:
        raise ValueError('expected nonempty relative v2 registry')
    total = len(raw)
    for group in ('plugins', 'themes'):
        for entry in registry[group]:
            name = entry['id']
            path = entry['path']
            if not re.fullmatch('[a-z0-9][a-z0-9-]{0,63}', name) or path != group + '/' + name:
                raise ValueError('invalid package path')
            files = entry['files']
            manifest = 'plugin.json' if group == 'plugins' else 'theme.json'
            if (manifest not in files or len(files) > 64 or len(set(files)) != len(files)
                    or set(files) != set(entry['checksums'])):
                raise ValueError('invalid file list: ' + path)
            (dest / path).mkdir(parents=True)
            for file in files:
                if '..' in file or not all(re.fullmatch('[A-Za-z0-9_-][A-Za-z0-9_.-]*', part)
                                            for part in file.split('/')):
                    raise ValueError('invalid file path')
                data = read(path + '/' + file)
                total += len(data)
                if total > 64 * MIB or hashlib.sha256(data).hexdigest() != entry['checksums'][file]:
                    raise ValueError('size or checksum mismatch: ' + path + '/' + file)
                if file == manifest:
                    meta = json.loads(data)
                    if any(meta[key] != entry[key] for key in ('id', 'version')):
                        raise ValueError('manifest mismatch: ' + path)
                target = dest / path / file
                target.parent.mkdir(exist_ok=True, parents=True)
                target.write_bytes(data)
    (dest / 'registry.json').write_bytes(raw)


def publish(root, sha, data):
    current = root / 'current'
    previous = current.resolve() if current.is_symlink() else None
    with tempfile.TemporaryDirectory(dir=root) as tmp:
        dest = Path(tmp) / 'files'
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            stage(archive, sha, dest)
        if head() != sha:
            raise ValueError('main changed while downloading')
        release = root / sha
        if release.exists():
            if release == previous:
                raise ValueError('already active')
            shutil.rmtree(release)
        dest.rename(release)
        link = Path(tmp) / 'next'
        link.symlink_to(sha)
        link.replace(current)
    print('Published', sha)
    for old in root.iterdir():
        if re.fullmatch('[0-9a-f]{40}', old.name) and old not in (previous, release):
            shutil.rmtree(old)


def main():
    sha = head()
    if (ROOT / 'current').resolve() == ROOT / sha:
        return
    if not validated(sha):
        raise SystemExit('No successful validation for main at ' + sha)
    publish(ROOT, sha, fetch(ARCHIVE + sha, 32 * MIB))


if __name__ == '__main__':
    main()
