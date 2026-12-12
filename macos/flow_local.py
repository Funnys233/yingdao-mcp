#!/usr/bin/env python3
"""CLI and stdio MCP adapter for a fixed ShadowBot project. Read-only by default."""
import argparse
import json
import os
from pathlib import Path
import sys
import tempfile
import uuid

from model import FIELDS, read_source, require, quote, digest
from sample import sample
from storage import commit, restore

PROTOCOLS = ('2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05')
STRING = {'type': 'string'}
OP = {'type': 'object', 'required': ['op', 'flow'], 'additionalProperties': False,
      'properties': {'op': {'type': 'string', 'enum': list(FIELDS)},
                     'flow': dict(STRING, description='文件标识，例如 main 或 process90'),
                     'before': dict(STRING, description='插在此指令 ID 前，不填表示追加'),
                     'text': dict(STRING, description='日志或注释的单行纯文本。新增子流程时为第一条日志'),
                     'target': dict(STRING, description='call 的目标流程文件标识'),
                     'name': dict(STRING, description='add_flow 的新子流程显示名称'),
                     'id': dict(STRING, description='remove 的指令 ID')}}
PLAN = {'ops': {'type': 'array', 'items': OP, 'minItems': 1, 'maxItems': 50}}
CONFIRM = dict(PLAN, revision=STRING, draft_revision=STRING)
SPECS = {
    'flow_index': ('列出当前工程的流程、静态调用关系和版本摘要。不会返回变量或参数值。', {}),
    'flow_blocks': ('按顺序列出某个可视化流程的指令 ID、类型、启用状态与 Python 行号。', {'flow': STRING}),
    'flow_preview': ('预览完整修改计划，不写文件。log、comment 用 text，call 指向无参数的 target。'
                     '以上操作可指定 before。remove 按 id 移除日志、注释或无参无返回值调用。'
                     'add_flow 需 flow、name、text。remove_flow 按 flow 移除未引用的可视化子流程。', PLAN),
    'flow_export': ('按预览时的 ops 和两个版本摘要导出含源码的本地差异草稿，原始工程不变。'
                    '需用户明确要求导出。草稿不含完整依赖，不可直接发布。', CONFIRM),
    'flow_apply': ('将用户指定的计划写入已关闭的目标测试工程。先预览，传入完全相同的 ops 及两个摘要。'
                   '自动备份并回读验证。请勿在设计器编辑或流程运行时调用。', CONFIRM),
}


def schema(fields):
    return dict(type='object', properties=fields, required=list(fields), additionalProperties=False)


def tools(writable, apply=False):
    return [dict(name=name, description=description, inputSchema=schema(fields),
                 annotations=dict(readOnlyHint=name not in ('flow_export', 'flow_apply'),
                                  destructiveHint=name == 'flow_apply', openWorldHint=False,
                                  idempotentHint=name not in ('flow_export', 'flow_apply')))
            for name, (description, fields) in SPECS.items()
            if (writable or name != 'flow_export') and (apply or name != 'flow_apply')]


def write_draft(folder, project, candidate, report):
    """Publish a new private directory after the entire draft has been verified."""
    out = Path(folder).expanduser().resolve()
    if project:
        root = Path(project).expanduser().resolve()
        if root.name == 'xbot_robot':
            root = root.parent
        require(root != out and root not in out.parents, '请将草稿目录设置在工程之外')
    live = Path.home() / 'Library/Application Support/Shadowbot'
    require(live != out and live not in out.parents, '请将草稿目录设置在影刀数据目录之外')
    require(report['write'] or report['remove'], '无实际变动，无需导出')
    out.mkdir(parents=True, exist_ok=True, mode=0o700)
    dest = out / ('draft-' + uuid.uuid4().hex)
    with tempfile.TemporaryDirectory(dir=out, prefix='.working-') as tmp:
        stage = Path(tmp) / 'draft'
        stage.mkdir(mode=0o700)
        for rel in report['write']:
            target = stage / 'changes' / 'xbot_robot' / rel
            target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            with target.open('xb') as file:
                file.write(candidate.files[rel])
            require(target.read_bytes() == candidate.files[rel], '写入校验失败')
        manifest = dict(report, mode='review-only', sample=not bool(project),
                        warning='仅供本地审阅。remove 为计划，不会删除源文件。草稿可能包含业务源码，请勿公开。')
        (stage / 'manifest.json').write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding='utf-8')
        current = read_source(project) if project else sample()
        require(current.revision == report['revision'], '写入期间源工程发生变化，请重新预览')
        patched = current.files.copy()
        for rel in report['remove']:
            patched.pop(rel)
        for rel in report['write']:
            patched[rel] = (stage / 'changes' / 'xbot_robot' / rel).read_bytes()
        require(digest(patched) == report['draft_revision'], '草稿回读校验失败')
        os.rename(stage, dest)
    return str(dest)


def call(project, out, name, args, write_config=None):
    require(name in SPECS and (name != 'flow_export' or out), '该工具未启用')
    require(name != 'flow_apply' or (project and write_config), '未启用工程写入')
    fields = SPECS[name][1]
    require(isinstance(args, dict) and set(args) == set(fields), '工具参数与声明不符')
    source = read_source(project) if project else sample()
    if name == 'flow_index':
        return dict(source.index(), sample=not bool(project))
    if name == 'flow_blocks':
        return source.blocks(args['flow'])
    candidate, report = source.plan(args['ops'])
    if name in ('flow_export', 'flow_apply'):
        require(args['revision'] == report['revision'] and args['draft_revision'] == report['draft_revision'],
                '工程或操作计划已变更，请重新预览')
    if name == 'flow_export':
        report['directory'] = write_draft(out, project, candidate, report)
    if name == 'flow_apply':
        report.update(commit(project, *write_config, source, candidate))
    return dict(report, sample=not bool(project))


def error_message(exc):
    if type(exc) is ValueError:
        return str(exc)[:200]
    if isinstance(exc, OSError):
        return '无法读写指定的本地文件，请核对工程路径、文件完整性和权限'
    return '不支持的输入或工程结构（%s）' % type(exc).__name__


def rpc(project, out, msg, write_config=None):
    if not isinstance(msg, dict) or msg.get('jsonrpc') != '2.0' or not isinstance(msg.get('method'), str):
        return dict(jsonrpc='2.0', id=None, error=dict(code=-32600, message='Invalid request'))
    if 'id' not in msg:
        return None
    reply = {'jsonrpc': '2.0', 'id': msg['id']}
    params = msg.get('params', {})
    method = msg['method']
    if not isinstance(params, dict):
        reply['error'] = dict(code=-32602, message='Invalid params')
    elif method == 'initialize':
        version = params.get('protocolVersion')
        reply['result'] = dict(protocolVersion=version if version in PROTOCOLS else PROTOCOLS[0],
                               capabilities={'tools': {}},
                               serverInfo=dict(name='yingdao-flow-local', version='0.2.0'))
    elif method == 'ping':
        reply['result'] = {}
    elif method == 'tools/list':
        reply['result'] = {'tools': tools(bool(out), bool(write_config and project))}
    elif method == 'tools/call':
        try:
            payload = call(project, out, params['name'], params.get('arguments', {}), write_config)
            result = dict(isError=False, content=[dict(type='text', text=quote(payload))])
        except Exception as exc:
            result = dict(isError=True, content=[dict(type='text', text=error_message(exc))])
        reply['result'] = result
    else:
        reply['error'] = dict(code=-32601, message='Method not found')
    return reply


def serve(project, out, write_config=None):
    for raw in sys.stdin.buffer:
        try:
            msg = json.loads(raw)
            reply = rpc(project, out, msg, write_config)
        except (ValueError, RecursionError):
            reply = dict(jsonrpc='2.0', id=None, error=dict(code=-32700, message='Parse error'))
        if reply is not None:
            sys.stdout.buffer.write((json.dumps(reply, ensure_ascii=True) + '\n').encode('ascii'))
            sys.stdout.buffer.flush()


def main():
    parser = argparse.ArgumentParser(description='离线影刀流程编辑。未传 --project 时使用合成样例。')
    parser.add_argument('--project', help='工程目录或 xbot_robot 目录，默认只读')
    parser.add_argument('--out', help='工程外的草稿目录。留空时不提供草稿导出')
    parser.add_argument('--write-app', help='精确的目标应用名称。与 --backups 一起显式开启写入')
    parser.add_argument('--backups', help='仅用于此应用的备份目录，必须在影刀目录之外')
    commands = parser.add_subparsers(dest='cmd', required=True)
    for name in ('index', 'serve'):
        commands.add_parser(name)
    commands.add_parser('blocks').add_argument('flow')
    commands.add_parser('preview').add_argument('plan')
    for name in ('export', 'apply'):
        action = commands.add_parser(name)
        action.add_argument('plan')
        action.add_argument('preview', help='刚才 preview 输出的 JSON 路径')
    commands.add_parser('restore').add_argument('backup', help='备份目录短名称 before-...')
    args = parser.parse_args()
    write_config = None
    if args.write_app or args.backups or args.cmd in ('apply', 'restore'):
        require(args.project and args.write_app and args.backups, '写入需要 --project、--write-app 和 --backups')
        write_config = (args.backups, args.write_app)
        check = read_source(args.project)
        require(check.package.get('name') == args.write_app, '写入目标与工程名称不符')
    if args.cmd == 'serve':
        serve(args.project, args.out, write_config)
        return
    if args.cmd == 'restore':
        print(json.dumps(restore(args.project, *write_config, args.backup), ensure_ascii=False, indent=2))
        return
    fields = {}
    if args.cmd == 'blocks':
        fields['flow'] = args.flow
    if args.cmd in ('preview', 'export', 'apply'):
        fields['ops'] = json.loads(Path(args.plan).read_bytes())
    if args.cmd == 'export':
        require(args.out, '导出前请提供 --out')
    if args.cmd in ('export', 'apply'):
        approval = json.loads(Path(args.preview).read_bytes())
        for field in ('revision', 'draft_revision'):
            fields[field] = approval[field]
    result = call(args.project, args.out, 'flow_' + args.cmd, fields, write_config)
    print(json.dumps(result, indent=2, ensure_ascii=False))


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        sys.exit(error_message(error))
