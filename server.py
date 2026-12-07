"""stdio MCP proxy for the ShadowBot (影刀) Studio built-in MCP endpoint.

ShadowBot Studio exposes an internal, unauthenticated MCP endpoint on loopback.
The path, the server name and the session semantics differ between versions:

    6.4.x   POST http://127.0.0.1:<port>/api/v1/copilot-mcp/mcp
            serverInfo.name = "xbot-copilot-mcp"
            every request after initialize needs "Mcp-Session-Id"

    6.3.x   POST http://127.0.0.1:<port>/api/v1/mcp
            serverInfo.name = "shadowbot-mcp-http"
            no session header

The port is random and changes on every Studio restart, so this proxy
discovers it at runtime, keeps the upstream session alive, and transparently
re-initializes when Studio restarts, the session expires, or the port moves.

Speaks newline-delimited JSON-RPC on stdio (LSP-style Content-Length framing is
also accepted). Standard library only, Python 3.7+.
"""

import glob
import json
import os
import subprocess
import sys
import threading
import urllib.error
import urllib.request

__version__ = "2.1.0"

PROTOCOL_VERSION = "2025-03-26"

# (path, expected serverInfo.name) — order matters, newest first.
ENDPOINTS = (
    ("/api/v1/copilot-mcp/mcp", "xbot-copilot-mcp"),
    ("/api/v1/mcp", "shadowbot-mcp-http"),
)

# Processes that are known to own the endpoint.
OWNER_PROCESSES = ("ShadowBot.Shell", "ShadowBot.Studio", "ShadowBot")

UPSTREAM_TIMEOUT = float(os.environ.get("STUDIO_MCP_TIMEOUT", "115"))
PROBE_TIMEOUT = float(os.environ.get("STUDIO_MCP_PROBE_TIMEOUT", "2.0"))
DEBUG = os.environ.get("STUDIO_MCP_DEBUG", "") not in ("", "0")
MAX_PROBE_PORTS = int(os.environ.get("STUDIO_MCP_MAX_PORTS", "64"))

TEMP_DIR = os.environ.get("TEMP") or os.environ.get("TMP") or ""


def _cache_path():
    base = os.environ.get("LOCALAPPDATA") or TEMP_DIR or os.path.expanduser("~")
    return os.path.join(base, "yingdao-mcp", "endpoint.cache")


CACHE_FILE = _cache_path()

_lock = threading.RLock()
_endpoint = None  # dict: {"base": str, "path": str, "name": str}
_session_id = None
_protocol = PROTOCOL_VERSION


class TransportError(Exception):
    """Raised when the upstream endpoint cannot be reached at all."""


def log(message):
    sys.stderr.write("[yingdao-mcp] %s\n" % message)
    sys.stderr.flush()


def debug(message):
    if DEBUG:
        log(message)


# ---------------------------------------------------------------- HTTP layer

def _http(ep, payload, session_id=None, protocol=None, timeout=UPSTREAM_TIMEOUT):
    """POST one JSON-RPC message. Returns (status, reply, session_id, raw)."""
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json, text/event-stream",
        "User-Agent": "yingdao-mcp-proxy/%s" % __version__,
    }
    if session_id:
        headers["Mcp-Session-Id"] = session_id
    if protocol:
        headers["MCP-Protocol-Version"] = protocol

    url = ep["base"] + ep["path"]
    request = urllib.request.Request(url, data=body, method="POST", headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            raw = response.read().decode("utf-8", "replace")
            status = response.status
            reply_headers = response.headers
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", "replace")
        status = exc.code
        reply_headers = exc.headers
    except (urllib.error.URLError, OSError) as exc:
        raise TransportError(str(getattr(exc, "reason", exc)))

    content_type = reply_headers.get("Content-Type", "") if reply_headers else ""
    sid = reply_headers.get("Mcp-Session-Id") if reply_headers else None
    return status, _decode(raw, content_type), sid, raw


def _http_delete(ep, session_id, timeout=5.0):
    request = urllib.request.Request(
        ep["base"] + ep["path"],
        method="DELETE",
        headers={
            "Mcp-Session-Id": session_id,
            "User-Agent": "yingdao-mcp-proxy/%s" % __version__,
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            response.read()
    except (urllib.error.URLError, OSError):
        pass


def _decode(raw, content_type):
    if not raw.strip():
        return None
    if "text/event-stream" in (content_type or ""):
        return _parse_sse(raw)
    try:
        return json.loads(raw)
    except ValueError:
        return None


def _parse_sse(raw):
    result = None
    for line in raw.splitlines():
        if line.startswith("data:"):
            chunk = line[5:].strip()
            if chunk:
                try:
                    result = json.loads(chunk)
                except ValueError:
                    continue
    return result


def _is_expired(reply):
    error = (reply or {}).get("error") or {}
    return error.get("code") == -32001


def _client_info():
    return {"name": "yingdao-mcp-proxy", "version": __version__}


def _client_params(protocol=None):
    return {
        "protocolVersion": protocol or _protocol or PROTOCOL_VERSION,
        "capabilities": {},
        "clientInfo": _client_info(),
    }


# ------------------------------------------------------------ port discovery

def _netstat_listening_ports():
    """Return ({pid: [ports]}, [ports]) for loopback listeners."""
    try:
        output = subprocess.run(
            ["netstat", "-ano", "-p", "TCP"],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=30,
        ).stdout.decode("mbcs" if os.name == "nt" else "utf-8", "replace")
    except Exception:
        return {}, []

    by_pid = {}
    ordered = []
    for line in output.splitlines():
        fields = line.split()
        if len(fields) < 5 or fields[0].upper() != "TCP":
            continue
        if fields[3].upper() != "LISTENING":
            continue
        host, _, port = fields[1].rpartition(":")
        if not port.isdigit():
            continue
        if host not in ("127.0.0.1", "0.0.0.0", "[::1]", "[::]", "::1", "::"):
            continue
        port = int(port)
        pid = fields[4]
        by_pid.setdefault(pid, [])
        if port not in by_pid[pid]:
            by_pid[pid].append(port)
        if port not in ordered:
            ordered.append(port)
    return by_pid, ordered


def _owner_pids():
    """PIDs of ShadowBot processes that may own the endpoint."""
    pids = set()
    for name in OWNER_PROCESSES:
        try:
            output = subprocess.run(
                ["tasklist", "/FI", "IMAGENAME eq %s.exe" % name, "/FO", "CSV", "/NH"],
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                timeout=20,
            ).stdout.decode("mbcs" if os.name == "nt" else "utf-8", "replace")
        except Exception:
            continue
        for line in output.splitlines():
            parts = [p.strip('"') for p in line.split('","')]
            if len(parts) >= 2 and parts[1].strip('"').isdigit():
                pids.add(parts[1].strip('"'))
    return pids


def _port_hint_files():
    """Studio writes its CLI port to %TEMP%\\shadowbot*.port."""
    hints = []
    if not TEMP_DIR:
        return hints
    for name in sorted(glob.glob(os.path.join(TEMP_DIR, "shadowbot*.port"))):
        try:
            with open(name, "r", encoding="utf-8", errors="replace") as handle:
                value = handle.read().strip()
        except OSError:
            continue
        if value.isdigit():
            port = int(value)
            if port not in hints:
                hints.append(port)
    return hints


def _read_cache():
    try:
        with open(CACHE_FILE, "r", encoding="utf-8") as handle:
            data = json.load(handle)
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict):
        return None
    base = data.get("base")
    path = data.get("path")
    name = data.get("name")
    if not (isinstance(base, str) and isinstance(path, str) and isinstance(name, str)):
        return None
    return {"base": base, "path": path, "name": name}


def _write_cache(ep):
    try:
        directory = os.path.dirname(CACHE_FILE)
        if directory and not os.path.isdir(directory):
            os.makedirs(directory)
        with open(CACHE_FILE, "w", encoding="utf-8") as handle:
            json.dump(ep, handle)
    except OSError:
        pass


def _probe(ep):
    """Handshake once; True if the endpoint answers with the expected name."""
    try:
        _, reply, sid, _ = _http(
            ep,
            {
                "jsonrpc": "2.0",
                "id": 0,
                "method": "initialize",
                "params": _client_params(),
            },
            timeout=PROBE_TIMEOUT,
        )
    except TransportError:
        return False
    info = ((reply or {}).get("result") or {}).get("serverInfo") or {}
    if not info.get("name"):
        return False
    if ep["name"] is not None and info.get("name") != ep["name"]:
        return False
    if sid:
        _http_delete(ep, sid)
    return True


def _split_override(value):
    """Turn STUDIO_MCP_URL into (base, optional path)."""
    value = value.strip().rstrip("/")
    for path, _ in ENDPOINTS:
        if value.endswith(path):
            return value[: -len(path)], path
    return value, None


def _candidates(force=False):
    """Yield candidate endpoints, cheapest/most likely first."""
    seen = set()

    def emit(ep):
        key = (ep["base"], ep["path"])
        if key in seen:
            return
        seen.add(key)
        return ep

    override = os.environ.get("STUDIO_MCP_URL", "").strip()
    if override:
        base, path = _split_override(override)
        if path:
            # Unknown paths are still accepted; the probe only checks that some
            # ShadowBot server answers there.
            name = dict(ENDPOINTS).get(path)
            ep = emit({"base": base, "path": path, "name": name})
            if ep:
                yield ep
        else:
            for known_path, name in ENDPOINTS:
                ep = emit({"base": base, "path": known_path, "name": name})
                if ep:
                    yield ep

    if not force and _endpoint:
        ep = emit(dict(_endpoint))
        if ep:
            yield ep

    cached = _read_cache()
    if cached:
        ep = emit(cached)
        if ep:
            yield ep

    by_pid, ordered = _netstat_listening_ports()

    ports = []
    for port in _port_hint_files():
        if port not in ports:
            ports.append(port)

    for pid in _owner_pids():
        for port in by_pid.get(pid, []):
            if port not in ports:
                ports.append(port)

    for port in ordered:
        if len(ports) >= MAX_PROBE_PORTS:
            break
        if port not in ports:
            ports.append(port)

    for port in ports:
        base = "http://127.0.0.1:%d" % port
        for path, name in ENDPOINTS:
            ep = emit({"base": base, "path": path, "name": name})
            if ep:
                yield ep


def discover(force=False):
    global _endpoint
    with _lock:
        if _endpoint and not force:
            return _endpoint

        for ep in _candidates(force=force):
            debug("probing %s%s" % (ep["base"], ep["path"]))
            if _probe(ep):
                _endpoint = ep
                _write_cache(ep)
                log("endpoint: %s%s (%s)" % (ep["base"], ep["path"], ep["name"] or "unknown"))
                return ep

        raise RuntimeError(
            "no ShadowBot MCP endpoint found. Start ShadowBot Studio and sign in, "
            "or set STUDIO_MCP_URL to http://127.0.0.1:<port>."
        )


# ------------------------------------------------------------ session layer

def _open_session(ep):
    """Initialize a fresh upstream session (6.4.x returns a session id)."""
    global _session_id
    status, reply, sid, raw = _http(
        ep,
        {"jsonrpc": "2.0", "id": 0, "method": "initialize", "params": _client_params()},
        timeout=30.0,
    )
    if reply is None:
        raise RuntimeError(
            "upstream initialize returned HTTP %d without a JSON-RPC body: %s"
            % (status, raw[:300])
        )
    _session_id = sid
    if sid:
        debug("session opened: %s" % sid)
        try:
            _http(
                ep,
                {"jsonrpc": "2.0", "method": "notifications/initialized"},
                session_id=sid,
                protocol=_protocol,
                timeout=10.0,
            )
        except TransportError:
            pass
    return reply


def forward(payload):
    global _endpoint, _session_id, _protocol

    method = payload.get("method")
    request_id = payload.get("id")
    is_notification = request_id is None and method is not None

    # Keep-alive probes are answered locally; the upstream has no ping.
    if method == "ping":
        return {"jsonrpc": "2.0", "id": request_id, "result": {}}

    if method == "initialize":
        params = payload.get("params") or {}
        _protocol = params.get("protocolVersion") or PROTOCOL_VERSION
        last_error = None
        for attempt in (0, 1):
            try:
                ep = discover(force=(attempt == 1))
            except RuntimeError as exc:
                last_error = exc
                break
            try:
                status, reply, sid, raw = _http(ep, payload, timeout=30.0)
            except TransportError as exc:
                last_error = exc
                _endpoint = None
                continue
            if sid:
                _session_id = sid
                debug("session established by client initialize: %s" % sid)
                return reply
            if reply is not None:
                return reply
            last_error = RuntimeError("initialize HTTP %d: %s" % (status, raw[:300]))
        return {
            "jsonrpc": "2.0",
            "id": request_id,
            "error": {
                "code": -32603,
                "message": str(last_error or RuntimeError("initialize failed")),
            },
        }

    last_error = None
    for attempt in range(3):
        try:
            ep = discover(force=(attempt > 0))
        except RuntimeError as exc:
            last_error = exc
            break

        with _lock:
            sid = _session_id
        if not sid:
            if is_notification:
                debug("dropping %s before session exists" % method)
                return None
            try:
                _open_session(ep)
            except TransportError as exc:
                last_error = exc
                _endpoint = None
                continue
            except RuntimeError as exc:
                last_error = exc
                break
            sid = _session_id

        try:
            status, reply, new_sid, raw = _http(
                ep, payload, session_id=sid, protocol=_protocol
            )
        except TransportError as exc:
            last_error = exc
            log("upstream unreachable (%s); rediscovering" % exc)
            _endpoint = None
            continue

        if new_sid:
            _session_id = new_sid

        if status == 404:
            log("endpoint moved (HTTP 404); rediscovering")
            _endpoint = None
            _session_id = None
            last_error = RuntimeError("upstream 404")
            continue

        if _is_expired(reply):
            log("session expired; re-initializing")
            _session_id = None
            last_error = RuntimeError("session expired")
            continue

        if reply is None:
            if is_notification:
                return None
            return {
                "jsonrpc": "2.0",
                "id": request_id,
                "error": {
                    "code": -32603,
                    "message": "upstream returned HTTP %d without JSON-RPC body: %s"
                    % (status, raw[:300]),
                },
            }
        return reply

    error = last_error or RuntimeError("upstream request failed")
    if is_notification:
        debug("dropping notification %s: %s" % (method, error))
        return None
    return {
        "jsonrpc": "2.0",
        "id": request_id,
        "error": {"code": -32603, "message": str(error)},
    }


# ---------------------------------------------------------------- stdio loop

def _read_message(stream):
    """Read one JSON-RPC message: JSONL, or LSP-style Content-Length framing."""
    while True:
        line = stream.readline()
        if not line:
            return None
        text = line.decode("utf-8", "replace").strip()
        if not text:
            continue
        if text.lower().startswith("content-length:"):
            try:
                length = int(text.split(":", 1)[1].strip())
            except ValueError:
                continue
            while True:
                header = stream.readline()
                if not header or not header.strip():
                    break
            data = stream.read(length)
            try:
                return json.loads(data.decode("utf-8", "replace"))
            except ValueError:
                continue
        try:
            return json.loads(text)
        except ValueError:
            debug("skipping non-JSON input line: %s" % text[:120])
            continue


def serve():
    stdin = sys.stdin.buffer
    stdout = sys.stdout.buffer

    while True:
        try:
            payload = _read_message(stdin)
        except Exception as exc:
            log("stdin read failed: %s" % exc)
            break
        if payload is None:
            break

        is_notification = "id" not in payload
        try:
            reply = forward(payload)
        except Exception as exc:
            if is_notification:
                continue
            reply = {
                "jsonrpc": "2.0",
                "id": payload.get("id"),
                "error": {"code": -32603, "message": str(exc)},
            }

        if is_notification or reply is None:
            continue
        stdout.write((json.dumps(reply, ensure_ascii=False) + "\n").encode("utf-8"))
        stdout.flush()


def check():
    """--check: discover the endpoint and print what it exposes."""
    ep = discover()
    print("endpoint : %s%s" % (ep["base"], ep["path"]))
    print("server   : %s" % ep["name"])
    reply = _open_session(ep)
    print("protocol : %s" % ((reply or {}).get("result") or {}).get("protocolVersion"))
    result = forward({"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
    tools = (result or {}).get("result", {}).get("tools") or []
    print("tools    : %s" % ", ".join(tool.get("name", "?") for tool in tools))
    return 0


def main(argv):
    if "--version" in argv:
        print(__version__)
        return 0
    if "--check" in argv:
        try:
            return check()
        except Exception as exc:
            log("check failed: %s" % exc)
            return 1
    serve()
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
