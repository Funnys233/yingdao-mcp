"""Synthetic miniature v2 fixture. No user files or executable business workflows."""
from model import Project, PACKAGE, STATE, dump

BEFORE = '832bb71a-aa98-4806-b753-51fe52b51bfe'
OPS = [
    {'op': 'add_flow', 'flow': 'process90', 'name': '离线检查', 'text': '已进入测试子流程'},
    {'op': 'comment', 'flow': 'main', 'text': '准备执行离线检查', 'before': BEFORE},
    {'op': 'call', 'flow': 'main', 'target': 'process90', 'before': BEFORE},
]


def sample():
    entry = dict(filename='main', name='main', kind='Visual', opened=True,
                 groupName=None, enableCopilot=False)
    package = dict(name='离线结构样例', startup='main', package_version=2, flows=[entry])
    block = dict(id=BEFORE, name='programing.log', isEnabled=True, outputs={},
                 inputs={'type': {'value': '10:info', 'display': '信息'}, 'text': {'value': '10:主流程结束'}})
    main = dict(name='main', kind='visual', blocks=[block], parameters=[])
    code = ('#code_gen: v2\nimport xbot_visual\n\ndef main(args):\n    try:\n'
            '        xbot_visual.programing.log(type="info", text="主流程结束", _block=("main", 1, "打印日志"))\n'
            '    finally:\n        pass\n')
    state = dict(openedFlows=['main'], activeFlow='main',
                 breakPoints=[dict(FlowName='main', Lines=None, BlockIds=[])])
    return Project({PACKAGE: dump(package, b'\n'), STATE: dump(state),
                    '.dev/main.flow.json': dump(main), 'main.py': code.encode(),
                    '.dev/main.pdb': b'6,6'})
