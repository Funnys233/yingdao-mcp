"""Read a project, test reversible edits in memory, verify that its files stayed intact."""
import argparse
import json
import sys
from pathlib import Path

from flow_local import error_message
from model import read_source, require
from sample import sample


def verify(root):
    def load():
        return read_source(root) if root else sample()

    initial = project = load()
    report = dict(sample=not bool(root), visual_flows=0, blocks=0, anchors=0, control_skipped=0,
                  blank_templates=0, reversible_edits=0, subflow_roundtrip=False, source_unchanged=False)
    for flow in project.index()['flows']:
        if flow['kind'] != 'Visual':
            continue
        key = flow['flow']
        items = project.blocks(key)['blocks']
        report['visual_flows'] += 1
        report['blocks'] += len(items)
        if not items:
            # The editor protects the last instruction. Seed a disposable in-memory copy.
            project, _ = project.plan([dict(op='log', flow=key, text='空流程自检')])
            items = project.blocks(key)['blocks']
            report['blank_templates'] += 1
        for entry in items + [None]:
            if entry and entry['type'].startswith('workflow.'):
                report['control_skipped'] += 1
                continue
            report['anchors'] += 1
            for action in ('log', 'comment'):
                op = dict(op=action, flow=key, text='离线验证 "引号" 🌱')
                if entry:
                    op['before'] = entry['id']
                edited, preview = project.plan([op])
                uid = preview['changes'][0]['id']
                blocks = edited.blocks(key)['blocks']
                pos = entry['position'] - 1 if entry else len(items)
                require(blocks.pop(pos)['id'] == uid, '插入位置校验失败')
                require([b['id'] for b in blocks] == [b['id'] for b in items], '原有指令顺序发生变化')
                reverted, _ = edited.plan([dict(op='remove', flow=key, id=uid)])
                require(reverted.files == project.files, f'{key} 的 {action} 增删后未逐字节还原')
                report['reversible_edits'] += 1
    target = next('process' + str(i) for i in range(9900, 10000)
                  if 'process' + str(i) not in project.occupied and 'process' + str(i) not in project.entries)
    main = project.package['startup']
    added, preview = project.plan([dict(op='add_flow', flow=target, name='本地自检临时子流程', text='离线验证'),
                                   dict(op='call', flow=main, target=target)])
    call_id = preview['changes'][1]['id']
    restored, _ = added.plan([dict(op='remove', flow=main, id=call_id), dict(op='remove_flow', flow=target)])
    require(restored.files == project.files, '移除子流程后文件未逐字节还原')
    report['subflow_roundtrip'] = True
    require(load().files == initial.files, '测试期间源文件有变化，请稍后再试')
    report['source_unchanged'] = True
    return report


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--project', type=Path, help='不指定时检查内置样例')
    try:
        print(json.dumps(verify(parser.parse_args().project), indent=2))
    except Exception as exc:
        sys.exit(error_message(exc))
