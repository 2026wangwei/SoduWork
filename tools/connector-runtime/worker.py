"""Private stdio bridge. A transaction owns its worker and never exposes a session ID."""
import json
import os
import sys
from contextlib import suppress
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from soduwork_connector import ConnectorError, connect  # noqa: E402

LIMIT = 1024 * 1024


def _unique(pairs):
    value = dict(pairs)
    if len(value) != len(pairs):
        raise ValueError
    return value


def _exact(value):
    # JSON.parse on a Node caller would silently round big keys.
    if type(value) is int and abs(value) >= 2 ** 53:
        return str(value)
    if type(value) is list:
        return [_exact(item) for item in value]
    if type(value) is dict:
        return {key: _exact(item) for key, item in value.items()}
    return value


def _decode(raw):
    if len(raw) > LIMIT:
        raise ValueError
    body = json.loads(raw.decode(), object_pairs_hook=_unique)
    if type(body) is not dict:
        raise ValueError
    return body


def _connection(body, keys):
    config = body["connection"]
    if set(body) != keys or type(config) is not dict or set(config) != {"provider", "env"}:
        raise ValueError
    return connect(**config)


def _execute(body):
    action = body["action"]
    keys = {"action", "connection"}
    if action == "call":
        keys |= {"tool", "arguments"}
    elif action in ("autocommit", "validate_query"):
        keys.add("arguments")
    connection = _connection(body, keys)
    if action == "list":
        return connection.list_tools()
    if action == "health":
        return connection.health()
    if action == "validate_query":
        return connection.validate_query(body["arguments"])
    if action == "call":
        return connection.call(body["tool"], body["arguments"])
    if action == "autocommit":
        return connection.autocommit(body["arguments"])
    raise ValueError


def _success(value, **meta):
    output = json.dumps({"ok": True, "value": _exact(value), **meta}, ensure_ascii=False, allow_nan=False).encode()
    if len(output) > 4 * LIMIT:
        raise ValueError
    return output


def _reply():
    failure = "INVALID_REQUEST"
    try:
        body = _decode(sys.stdin.buffer.read(LIMIT + 1))
        value = _execute(body)
        writing = body["action"] == "autocommit" or (body["action"] == "call" and body["tool"] == "database_change")
        failure = "OUTCOME_UNKNOWN" if writing else "FAILED"
        return _success(value)
    except ConnectorError as exc:
        code = exc.code
    except (TypeError, ValueError, KeyError, RecursionError):
        code = failure
    except Exception:
        code = "FAILED" if failure == "INVALID_REQUEST" else failure
    return json.dumps({"ok": False, "code": code, "message": str(ConnectorError(code))}).encode()


def _emit(data):
    sys.stdout.buffer.write(data + b"\n")
    sys.stdout.buffer.flush()


def _frames():
    # A stalled parent can keep stdin open without running its Node timeout.
    # Bound the wait for a complete frame independently, including on Windows.
    from queue import Empty, Queue
    from threading import Thread

    inbox = Queue(maxsize=1)

    def receive():
        try:
            # Use a private buffer so a blocked read cannot hold stdin's lock at shutdown.
            with os.fdopen(os.dup(sys.stdin.fileno()), "rb") as source:
                while raw := source.readline(LIMIT + 2):
                    inbox.put(raw)
                    if not raw.endswith(b"\n"):
                        break
        finally:
            inbox.put(None)

    Thread(target=receive, daemon=True).start()
    while True:
        try:
            raw = inbox.get(timeout=60)
        except Empty:
            return
        if raw is None:
            return
        yield raw


def _transaction():
    """A complete, ordered commit frame is the only way to persist staged operations."""
    tx = None
    seq = 0
    failure = "INVALID_REQUEST"
    try:
        for raw in _frames():
            failure = "INVALID_REQUEST"
            if not raw.endswith(b"\n"):
                raise ValueError
            body = _decode(raw[:-1])
            if type(body["seq"]) is not int or body["seq"] != seq:
                raise ValueError
            action = body["action"]
            if tx is None and action == "begin":
                tx = _connection(body, {"action", "connection", "seq"}).begin()
                value = None
            elif tx is not None and action == "call" and set(body) == {"action", "tool", "arguments", "seq"}:
                value = tx.call(body["tool"], body["arguments"])
            elif tx is not None and action in ("commit", "rollback") and set(body) == {"action", "seq"}:
                if action == "commit":
                    failure = "OUTCOME_UNKNOWN"
                    tx.commit()
                else:
                    tx.rollback()
                tx = None
                _emit(_success(None, seq=seq))
                return
            else:
                raise ValueError
            failure = "FAILED"
            _emit(_success(value, seq=seq))
            seq += 1
        return
    except ConnectorError as exc:
        code = exc.code
    except (TypeError, ValueError, KeyError, RecursionError):
        code = failure
    except Exception:
        code = "OUTCOME_UNKNOWN" if failure == "OUTCOME_UNKNOWN" else "FAILED"
    finally:
        if tx is not None:
            with suppress(Exception):
                tx.rollback()
    _emit(json.dumps({"seq": seq, "ok": False, "code": code}).encode())


if __name__ == "__main__":
    if sys.argv[1:] == ["--transaction"]:
        _transaction()
    else:
        sys.stdout.buffer.write(_reply())
