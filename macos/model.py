"""Local plaintext ShadowBot v2 model. Never imports an application module."""
import copy
import hashlib
import json
import re
import uuid
from pathlib import Path

PACKAGE = 'package.json'
STATE = '.dev/workspace.state.json'
ID = re.compile(r'[A-Za-z_]\w{0,99}')
CALL = 'process.run'
LOG = 'programing.log'
COMMENT = 'programing.comment'
BLOCK_TAG = re.compile(r'(_block\s*=\s*\(\s*"(?:[^"\\]|\\.)*"\s*,\s*)(\d+)(?=\s*,)')
NOTE_TAG = re.compile(r'(^[ \t]*#NOTE\(programing\.(?:snippet|comment)\.begin\):\s*\{"block_id":\s*)(\d+)(?=\})', re.M)


def require(ok, message):
    if not ok:
        raise ValueError(message)


def quote(value):
    return json.dumps(value, ensure_ascii=False)


def newline(raw):
    return '\r\n' if b'\r\n' in raw else '\n'


def dump(obj, like=b'\r\n'):
    body = json.dumps(obj, indent=2, ensure_ascii=False, allow_nan=False)
    return body.replace('\n', newline(like)).encode()


def paths(key):
    require(isinstance(key, str) and ID.fullmatch(key), '流程文件标识无效')
    return ('.dev/' + key + '.flow.json', key + '.py', '.dev/' + key + '.pdb')


def parse(raw):
    try:
        value = json.loads(raw.decode('utf-8-sig'))
    except (ValueError, UnicodeError):
        raise ValueError('需要明文 JSON，未尝试解码受保护的流程') from None
    require(isinstance(value, dict), '元数据应为 JSON 对象')
    return value


def read_source(root):
    root = Path(root).resolve(strict=True)
    if not (root / PACKAGE).is_file():
        require(not (root / 'xbot_robot').is_symlink(), '不能通过符号链接读取 xbot_robot')
        root = (root / 'xbot_robot').resolve(strict=True)
    require(root.is_dir() and not (root / '.dev').is_symlink(), '工程目录无效')
    contents = {}

    def read(rel):
        path = root / rel
        require(not path.is_symlink() and path.is_file(), '文件缺少或为链接：' + rel)
        require(path.stat().st_size <= 16_000_000, '单个工程文件过大')
        contents[rel] = path.read_bytes()
        return contents[rel]

    data = parse(read(PACKAGE))
    require(data.get('package_version') == 2, '仅支持实测的 package_version 2 明文工程')
    if (root / STATE).exists():
        read(STATE)
    for entry in data['flows']:
        meta, py, pdb = paths(entry['filename'])
        read(meta)
        read(py)
        if entry['kind'] == 'Visual' and (root / pdb).exists():
            read(pdb)
    # Track occupied filenames, including orphaned outputs, without reading their content.
    occupied = {p.name.split('.')[0].casefold() for d in (root, root / '.dev') for p in d.iterdir()}
    return Project(contents, occupied)


def digest(files):
    h = hashlib.sha256()
    for name, raw in sorted(files.items()):
        h.update(name.encode('utf-8') + b'\0' + hashlib.sha256(raw).digest())
    return h.hexdigest()


def renumber(segment, old, new):
    def replace(match):
        require(int(match[2]) == old, 'Python 指令编号与 .pdb 不符，已停止')
        return match[1] + str(new)
    return BLOCK_TAG.sub(replace, segment)


def validate_text(text):
    require(isinstance(text, str) and 0 < len(text) <= 500 and text.isprintable() and text.strip(),
            '文本需为 1 至 500 个可打印字符，限单行')
    return text


def build_block(op, name, number, modern, indent, target_name=None):
    # Derive a stable ID from the exact base, action and insertion point for preview/export.
    seed = json.dumps([op, name, number], ensure_ascii=False, sort_keys=True)
    block = dict(id=str(uuid.uuid5(uuid.NAMESPACE_OID, seed)), name=None, isEnabled=True, inputs={}, outputs={})
    tags = f'{quote(name)}, {number}'
    action = op['op']
    if action == 'log':
        text = validate_text(op.get('text'))
        block.update(name=LOG, inputs={'type': {'value': '10:info', 'display': '信息'},
                                      'text': {'value': '10:' + text, 'display': None}})
        rows = [f'xbot_visual.programing.log(type="info", text={quote(text)}, _block=({tags}, "打印日志"))']
    elif action == 'comment':
        text = validate_text(op.get('text'))
        block.update(name=COMMENT, inputs={'content': {'value': '10:' + text}}, isCommentBlockExpanded=True)
        rows = ['# ' + text]
        if modern:
            rows = ['#NOTE(programing.comment.begin): {"block_id":%d}' % number,
                    *rows, '#NOTE(programing.comment.end)']
    elif action == 'call':
        key = op['target']
        block.update(name=CALL, comment='执行流程%process%，无返回结果',
                     inputs={'process': {'value': '10:' + key, 'display': target_name},
                             'package': {'value': '11:__name__'}, 'inputs': {'value': '16:[]'},
                             'outputs': {'value': '10:[]'}},
                     outputs={'process_result': {'name': 'process_result', 'isEnable': False}})
        rows = ['_ = xbot_visual.process.run(process=' + quote(key) + ', package=__name__, inputs={',
                '    }, outputs=[', '], _block=(' + tags + ', "调用流程"))']
    else:
        raise ValueError('不支持的新增指令')
    return block, [indent + row for row in rows]


def initial_code(reference, rows):
    """Materialize an initial body following the native Mac no-parameter template."""
    modern = reference.startswith(b'#code_gen: v2')
    header = (['#code_gen: v2'] if modern else []) + [
        'import xbot', 'import xbot_visual', 'from . import package',
        'from .package import variables as glv', 'import time']
    if b'from xbot import print' in reference:
        header.append('from xbot import print')
    header += ['', 'def main(args):', '    try:', '        pass']
    code = newline(reference).join(header + rows + ['    finally:', '        pass']).encode()
    return code, f'{len(header)+1},{len(header)+len(rows)}'.encode()


class Visual:
    """A block is paired with its inclusive 1-based Python line span."""
    def __init__(self, key, files):
        self.key = key
        self.meta, self.py, self.pdb = paths(key)
        self.obj = parse(files[self.meta])
        require(self.obj.get('kind') == 'visual', '仅支持可视化流程')
        self.blocks = self.obj['blocks']
        require(isinstance(self.blocks, list), '指令列表格式异常')
        ids = [b['id'] for b in self.blocks]
        require(all(isinstance(uid, str) and uid for uid in ids) and len(ids) == len(set(ids)), '指令 ID 缺失或重复')
        src = files[self.py].decode('utf-8')
        self.eol = newline(files[self.py])
        self.lines = src.split(self.eol)
        self.modern = src.startswith('#code_gen: v2')
        raw_map = files.get(self.pdb, b'').strip()
        nums = [int(x) for x in raw_map.split(b',')] if raw_map else []
        require(len(nums) == 2 * len(self.blocks), '.pdb 与指令条数不符')
        self.spans = list(zip(nums[::2], nums[1::2]))
        end = 0
        for i, (a, z) in enumerate(self.spans, 1):
            require(end < a <= z <= len(self.lines), '行号映射重叠或越界')
            end = z
            self.segment(i, i)
        try:
            compile(src, self.py, 'exec', dont_inherit=True)
        except SyntaxError as e:
            raise ValueError(f'{self.py} 第 {e.lineno} 行未通过 Python 语法检查') from None

    def segment(self, old, new):
        a, z = self.spans[old - 1]
        lines = self.lines[a-1:z]
        kind = self.blocks[old-1]['name']
        text = '\n'.join(lines)
        if kind == COMMENT or kind == 'programing.snippet':
            if kind == COMMENT:
                require(all(not s.strip() or s.lstrip().startswith('#') for s in lines),
                        '注释映射包含可执行语句')
            # A disabled block can have a separate wrapper. Leave all user code intact.
            first = int(lines[0].strip() == '#NOTE(disable-begin)')
            if self.modern and first < len(lines) and lines[first].lstrip().startswith('#NOTE(programing.'):
                match = NOTE_TAG.match(lines[first])
                require(match and int(match[2]) == old, '注释或代码段编号不匹配')
                lines[first] = match[1] + str(new) + lines[first][match.end():]
            return lines
        if kind in (LOG, CALL):
            require('xbot_visual.' + kind + '(' in text and
                    (not self.blocks[old-1].get('isEnabled') or BLOCK_TAG.search(text)),
                    '指令类型与 Python 行号映射不符')
        return renumber(text, old, new).split('\n')

    def edit(self, files, op, target_name, breakpoints):
        removing = op['op'] == 'remove'
        target = op.get('id' if removing else 'before')
        ids = [b['id'] for b in self.blocks]
        require((not removing and target is None) or target in ids, '目标 ID 不属于当前流程')
        pos = ids.index(target) if target is not None else len(ids)
        if not self.blocks:
            blank = ('import xbot\nimport xbot_visual\nfrom . import package\nimport time\n\n'
                     'def main(args):\n    pass')
            require(not self.obj.get('parameters') and '\n'.join(self.lines).rstrip() == blank,
                    '空流程不符合已验证的 Mac 空白模板，已停止')
            block, rows = build_block(op, self.obj['name'], 1, False, '        ', target_name)
            self.obj['parameters'] = []
            self.blocks.append(block)
            fields = ('name', 'kind', 'parameters', 'memo', 'blocks')
            ordered = {k: self.obj[k] for k in fields if k in self.obj}
            ordered.update(self.obj)
            files[self.meta] = dump(ordered, b'\n')
            files[self.py], files[self.pdb] = initial_code(files[self.py], rows)
            Visual(self.key, files)
            return {'op': op['op'], 'flow': self.key, 'position': 1, 'id': block['id'], 'count': 1}
        if removing:
            block = self.blocks[pos]
            require(target not in breakpoints, '目标指令有断点，请先在设计器内处理')
            require(block['name'] in (LOG, COMMENT, CALL), '只允许删除注释、日志和无返回值的流程调用')
            require(not block.get('exceptionHandling'), '带异常处理的指令不支持直接删除')
            if block['name'] == CALL:
                require(block['inputs']['outputs']['value'] == '10:[]' and
                        block['inputs']['inputs']['value'] == '16:[]' and
                        block['outputs']['process_result']['isEnable'] is False, '不可删除有参数或带返回值的调用')
            require(len(ids) > 1, '不可删空整个流程')
            a, z = self.spans[pos]
            rows = []
            delta = -1
        else:
            a = self.spans[pos][0] if pos < len(ids) else self.spans[-1][1] + 1
            z = a - 1
            indent = '        '
            if pos < len(ids):
                anchor = self.lines[a-1]
                indent = anchor[:len(anchor)-len(anchor.lstrip())]
                require(len(indent) >= 8 and not indent.strip(' '), '无法确定插入点的缩进')
                require(not self.blocks[pos]['name'].startswith('workflow.'), '请选用普通指令作为锚点')
            else:
                require(a <= len(self.lines) and self.lines[a-1].strip() == 'finally:', '尾部结构未知，请指定 before')
            block, rows = build_block(op, self.obj['name'], pos+1, self.modern, indent, target_name)
            delta = 1
        first = pos + int(removing)
        moved = len(rows) - (z-a+1)
        new_spans = self.spans[:pos] + ([] if removing else [(a, a+len(rows)-1)])
        for j in range(first, len(ids)):
            lo, hi = self.spans[j]
            self.lines[lo-1:hi] = self.segment(j+1, j+1+delta)
            new_spans.append((lo+moved, hi+moved))
        self.lines[a-1:z] = rows
        if removing:
            self.blocks.pop(pos)
        else:
            self.blocks.insert(pos, block)
        files[self.meta] = dump(self.obj, files[self.meta])
        files[self.py] = self.eol.join(self.lines).encode()
        files[self.pdb] = ','.join(str(n) for pair in new_spans for n in pair).encode()
        Visual(self.key, files)
        return {'op': op['op'], 'flow': self.key, 'position': pos+1, 'id': block['id'], 'count': len(self.blocks)}


FIELDS = {'log': ('text', 'before'), 'comment': ('text', 'before'), 'remove': ('id',),
          'call': ('target', 'before'), 'add_flow': ('name', 'text'), 'remove_flow': ()}


class Project:
    def __init__(self, files, occupied=()):
        self.files = dict(files)
        self.occupied = set(occupied)
        self.package = parse(files[PACKAGE])
        require(self.package.get('package_version') == 2, '不是可编辑的明文 v2 工程')
        self.entries = {e['filename']: e for e in self.package['flows']}
        require(len(self.entries) == len(self.package['flows']), '流程文件名重复')
        require(self.package.get('startup') in self.entries, '没有匹配的启动流程')
        require(len({key.casefold() for key in self.entries}) == len(self.entries), '文件名存在大小写冲突')
        self.state = parse(files[STATE]) if STATE in files else None
        for key, entry in self.entries.items():
            meta = parse(files[paths(key)[0]])
            require(meta['name'] == entry['name'] and meta['kind'] == entry['kind'].lower(), '流程清单与定义不一致')
            if entry['kind'] == 'Visual':
                Visual(key, self.files)

    @property
    def revision(self):
        return digest(self.files)

    def index(self):
        result = []
        for key, entry in self.entries.items():
            obj = parse(self.files[paths(key)[0]])
            blocks = obj.get('blocks', [])
            result.append(dict(flow=key, name=entry['name'], kind=entry['kind'], count=len(blocks),
                               active=sum(bool(b.get('isEnabled')) for b in blocks),
                               calls=[self.target(b) for b in blocks if b.get('name') == CALL]))
        return {'revision': self.revision, 'startup': self.package.get('startup'), 'flows': result}

    @staticmethod
    def target(block):
        value = block.get('inputs', {}).get('process', {}).get('value', '')
        return value[3:] if isinstance(value, str) and value.startswith('10:') else '?'

    def blocks(self, key):
        require(key in self.entries and self.entries[key]['kind'] == 'Visual', '请选择可视化流程')
        v = Visual(key, self.files)
        return {'flow': key, 'revision': self.revision, 'blocks': [
            dict(position=i, id=b['id'], type=b['name'], enabled=b.get('isEnabled'), lines=span,
                 **({'target': self.target(b)} if b['name'] == CALL else {}))
            for i, (b, span) in enumerate(zip(v.blocks, v.spans), 1)]}

    def check_call(self, caller, key):
        require(key in self.entries and self.entries[key]['kind'] == 'Visual', '调用目标不存在或不是可视化流程')
        obj = parse(self.files[paths(key)[0]])
        require(not obj.get('parameters'), '只可新增无入参、无返回值的流程调用')
        graph = {f['flow']: f['calls'] for f in self.index()['flows']}
        seen, todo = set(), [key]
        while todo:
            node = todo.pop()
            require(node != caller, '禁止循环调用')
            require(node in graph, '存在无法解析的动态或外部调用')
            if node not in seen:
                seen.add(node)
                todo.extend(graph[node])
        return obj['name']

    def change_flow(self, key, op):
        meta, py, pdb = paths(key)
        if op['op'] == 'add_flow':
            require(re.fullmatch(r'process[1-9]\d{0,7}', key), '新流程文件名请用 process 加正整数')
            require(key not in self.entries and key.casefold() not in self.occupied and
                    not any(p in self.files for p in (meta, py, pdb)), '该文件名已占用')
            name = op.get('name')
            require(isinstance(name, str) and re.fullmatch(r'[\w\u4e00-\u9fff -]{1,48}', name) and
                    name == name.strip() and name.casefold() not in
                    [e['name'].casefold() for e in self.entries.values()], '流程名称无效或重复')
            startup = self.package['startup']
            ref = self.files[paths(startup)[1]]
            modern = ref.startswith(b'#code_gen: v2')
            block, rows = build_block({'op': 'log', 'text': op.get('text'), '_base': op['_base']}, name, 1, modern, '        ')
            obj = dict(name=name, memo=None, kind='visual', blocks=[block], parameters=[])
            self.files[meta] = dump(obj, self.files[paths(startup)[0]])
            self.files[py], self.files[pdb] = initial_code(ref, rows)
            self.entries[key] = dict(name=name, filename=key, kind='Visual', opened=False,
                                     groupName=None, enableCopilot=False)
            if self.state is not None and 'breakPoints' in self.state:
                self.state['breakPoints'].append(dict(FlowName=name, Lines=None, BlockIds=[]))
            Visual(key, self.files)
        else:
            require(key in self.entries and self.entries[key]['kind'] == 'Visual', '只可移除可视化子流程')
            name = self.entries[key]['name']
            require(key not in ('main', self.package.get('startup')) and name != self.package.get('startup'),
                    '不可移除主流程或启动流程')
            require(not self.entries[key].get('opened'), '该流程仍标记为已打开')
            for other in self.entries:
                if other == key:
                    continue
                om, opy, _ = paths(other)
                for rel in (om, opy):
                    text = self.files[rel].decode('utf-8')
                    require(key not in text and name not in text, '其他流程仍可能引用该子流程：' + other)
            if self.state is not None:
                require(name != self.state.get('activeFlow') and name not in self.state.get('openedFlows', []),
                        '请先关闭目标流程标签')
                if 'breakPoints' in self.state:
                    require(not any(b.get('FlowName') == name and (b.get('Lines') or b.get('BlockIds'))
                                    for b in self.state['breakPoints']), '目标流程有断点')
                    self.state['breakPoints'] = [item for item in self.state['breakPoints'] if item.get('FlowName') != name]
            del self.entries[key]
            for rel in (meta, py, pdb):
                del self.files[rel]
        self.package['flows'] = list(self.entries.values())
        self.files[PACKAGE] = dump(self.package, self.files[PACKAGE])
        if self.state is not None:
            self.files[STATE] = dump(self.state, self.files[STATE])
        return {'op': op['op'], 'flow': key, 'flow_count': len(self.entries)}

    def apply(self, op):
        require(isinstance(op, dict), '每步需为 JSON 对象')
        action, key = op.get('op'), op.get('flow')
        require(action in FIELDS and set(op) <= {'op', 'flow', *FIELDS[action]}, '操作不存在或包含多余字段')
        paths(key)
        op = dict(op, _base=self.revision)
        if action in ('add_flow', 'remove_flow'):
            return self.change_flow(key, op)
        require(key in self.entries and self.entries[key]['kind'] == 'Visual', '请选择可视化流程')
        if 'before' in op:
            require(isinstance(op['before'], str), 'before 应为指令 ID')
        target_name = self.check_call(key, op.get('target')) if action == 'call' else None
        bp = {uid for item in (self.state or {}).get('breakPoints', []) for uid in (item.get('BlockIds') or [])}
        return Visual(key, self.files).edit(self.files, op, target_name, bp)

    def plan(self, ops):
        require(isinstance(ops, list) and 1 <= len(ops) <= 50, '每批需 1 至 50 步')
        candidate = copy.deepcopy(self)
        events = [candidate.apply(op) for op in ops]
        Project(candidate.files, candidate.occupied)
        writes = sorted(k for k in candidate.files if self.files.get(k) != candidate.files[k])
        removed = sorted(set(self.files) - set(candidate.files))
        report = dict(revision=self.revision, draft_revision=candidate.revision,
                      changes=events, write=writes, remove=removed)
        return candidate, report
