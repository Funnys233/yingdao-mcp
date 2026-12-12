"""No ShadowBot installation, accounts, credentials or real project required."""
import ast
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from flow_local import call, tools
from model import Project, PACKAGE, STATE, dump, parse, read_source
from sample import BEFORE, OPS, sample

LOG = dict(op='log', flow='main', before=BEFORE, text='示例 "a" \\ 🌱')


class ModelTests(unittest.TestCase):
    def setUp(self):
        self.s = sample()

    def test_roundtrip(self):
        edited, report = self.s.plan(OPS)
        self.assertEqual(len(report['write']), 8)
        self.assertEqual(edited.files['.dev/main.pdb'], b'6,8,9,11,12,12')
        self.assertEqual(edited.index()['flows'][0]['calls'], ['process90'])
        self.assertEqual(edited.blocks('main')['blocks'][2]['id'], BEFORE)
        ops = [dict(op='remove', flow='main', id=x['id']) for x in reversed(report['changes'][1:])]
        reverted, diff = edited.plan(ops + [dict(op='remove_flow', flow='process90')])
        self.assertEqual(len(diff['remove']), 3)
        self.assertEqual(reverted.files, self.s.files)

    def test_only_synthetic_code_with_stub(self):
        # Exercise the generated example in a controlled stub, never any project files.
        edited, _ = self.s.plan(OPS)
        events = []
        def log(**kwargs):
            events.append((kwargs['text'], kwargs['_block'][1]))
        def run(**kwargs):
            self.assertEqual(kwargs['process'], 'process90')
            self.assertEqual(kwargs['_block'][1], 2)
            sub['main']({})
        mods = {'xbot_visual': SimpleNamespace(programing=SimpleNamespace(log=log), process=SimpleNamespace(run=run)),
                'xbot': SimpleNamespace(print=print), 'fake': SimpleNamespace(),
                'fake.package': SimpleNamespace(variables={})}
        mods['fake'].package = mods['fake.package']
        sub = {'__name__': 'fake.process90', '__package__': 'fake'}
        main = {'__name__': 'fake.main', '__package__': 'fake'}
        with patch.dict(sys.modules, mods):
            exec(edited.files['process90.py'], sub)
            exec(edited.files['main.py'], main)
            main['main']({})
        self.assertEqual(events, [('已进入测试子流程', 1), ('主流程结束', 3)])

    def test_deterministic_preview(self):
        self.assertEqual(self.s.plan(OPS)[1], self.s.plan(OPS)[1])

    def test_escaping_and_position(self):
        updated, report = self.s.plan([LOG])
        self.assertIn(LOG['text'], [x.value for x in ast.walk(ast.parse(updated.files['main.py']))
                                   if isinstance(x, ast.Constant)])
        reverted, _ = updated.plan([dict(op='remove', flow='main', id=report['changes'][0]['id'])])
        self.assertEqual(reverted.files, self.s.files)

    def test_refuse_inconsistent_line_map(self):
        for wrong in (b'1,1', b'2,50', b'6,6,7,7'):
            with self.assertRaises(ValueError):
                Project({**self.s.files, '.dev/main.pdb': wrong})

    def test_preserve_user_string(self):
        changed, _ = self.s.plan([dict(op='comment', flow='main', text='_block=("main", 87, "示例")')])
        moved, _ = changed.plan([LOG])
        self.assertIn(b'_block=("main", 87,', moved.files['main.py'])
        self.assertIn(b'"block_id":3', moved.files['main.py'])

    def test_reject_unsupported_format(self):
        pkg = parse(self.s.files[PACKAGE])
        with self.assertRaises(ValueError):
            Project({**self.s.files, PACKAGE:dump(dict(pkg, package_version=5))})
        with self.assertRaises(ValueError):
            Project({**self.s.files, '.dev/main.flow.json':b'non-json'})

    def test_reject_unsafe_changes(self):
        for op in (dict(op='remove_flow', flow='main'), dict(op='call', flow='main', target='main'),
                   dict(LOG, flow='../main'), dict(LOG, before='bad'), dict(LOG, text='bad\npass'),
                   dict(op='remove', flow='main', id=BEFORE), dict(LOG, extra=True),
                   dict(OPS[0], name='main'), dict(OPS[0], flow='../process90')):
            with self.subTest(action=op['op']), self.assertRaises(ValueError):
                self.s.plan([op])

    def test_reject_referenced_subflow(self):
        with self.assertRaises(ValueError):
            self.s.plan(OPS+[dict(op='remove_flow', flow='process90')])
        self.assertEqual(self.s.files, sample().files)

    def test_reject_recursion(self):
        with self.assertRaises(ValueError):
            self.s.plan(OPS+[dict(op='call', flow='process90', target='main')])

    def test_preserve_breakpoints(self):
        p, _ = self.s.plan([LOG])
        st = parse(p.files[STATE])
        st['breakPoints'][0]['BlockIds'] = [BEFORE]
        with self.assertRaises(ValueError):
            Project({**p.files, STATE:dump(st)}).plan([dict(op='remove', flow='main', id=BEFORE)])

    def test_bad_batch_is_atomic(self):
        with self.assertRaises(ValueError):
            self.s.plan([LOG, dict(LOG, before='missing')])
        self.assertEqual(self.s.files, sample().files)


class InterfaceTests(unittest.TestCase):
    def test_stdio(self):
        requests = [{'id': 1, 'method':'initialize', 'params':{'protocolVersion':'2025-03-26'}},
                    {'method':'notifications/initialized'}, {'id':2, 'method':'tools/list'},
                    {'id':3, 'method':'tools/call', 'params':{'name':'flow_index'}},
                    {'id':4, 'method':'tools/call', 'params':{'name':'flow_preview', 'arguments':{'ops':OPS}}},
                    {'id':5, 'method':'ping'}]
        raw = ''.join(json.dumps(dict(r,jsonrpc='2.0'))+'\n' for r in requests).encode()
        ret = subprocess.run([sys.executable,'-B',str(Path(__file__).with_name('flow_local.py')),'serve'],
                             input=raw,capture_output=True,check=True,timeout=10)
        init, listing, index, preview, ping = [json.loads(s)['result'] for s in ret.stdout.splitlines()]
        self.assertEqual(init['protocolVersion'],'2025-03-26')
        self.assertEqual(listing['tools'],tools(False))
        self.assertTrue(json.loads(index['content'][0]['text'])['sample'])
        self.assertFalse(preview['isError'])
        self.assertEqual(ping,{})

    def test_no_export_without_output(self):
        with self.assertRaises(ValueError):
            call(None,None,'flow_export',{})

    def test_export_and_stale_guard(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp)/'source'
            out = Path(tmp)/'draft'
            for rel, data in sample().files.items():
                path = project / rel
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(data)
            result = call(project, out, 'flow_preview', {'ops': OPS})
            args = dict(ops=OPS, revision=result['revision'], draft_revision=result['draft_revision'])
            with self.assertRaises(ValueError):
                call(project, project/'inside', 'flow_export', args)
            with self.assertRaises(ValueError):
                call(project, out, 'flow_export', dict(args, ops=[LOG]))
            self.assertFalse(out.exists())
            export = call(project, out, 'flow_export', args)
            final = Path(export['directory'])
            self.assertTrue((final/'manifest.json').is_file())
            self.assertEqual(read_source(project).files, sample().files)
            self.assertEqual(read_source(final/'changes').revision, result['draft_revision'])
            (project/'main.py').write_bytes(sample().files['main.py']+b'\n')
            with self.assertRaises(ValueError):
                call(project, out, 'flow_export', args)
            self.assertEqual(len(list(out.iterdir())), 1)


if __name__ == '__main__':
    unittest.main()
