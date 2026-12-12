"""Tests use only a disposable synthetic Mac v2 project."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import storage
from flow_local import call, tools
from model import PACKAGE, dump, paths, read_source
from storage import restore

APP = '空白验证'
ADD = [{'op':'log', 'flow':'main', 'text':'YD-B1 主流程开始'},
       {'op':'add_flow', 'flow':'process90', 'name':'验证子流程', 'text':'YD-B2 子流程执行'},
       {'op':'call', 'flow':'main', 'target':'process90'},
       {'op':'log', 'flow':'main', 'text':'YD-B3 主流程结束'}]


def make_blank(root):
    (root/'.dev').mkdir(parents=True)
    pkg = dict(name=APP, uuid='synthetic-local-only', package_version=2, startup='main',
               flows=[{'filename':'main','name':'main','kind':'Visual'}])
    (root/PACKAGE).write_bytes(dump(pkg, b'\n'))
    flow = dict(name='main', memo='我的自动化应用', kind='visual', blocks=[])
    (root/'.dev/main.flow.json').write_bytes(dump(flow))
    (root/'main.py').write_bytes(b'import xbot\r\nimport xbot_visual\r\nfrom . import package\r\n'
                                 b'import time\r\n\r\ndef main(args):\r\n    pass\r\n')


class TestWrite(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.base = Path(self.tmp.name)
        self.root = self.base / 'test-app/xbot_robot'
        self.bak = self.base / 'backups'
        self.conf = (self.bak, APP)
        make_blank(self.root)
        self.original = read_source(self.root)
        self.args = self.preview(ADD)

    def preview(self, ops):
        result = call(self.root,None,'flow_preview',dict(ops=ops))
        return dict(ops=ops,revision=result['revision'],draft_revision=result['draft_revision'])

    def apply(self, args=None):
        return call(self.root, None, 'flow_apply', args or self.args, self.conf)

    def test_blank_initialization(self):
        self.assertFalse((self.root/'.dev/main.pdb').exists())
        app, _ = self.original.plan([ADD[0]])
        self.assertEqual(app.files['.dev/main.pdb'], b'10,10')
        self.assertIn('YD-B1 主流程开始',app.files['main.py'].decode())
        self.assertEqual(app.blocks('main')['blocks'][0]['lines'],(10,10))

    def test_unknown_blank_is_rejected(self):
        (self.root/'main.py').write_text('def main(args):\n    print(123)\n')
        with self.assertRaises(ValueError):
            self.preview(ADD)

    def test_selfcheck_blank(self):
        from verify_project import verify
        result = verify(self.root)
        self.assertEqual(result['blank_templates'], 1)
        self.assertTrue(result['source_unchanged'] and result['subflow_roundtrip'])
        self.assertEqual(read_source(self.root).files, self.original.files)

    def test_mac_tabs_protect_subflow(self):
        self.apply()
        original = read_source(self.root)
        ident = original.blocks('main')['blocks'][1]['id']
        deletion = self.preview([dict(op='remove', flow='main', id=ident),
                                 dict(op='remove_flow', flow='process90')])
        state = self.root.parent / 'studio.state.json'
        state.write_bytes(dump(dict(activeFlow='main', openedFlows=['main','验证子流程'])))
        with self.assertRaisesRegex(ValueError, '设计器标签'):
            self.apply(deletion)
        self.assertEqual(read_source(self.root).files, original.files)

    def test_write_requires_opt_in(self):
        self.assertNotIn('flow_apply',[t['name'] for t in tools(True)])
        self.assertTrue(tools(True,True)[-1]['annotations']['destructiveHint'])
        with self.assertRaises(ValueError):
            call(self.root,None,'flow_apply',self.args)
        with self.assertRaises(ValueError):
            call(self.root,None,'flow_apply',self.args,(self.bak,'other'))
        self.assertEqual(read_source(self.root).files,self.original.files)
        self.assertFalse(self.bak.exists())

    def test_apply_remove_restore(self):
        first = self.apply()
        self.assertTrue(first['verified'])
        self.assertEqual(read_source(self.root).revision, self.args['draft_revision'])
        p = read_source(self.root)
        ids = p.blocks('main')['blocks']
        remove = [dict(op='remove', flow='main', id=ids[1]['id']), dict(op='remove_flow', flow='process90')]
        second = self.apply(self.preview(remove))
        for rel in paths('process90'):
            self.assertFalse((self.root/rel).exists())
        restore(self.root, *self.conf, Path(second['backup']).name)
        self.assertEqual(read_source(self.root).files, p.files)
        restored = restore(self.root, *self.conf, Path(first['backup']).name)
        self.assertEqual(restored['written_revision'], self.original.revision)
        self.assertEqual(read_source(self.root).files, self.original.files)
        self.assertFalse((self.root/'.dev/main.pdb').exists())

    def test_stale_or_duplicate(self):
        res = self.apply()
        with self.assertRaises(ValueError):
            self.apply()
        p = self.root / 'main.py'
        p.write_bytes(p.read_bytes()+b'\n')
        with self.assertRaises(ValueError):
            restore(self.root, *self.conf, Path(res['backup']).name)
        self.assertEqual(len(list(self.bak.iterdir())), 1)

    def test_preexisting_orphan(self):
        stray = self.root / 'process90.py'
        stray.write_bytes(b'# existing file')
        with self.assertRaises(ValueError):
            self.apply()
        self.assertEqual(stray.read_bytes(),b'# existing file')

    def test_rollback_on_failure(self):
        real = storage.replace
        count = [0]
        def fail_at_five(*args):
            count[0] += 1
            if count[0] == 5:
                raise OSError('deliberate temporary failure')
            return real(*args)
        with patch.object(storage, 'replace', fail_at_five):
            with self.assertRaisesRegex(ValueError, '已还原'):
                self.apply()
        self.assertEqual(read_source(self.root).files, self.original.files)
        self.assertTrue(all(not (self.root/rel).exists() for rel in paths('process90')))
        self.assertFalse((self.root/'.dev/main.pdb').exists())

    def test_cannot_write_backups_inside_project(self):
        with self.assertRaises(ValueError):
            call(self.root,None,'flow_apply',self.args,(self.root/'unsafe',APP))
        self.assertFalse((self.root/'unsafe').exists())


if __name__ == '__main__':
    unittest.main()
