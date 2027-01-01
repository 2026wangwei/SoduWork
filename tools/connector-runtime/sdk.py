"""In-process connector SDK for independent application servers and trusted plugins."""
from __future__ import annotations

import json
import sqlite3
from contextlib import ExitStack, suppress
from threading import Lock, current_thread
from weakref import WeakSet

from . import connector_database_change as changes
from . import connector_database_drivers as drivers
from . import connector_database_extra as validation
from . import connector_database_io as database
from .connector_health_result import result as health_result

__all__ = ["ConnectorError", "connect"]

_MESSAGES = {
    "CLOSED": "Connector closed.",
    "INVALID_REQUEST": "Invalid connector request or configuration.",
    "NOT_ALLOWED": "Operation denied by the database or filesystem.",
    "OUTCOME_UNKNOWN": "Check the database before retrying. The operation may have completed.",
    "FAILED": "Connector unavailable or operation failed.",
}


class ConnectorError(Exception):
    """Stable application-facing failure without driver or credential details."""

    def __init__(self, code):
        self.code = code
        super().__init__(_MESSAGES[code])


def _snapshot(args):
    # No implicit conversions of dict keys, custom objects, tuples or non-finite values.
    def check(value, depth=0):
        if depth >= 32:
            raise ValueError
        if type(value) is dict:
            for key, item in value.items():
                if type(key) is not str:
                    raise ValueError
                check(item, depth + 1)
        elif type(value) is list:
            for item in value:
                check(item, depth + 1)
        elif value is not None and type(value) not in (str, bool, int, float):
            raise ValueError

    check(args)
    raw = json.dumps(args, ensure_ascii=False, allow_nan=False).encode()
    if len(raw) > 32768:
        raise ValueError
    return json.loads(raw)


def _denied(error):
    """Recognize explicit native denials without inspecting or publishing driver text."""
    for cause in (error, error.__context__):
        if cause is None:
            continue
        if isinstance(cause, PermissionError) or validation._auth_error(cause):
            return True
        if (isinstance(cause, sqlite3.Error)
                and getattr(cause, "sqlite_errorcode", 0) & 255 in {sqlite3.SQLITE_PERM, sqlite3.SQLITE_READONLY}):
            return True
        code = cause.args[0] if cause.args else None
        if isinstance(code, dict):
            code = code.get("C")
        if str(code) in {"28000", "28P01", "42501", "1044", "1045", "1142", "1143", "1227", "1370", "1698"}:
            return True
    return False


def _prepare_query(kind, args):
    # InputError also covers server and result failures. Only classify it before dispatch.
    try:
        if kind == "sqlite":
            from .connector_sqlite_query import prepare_query
            return prepare_query(args)
        from .connector_query_compiler import compile_direct_query
        return compile_direct_query(kind, args)
    except validation.InputError:
        raise ConnectorError("INVALID_REQUEST") from None
    except Exception:
        raise ConnectorError("FAILED") from None


def _read(driver, kind, values, tool, args):
    if tool != "query_sql":
        return driver.call(values, tool, args, 30)
    if kind == "sqlite":
        from .connector_sqlite_query import execute_plan
        return execute_plan(values, args, 30)
    from .connector_network_query import execute_plan
    return execute_plan(kind, values, args, args.columns, 30, database.connect, database._verify_target)


def _execution(kind, tool):
    """Describe driver entry points without inferring the connected account's grants."""
    transactional = kind in changes.TRANSACTIONAL
    name = tool["name"]
    if name == changes.TOOL:
        operations = {}
        for op in tool["inputSchema"]["properties"]["operation"]["enum"]:
            required, optional = changes.change_fields(kind, op)
            modes = ["autocommit"] if transactional else ["call"]
            if transactional and op in changes.ROW_CHANGES:
                modes.append("transaction")
            operations[op] = {"modes": modes, "required": sorted(required), "optional": sorted(optional)}
        return {"modes": ["autocommit", "transaction"] if transactional else ["call"],
                "operations": operations}
    if name == "query_sql":
        if kind == "sqlite":
            from . import connector_sqlite_query as compiler
            features = {"grammar": "sqlite-select"}
        else:
            from . import connector_query_compiler as compiler
            features = {"grammar": "bounded-select", "maxSources": compiler.MAX_SOURCES,
                        "maxOutputs": compiler.MAX_OUTPUTS, "maxCtes": 1, "maxUnionBranches": 2,
                        "windowFunctions": ["ROW_NUMBER"]}
        return {"modes": ["call", "transaction"], "query": {
            "dialect": kind, "placeholder": "?", "maxSqlChars": compiler.MAX_SQL,
            "maxParams": compiler.MAX_PARAMS, "maxRows": compiler.MAX_ROWS, **features}}
    return {"modes": ["call", "transaction"] if transactional and name == "read_rows" else ["call"]}


class _Transaction:
    """One caller, one physical connection. Only commit() can publish pending changes."""

    def __init__(self, db):
        self._db = db
        self._owner = current_thread()
        self._closed = False
        with ExitStack() as opening:
            opening.enter_context(drivers.use(db._kind))
            self._conn = opening.enter_context(changes.write_connection(db._kind, db._values, 30))
            changes.begin_sql(db._kind, self._conn, 30)
            self._resources = opening.pop_all()

    def _check(self):
        if self._closed or current_thread() is not self._owner:
            raise ConnectorError("INVALID_REQUEST")
        if self._db._kind == "sqlite":
            validation.sqlite_deadline(self._conn, 30)

    def __enter__(self):
        self._check()
        return self

    def __exit__(self, exc_type, exc, traceback):
        # Preserve application errors even if the database connection failed.
        if exc_type is None:
            self.rollback()
        else:
            with suppress(ConnectorError):
                self.rollback()

    def _close(self):
        self._closed = True
        # A cleanup failure must not erase the outcome of a known commit.
        with suppress(Exception):
            self._resources.close()
        with self._db._lifecycle:
            self._db._transactions.discard(self)

    def rollback(self):
        if self._closed:
            return
        self._check()
        try:
            self._conn.rollback()
        except Exception:
            raise ConnectorError("FAILED") from None
        finally:
            self._close()

    def commit(self):
        self._check()
        try:
            self._conn.commit()
        except Exception:
            # The server may already have persisted the transaction. Never retry.
            raise ConnectorError("OUTCOME_UNKNOWN") from None
        finally:
            self._close()

    def call(self, tool, arguments=None):
        self._check()
        try:
            args = self._db._prepare(tool, arguments)
            if tool == changes.TOOL and args["operation"] in changes.ROW_CHANGES:
                data = changes.execute_pending(self._db._kind, self._conn, args, 30)
            elif tool == "read_rows":
                data = database.read_pending(self._db._kind, self._conn, args, 30)
            elif tool == "query_sql":
                kind = self._db._kind
                plan = _prepare_query(kind, args)
                if kind == "sqlite":
                    from .connector_sqlite_query import execute_pending
                    data = execute_pending(self._conn, plan, 30)
                else:
                    from .connector_network_query import execute_pending
                    data = execute_pending(kind, self._conn, self._db._values, plan, database._verify_target)
            else:
                # In particular, never let DDL implicitly commit the caller's work.
                raise ConnectorError("INVALID_REQUEST")
            return json.loads(validation._bounded(data))
        except BaseException as error:
            # An invalid statement or an interrupted read must not permit a
            # later commit of only some of the requested changes.
            with suppress(ConnectorError):
                self.rollback()
            if isinstance(error, ConnectorError) or not isinstance(error, Exception):
                raise
            raise ConnectorError("NOT_ALLOWED" if _denied(error) else "FAILED") from None


class _Connection:
    __slots__ = ("_kind", "_lifecycle", "_opening", "_schema", "_transactions", "_values")

    def __init__(self, provider, env):
        if (type(provider) is not str or provider not in changes.TARGET or type(env) is not dict
                or not all(type(k) is str and type(v) is str for k, v in env.items())):
            raise ValueError
        definition = drivers.definition(provider)
        self._kind = provider
        self._transactions = WeakSet()
        self._lifecycle = Lock()
        self._opening = 0
        self._schema = definition["tools"]
        self._values = database.configuration(definition["fields"], env)
        with drivers.use(provider) as driver:
            if driver.validate:
                driver.validate(dict(self._values))

    @property
    def driver(self):
        return self._kind

    def _check(self):
        values = self._values
        if values is None:
            raise ConnectorError("CLOSED")
        return values

    def close(self):
        """Release local configuration and roll back any outstanding caller transactions."""
        with self._lifecycle:
            active = list(self._transactions)
            if self._opening or any(tx._owner is not current_thread() for tx in active):
                raise ConnectorError("INVALID_REQUEST")
            self._values = None
        failed = False
        for tx in active:
            try:
                tx.rollback()
            except ConnectorError:
                failed = True
        if failed:
            raise ConnectorError("FAILED")

    def __enter__(self):
        self._check()
        return self

    def __exit__(self, exc_type, exc, traceback):
        if exc_type is None:
            self.close()
        else:
            with suppress(ConnectorError):
                self.close()

    def capabilities(self):
        self._check()
        return {"driver": self.driver, "transactions": self.driver in changes.TRANSACTIONAL,
                "querySql": any(t["name"] == "query_sql" for t in self._schema),
                "writes": "explicit" if self.driver in changes.TRANSACTIONAL else "native"}

    def list_tools(self):
        """Return the driver's operations, independent of credentials and current privileges."""
        self._check()
        tools = []
        for tool in self._schema:
            execution = _execution(self.driver, tool)
            description = tool["description"]
            if tool["name"] == changes.TOOL:
                description += changes.describe_changes(self.driver, execution["operations"])
            tools.append({"name": tool["name"], "description": description,
                          "inputSchema": json.loads(json.dumps(tool["inputSchema"])),
                          "annotations": {"readOnlyHint": tool["readOnly"]},
                          "execution": execution})
        return tools

    def health(self):
        values = self._check()
        try:
            with drivers.use(self._kind) as driver:
                authenticated, scope = driver.probe(values, 30)
            return health_result("verified" if authenticated else "configured", authenticated,
                                 connectivity_tested=True, scope=scope)
        except Exception as error:
            return health_result("needs_auth" if _denied(error) else "error")

    def validate_query(self, arguments):
        """Check a query locally without dispatching it or touching an active transaction."""
        args = self._prepare("query_sql", arguments)
        _prepare_query(self._kind, args)
        # SQLite parses and authorizes SQL only against the real schema at execution.
        scope = "parameters" if self._kind == "sqlite" else "compiled"
        return {"ok": True, "dialect": self._kind, "verificationScope": scope, "connectivityTested": False}

    def begin(self):
        """Start a caller-owned transaction. Context exit never commits."""
        # Reserve a slot before opening a socket. close() must not succeed
        # while an unregistered transaction can still become usable.
        with self._lifecycle:
            self._check()
            if self._kind not in changes.TRANSACTIONAL:
                raise ConnectorError("INVALID_REQUEST")
            self._opening += 1
        try:
            tx = _Transaction(self)
            with self._lifecycle:
                self._transactions.add(tx)
            return tx
        except Exception as error:
            raise ConnectorError("NOT_ALLOWED" if _denied(error) else "FAILED") from None
        finally:
            with self._lifecycle:
                self._opening -= 1

    def autocommit(self, change):
        """Request a single independent SQL change, including any DDL."""
        self._check()
        if self._kind not in changes.TRANSACTIONAL:
            raise ConnectorError("INVALID_REQUEST")
        args = self._prepare(changes.TOOL, change)
        if args["operation"] not in changes.ROW_CHANGES:
            return self._invoke(changes.TOOL, args, autocommit=True)
        with self.begin() as tx:
            receipt = tx.call(changes.TOOL, args)
            tx.commit()
        if args["operation"] == "insert":
            return {key: receipt[key] for key in ("table", "inserted", "insertId")}
        return {"operation": args["operation"], "table": args["table"], "completed": True,
                "readback": "not_requested"}

    def call(self, tool, arguments):
        """Plain SQL calls cannot commit. Choose begin() or autocommit() explicitly."""
        args = self._prepare(tool, arguments)
        if tool == "query_sql":
            args = _prepare_query(self._kind, args)
        return self._invoke(tool, args, autocommit=False)

    def _prepare(self, tool, arguments):
        self._check()
        if type(tool) is not str or type(arguments) is not dict:
            raise ConnectorError("INVALID_REQUEST")
        try:
            args = validation._arguments(self._kind, tool, _snapshot(arguments), tools=self._schema)
            if tool == changes.TOOL:
                changes.validate_change(self._kind, args)
            return args
        except Exception:
            raise ConnectorError("INVALID_REQUEST") from None

    def _invoke(self, tool, args, *, autocommit):
        values = self._check()
        writing = tool == changes.TOOL
        if writing and self._kind in changes.TRANSACTIONAL and not autocommit:
            raise ConnectorError("INVALID_REQUEST")
        try:
            with drivers.use(self._kind) as driver:
                if not writing:
                    data = _read(driver, self._kind, values, tool, args)
                else:
                    data = changes.execute(self._kind, values, args, 30, autocommit=autocommit)
            return json.loads(validation._bounded(data))
        except ImportError:
            raise ConnectorError("FAILED") from None
        except Exception as error:
            if _denied(error):
                raise ConnectorError("NOT_ALLOWED") from None
            # A lost reply can follow a successful commit. Never retry on behalf of the caller.
            raise ConnectorError("OUTCOME_UNKNOWN" if writing else "FAILED") from None


def connect(provider: str, *, env: dict[str, str]):
    """Connect using only the caller's database configuration."""
    try:
        return _Connection(provider, env)
    except Exception:
        raise ConnectorError("INVALID_REQUEST") from None
