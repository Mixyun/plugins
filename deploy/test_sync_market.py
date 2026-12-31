import hashlib
import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

import sync_market as sync


def snapshot(sha, file='index.js', corrupt=False, base=''):
    manifest = {'id': 'demo', 'version': '1.0.0'}
    files = {'plugin.json': json.dumps(manifest).encode(), file: b'export default () => {}'}
    entry = dict(manifest, path='plugins/demo', files=list(files),
                 checksums={k: hashlib.sha256(v).hexdigest() for k, v in files.items()})
    index = {'version': 2, 'baseUrl': base, 'plugins': [entry], 'themes': []}
    buf = io.BytesIO()
    prefix = 'plugins-' + sha + '/'
    with zipfile.ZipFile(buf, 'w') as z:
        z.writestr(prefix + 'registry.json', json.dumps(index))
        z.writestr(prefix + 'unlisted.txt', 'private')
        if corrupt:
            files[file] = b'changed'
        for name, data in files.items():
            z.writestr(prefix + entry['path'] + '/' + name, data)
    return buf.getvalue()


class PublishTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.current = self.root / 'current'
        self.publish('a' * 40)

    def publish(self, sha, **kwargs):
        with patch.object(sync, 'head', return_value=sha):
            sync.publish(self.root, sha, snapshot(sha, **kwargs))

    def test_only_listed_files_and_one_previous_snapshot(self):
        self.publish('b' * 40)
        self.publish('c' * 40)
        self.assertEqual(self.current.resolve(), self.root / ('c' * 40))
        self.assertFalse((self.current / 'unlisted.txt').exists())
        self.assertTrue((self.current / 'plugins/demo/index.js').is_file())
        self.assertTrue((self.root / ('b' * 40)).is_dir())
        self.assertFalse((self.root / ('a' * 40)).exists())

    def test_preserves_live_release_on_failure(self):
        for bad in ({'file': '../../outside'}, {'corrupt': True}, {'base': 'https://example.org/'}):
            with self.assertRaises(ValueError):
                self.publish('b' * 40, **bad)
        with patch.object(sync, 'head', return_value='c' * 40), self.assertRaises(ValueError):
            sync.publish(self.root, 'b' * 40, snapshot('b' * 40))
        self.assertEqual(self.current.resolve(), self.root / ('a' * 40))
        self.assertEqual(len(list(self.root.iterdir())), 2)

    def test_validation_must_cover_the_exact_commit(self):
        sha = 'b' * 40
        run = {'head_sha': sha, 'head_repository': {'full_name': 'Mixyun/plugins'},
               'event': 'push', 'head_branch': 'main', 'id': 1}
        for job_sha, result, expected in [(sha, 'failure', False), ('a'*40, 'success', False),
                                           (sha, 'success', True)]:
            job = {'name': 'validate', 'head_sha': job_sha, 'conclusion': result}
            replies = [json.dumps({'workflow_runs': [run]}), json.dumps({'jobs': [job]})]
            with patch.object(sync, 'fetch', side_effect=replies):
                self.assertEqual(sync.validated(sha), expected)
