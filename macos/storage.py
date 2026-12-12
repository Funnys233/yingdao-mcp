"""Opt-in file transactions for a single named, closed, local Studio v2 project."""
import contextlib
import json
import os
from pathlib import Path
import re
import tempfile
import uuid

from model import PACKAGE, STATE, parse, read_source, require


def locate(project):
    p = Path(project).expanduser().resolve(strict=True)
    root = p if (p / PACKAGE).is_file() else p / 'xbot_robot'
    require(root.name == 'xbot_robot' and root.resolve() == root and root.is_dir(), '目标必须为实际 xbot_robot 目录')
    return root


def validate_location(root, folder):
    dest = Path(folder).expanduser().resolve()
    live = (Path.home() / 'Library/Application Support/Shadowbot').resolve()
    require(root.parent != dest and root.parent not in dest.parents and live != dest and live not in dest.parents,
            '请把备份目录放在应用工程及影刀数据目录之外')
    return dest


def matches(path, data):
    if path.is_symlink() or path.parent.is_symlink():
        return False
    if data is None:
        return not path.exists()
    return path.is_file() and path.read_bytes() == data


def replace(path, old, new):
    """Refuse unknown files. Use a same-directory rename for each replaced file."""
    require(matches(path, old), '文件已变更或存在路径冲突：' + path.name)
    if new is None:
        path.unlink()
        return
    fd, temp = tempfile.mkstemp(prefix='.flow-', dir=path.parent)
    try:
        with os.fdopen(fd, 'wb') as f:
            f.write(new)
            f.flush()
            os.fsync(f.fileno())
        require(matches(path, old), '写入前发现并发变更：' + path.name)
        if old is not None:
            os.chmod(temp, path.stat().st_mode & 0o777)
            os.replace(temp, path)
        else:
            os.link(temp, path)
    finally:
        with contextlib.suppress(FileNotFoundError):
            os.unlink(temp)


def validate_delta(source, candidate, app_name):
    require(app_name and source.package.get('name') == app_name == candidate.package.get('name'),
            '应用名与启动时指定的目标不符')
    require(source.package.get('uuid') and source.package['uuid'] == candidate.package.get('uuid'),
            '应用标识缺失或不一致')
    require({k:v for k,v in source.package.items() if k != 'flows'} ==
            {k:v for k,v in candidate.package.items() if k != 'flows'}, '不支持修改流程清单以外的应用属性')
    require(source.revision != candidate.revision, '没有要写入的改动')
    delta = {p for p in source.files.keys() | candidate.files.keys() if source.files.get(p) != candidate.files.get(p)}
    for rel in delta - {PACKAGE, STATE}:
        require(re.fullmatch(r'(?:\.dev/(?:main|process[0-9]+)\.(?:flow\.json|pdb)|(?:main|process[0-9]+)\.py)', rel),
                '仅允许写入主流程和 process 加数字的可视化流程')
        key = Path(rel).name.split('.')[0]
        for app in (source, candidate):
            if key in app.entries:
                require(app.entries[key]['kind'] == 'Visual', '不可写入代码子流程')
    # Add files before registering a new flow. Unregister before retiring any files.
    return sorted(delta, key=lambda p: (p not in candidate.files, p == PACKAGE, p))


def check_studio_tabs(root, source, candidate):
    # Mac v1.22 also keeps UI state one level above xbot_robot. Never write to it.
    state_file = root.parent / 'studio.state.json'
    if not state_file.exists():
        return
    require(not state_file.is_symlink() and state_file.stat().st_size < 2_000_000, '设计器状态文件异常')
    state = parse(state_file.read_bytes())
    tabs = set(state.get('openedFlows') or [])
    tabs.add(state.get('activeFlow'))
    for key in source.entries.keys() - candidate.entries.keys():
        require(key not in tabs and source.entries[key]['name'] not in tabs,
                '待移除的子流程仍在设计器标签中，请关闭该标签并保存后再退出设计器')


def snapshot(destination, source, candidate, delta):
    destination.mkdir(parents=True, exist_ok=True, mode=0o700)
    backup = destination / ('before-' + uuid.uuid4().hex)
    backup.mkdir(mode=0o700)
    root = backup / 'xbot_robot'
    for rel, data in source.files.items():
        path = root / rel
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        path.write_bytes(data)
    receipt = dict(before=source.revision, after=candidate.revision, files=delta)
    (backup / 'receipt.json').write_text(json.dumps(receipt, indent=2), encoding='utf-8')
    require(read_source(root).files == source.files, '备份回读失败，未写入工程')
    return backup


def commit(project, backups, app_name, source, candidate):
    # This lock serializes other copies of this tool. Studio does not honor it.
    import fcntl
    root = locate(project)
    dest = validate_location(root, backups)
    delta = validate_delta(source, candidate, app_name)
    fd = os.open(root, os.O_RDONLY)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        require(read_source(root).revision == source.revision, '工程在预览后发生变化，请重新预览')
        check_studio_tabs(root, source, candidate)
        require(all(matches(root / p, source.files.get(p)) for p in delta), '目标路径冲突或已被改动')
        backup = snapshot(dest, source, candidate, delta)
        changed = []
        try:
            for rel in delta:
                replace(root / rel, source.files.get(rel), candidate.files.get(rel))
                changed.append(rel)
            require(all(matches(root / p, candidate.files.get(p)) for p in delta) and
                    read_source(root).files == candidate.files, '回读校验失败')
        except BaseException as error:
            failures = []
            for rel in reversed(changed):
                try:
                    replace(root / rel, candidate.files.get(rel), source.files.get(rel))
                except Exception:
                    failures.append(rel)
            if failures:
                raise ValueError('部分文件已被其他进程改动，未覆盖这些文件。备份位于 ' + str(backup)) from error
            raise ValueError('写入中断，本次已写入的文件已还原。备份位于 ' + str(backup)) from error
        return {'backup': str(backup), 'written_revision': candidate.revision, 'verified': True}
    finally:
        os.close(fd)


def restore(project, backups, app_name, name):
    require(re.fullmatch(r'before-[a-f0-9]{32}', name), '请提供备份目录的短名称')
    folder = validate_location(locate(project), backups)
    saved = folder / name
    require(saved.resolve() == saved and not (saved / 'xbot_robot').is_symlink(), '备份路径异常')
    info = parse((saved / 'receipt.json').read_bytes())
    current, old = read_source(project), read_source(saved / 'xbot_robot')
    require(current.revision == info['after'] and old.revision == info['before'],
            '工程或备份已变化，不能覆盖新的编辑')
    return commit(project, backups, app_name, current, old)
