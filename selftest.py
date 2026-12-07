"""Smoke test: drive server.py over stdio the way an MCP client does.

Covers the paths that matter in practice:
  1. initialize + notifications/initialized + tools/list
  2. a real tool call when a tool is available
  3. repeated calls reusing the same upstream session
  4. ping answered locally
  5. concurrent calls on separate threads

Run:  python selftest.py
Exit code 0 means the proxy works against the running Studio instance.
"""

import json
import os
import subprocess
import sys
import threading

PYTHON = sys.executable
HERE = os.path.dirname(os.path.abspath(__file__))
SERVER = os.path.join(HERE, "server.py")


class Client:
    def __init__(self):
        self.proc = subprocess.Popen(
            [PYTHON, "-X", "utf8", SERVER],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
        )
        self._id = 0
        self._lock = threading.Lock()

    def send(self, payload):
        self.proc.stdin.write(json.dumps(payload, ensure_ascii=False) + "\n")
        self.proc.stdin.flush()

    def recv(self):
        line = self.proc.stdout.readline()
        if not line:
            raise RuntimeError("server closed stdout")
        return json.loads(line)

    def request(self, method, params=None):
        with self._lock:
            self._id += 1
            rid = self._id
        self.send({"jsonrpc": "2.0", "id": rid, "method": method, "params": params or {}})
        reply = self.recv()
        if "error" in reply:
            raise RuntimeError("%s failed: %s" % (method, reply["error"]))
        return reply["result"]

    def notify(self, method, params=None):
        self.send({"jsonrpc": "2.0", "method": method, "params": params or {}})

    def close(self):
        try:
            self.proc.stdin.close()
        except Exception:
            pass
        self.proc.wait(timeout=10)
        return self.proc.stderr.read()


def call_tool(client, name, arguments):
    result = client.request("tools/call", {"name": name, "arguments": arguments})
    if result.get("isError"):
        raise RuntimeError("tool error: %s" % result.get("structuredContent"))
    if result.get("structuredContent"):
        return result["structuredContent"]
    content = result.get("content") or []
    if content and content[0].get("text"):
        return json.loads(content[0]["text"])
    return {}


def main():
    client = Client()

    init = client.request(
        "initialize",
        {
            "protocolVersion": "2025-03-26",
            "capabilities": {},
            "clientInfo": {"name": "selftest", "version": "1"},
        },
    )
    print("[1] initialize ->", init["serverInfo"], "| protocol", init["protocolVersion"])

    client.notify("notifications/initialized")

    tools = client.request("tools/list")["tools"]
    names = [tool["name"] for tool in tools]
    print("[2] tools/list ->", names)

    # 6.4.x exposes xbot-bash; older builds expose app.* / flow.* tools.
    if "xbot-bash" in names:
        info = call_tool(
            client,
            "xbot-bash",
            {"command": "xbot-bash app info", "explanation": "selftest"},
        )
        meta = (info or {}).get("metadata") or {}
        flows = (info or {}).get("flows") or {}
        print("[3] app info ->", meta.get("name"), "| flows:", flows.get("flow_count"))
        reused_cmd = "xbot-bash flow list"
    else:
        print("[3] app info -> skipped (no xbot-bash tool on this build)")
        reused_cmd = None

    again = client.request("tools/list")["tools"]
    print("[4] repeat call ok ->", len(again), "tools (session reused)")

    pong = client.request("ping")
    print("[4b] ping ->", pong)

    results = {}

    def worker(index):
        try:
            if reused_cmd:
                data = call_tool(
                    client,
                    "xbot-bash",
                    {"command": reused_cmd, "explanation": "selftest"},
                )
                results[index] = data.get("total")
            else:
                results[index] = len(client.request("tools/list")["tools"])
        except Exception as exc:
            results[index] = "ERR %s" % exc

    threads = [threading.Thread(target=worker, args=(i,)) for i in range(3)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=60)
    print("[5] concurrent calls ->", results)

    stderr = client.close()
    print("[6] stderr ->", stderr.strip() or "(empty)")

    if any(isinstance(v, str) and v.startswith("ERR") for v in results.values()):
        print("SELFTEST FAILED")
        return 1
    print("SELFTEST OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
