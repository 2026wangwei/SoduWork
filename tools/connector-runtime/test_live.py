r"""Opt-in packaged SDK tests. Supply local test binaries, never a connection URL.

Example from the repository root after extracting the SDK:
  python3 -I -B tools/connector-runtime/test_live.py --kit /path/to/database-sdk \
    --pg-bin /path/to/postgres/bin --mysqld /path/to/mysql/bin/mysqld

Use a non-root account on macOS or Linux with the optional Python drivers installed.
Use fresh server distributions. Elasticsearch also needs the bundled JDK and htpasswd.
Every server runs on loopback in a new temporary directory. No remote settings,
business accounts or existing data directories are accepted. See --help.
"""
import argparse
from contextlib import closing, contextmanager, suppress
import os
from pathlib import Path
import secrets
import signal
import socket
import subprocess
import sys
import tempfile
import time
from unittest import TestCase

HOST = "127.0.0.1"
check = TestCase()


def port():
    with socket.socket() as sock:
        sock.bind((HOST, 0))
        return str(sock.getsockname()[1])


def sandbox(root):
    return {"HOME": str(root), "TMPDIR": str(root), "LANG": "C", "LC_ALL": "C",
            "PATH": "/usr/bin:/bin:/usr/sbin:/sbin"}


@contextmanager
def server(root, command, logfile, marker, *, env=None, timeout=45):
    """Wait for a marker from this server before ever connecting to its port."""
    with logfile.open("ab") as output:
        child = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=output, stderr=output,
                                 cwd=root, env=env or sandbox(root), start_new_session=True)
        try:
            deadline = time.monotonic() + timeout
            while time.monotonic() < deadline:
                if child.poll() is not None:
                    raise RuntimeError(f"server exited during startup (status {child.returncode})")
                if marker in logfile.read_bytes():
                    break
                time.sleep(0.15)
            else:
                raise TimeoutError("test server did not become ready")
            yield
        finally:
            if child.poll() is None:
                with suppress(ProcessLookupError):
                    os.killpg(child.pid, signal.SIGTERM)
                try:
                    child.wait(timeout=25)
                except subprocess.TimeoutExpired:
                    with suppress(ProcessLookupError):
                        os.killpg(child.pid, signal.SIGKILL)
                    child.wait(timeout=10)


def denied(sdk, function):
    with check.assertRaises(sdk.ConnectorError) as error:
        function()
    check.assertEqual(error.exception.code, "NOT_ALLOWED")


def close_connections(sdk, *connections):
    for db in connections:
        profile = db.capabilities()
        explicit = profile["driver"] in {"mysql", "postgres"}
        check.assertEqual(profile["transactions"], explicit)
        check.assertEqual(profile["writes"], "explicit" if explicit else "native")
        db.close()
        db.close()
        with check.assertRaises(sdk.ConnectorError) as error:
            db.health()
        check.assertEqual(error.exception.code, "CLOSED")


def mysql(sdk, binary, root):
    import pymysql

    config = [binary, "--no-defaults", f"--basedir={binary.parent.parent}", f"--datadir={root / 'data'}",
              f"--socket={root / 's'}", f"--pid-file={root / 'server.pid'}", f"--tmpdir={root}",
              "--mysqlx=OFF", "--skip-log-bin", "--local-infile=OFF", "--secure-file-priv=NULL",
              "--skip-name-resolve", "--innodb-buffer-pool-size=32M", "--innodb-redo-log-capacity=32M",
              f"--bind-address={HOST}", "--max-connections=12"]
    subprocess.run([*config, "--initialize-insecure"], env=sandbox(root), cwd=root,
                   stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                   timeout=80, check=True)
    admin = secrets.token_hex(24)
    users = {"reader": secrets.token_hex(24), "editor": secrets.token_hex(24)}
    with server(root, [*config, "--skip-networking"], root / "bootstrap.log", b"ready for connections"):
        with closing(pymysql.connect(unix_socket=str(root / "s"), user="root", autocommit=True,
                                     connect_timeout=5, read_timeout=5)) as db, db.cursor() as cur:
            cur.execute("ALTER USER 'root'@'localhost' IDENTIFIED BY %s", (admin,))
            cur.execute("CREATE DATABASE fixture CHARACTER SET utf8mb4")
            cur.execute("CREATE TABLE fixture.orders (id INT PRIMARY KEY, status VARCHAR(24)) ENGINE=InnoDB")
            cur.execute("CREATE TABLE fixture.events (id INT PRIMARY KEY, label VARCHAR(24)) ENGINE=InnoDB")
            cur.execute("INSERT INTO fixture.orders VALUES (42, 'pending')")
            for name, password in users.items():
                cur.execute("CREATE USER %s@'127.0.0.1' IDENTIFIED BY %s", (name, password))
            cur.execute("GRANT SELECT ON fixture.* TO 'reader'@'127.0.0.1'")
            cur.execute("GRANT SELECT, INSERT, UPDATE, DELETE ON fixture.* TO 'editor'@'127.0.0.1'")
    endpoint = port()
    with server(root, [*config, "--port=" + endpoint], root / "mysql.log", b"ready for connections"):
        def connection(name):
            return sdk.connect("mysql", env={"MYSQL_HOST": HOST, "MYSQL_PORT": endpoint, "MYSQL_DATABASE": "fixture",
                                             "MYSQL_USER": name, "MYSQL_PASSWORD": users[name]})

        def revoke():
            with closing(pymysql.connect(unix_socket=str(root / "s"), user="root", password=admin, autocommit=True,
                                         connect_timeout=5, read_timeout=5)) as db, db.cursor() as cur:
                cur.execute("REVOKE UPDATE ON fixture.* FROM 'editor'@'127.0.0.1'")

        sql_checks(sdk, "MySQL InnoDB", connection, revoke)


def postgres(sdk, binary, root):
    data = root / "cluster"
    env = sandbox(root)
    env["PATH"] = str(binary) + os.pathsep + env["PATH"]
    endpoint = port()
    subprocess.run([binary / "initdb", "-D", data, "-U", "sdk_owner", "--no-sync", "--auth-local=trust",
                    "--auth-host=reject", "--encoding=UTF8", "--locale=C"], cwd=root, env=env, check=True,
                   stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=60)
    # Local administrator access uses only the private socket in this fresh 0700 directory.
    (data / "pg_hba.conf").write_text(
        "local all sdk_owner trust\n"
        f"host postgres reader,editor,appender {HOST}/32 scram-sha-256\n")
    command = [binary / "postgres", "-D", data, "-h", HOST, "-k", root, "-p", endpoint,
               "-c", "unix_socket_permissions=0700", "-c", "shared_buffers=16MB",
               "-c", "max_connections=12", "-c", "password_encryption=scram-sha-256"]

    def sql(statement):
        result = subprocess.run([binary / "psql", "-XqAt", "-h", root, "-p", endpoint, "-d", "postgres",
                                 "-U", "sdk_owner", "-v", "ON_ERROR_STOP=1"], env=env, cwd=root,
                                input=statement, capture_output=True, text=True, timeout=10, check=True)
        return result.stdout.strip()

    with server(root, command, root / "postgres.log", b"database system is ready to accept connections", env=env):
        check.assertEqual(Path(sql("SHOW data_directory;")).resolve(), data)
        check.assertEqual(sql("SHOW listen_addresses;"), HOST)
        print("PostgreSQL", sql("SHOW server_version;"), "temporary cluster, loopback only")
        users = {name: secrets.token_hex(24) for name in ("reader", "editor", "appender")}
        for name, password in users.items():
            sql(f"CREATE ROLE {name} LOGIN PASSWORD '{password}';")
        sql("""CREATE TABLE orders (id INT PRIMARY KEY, status TEXT);
               CREATE TABLE events (id INT PRIMARY KEY, label TEXT);
               INSERT INTO orders VALUES (42, 'pending');
               GRANT SELECT ON orders, events TO reader, editor;
               GRANT INSERT, UPDATE ON orders TO editor;
               GRANT INSERT, DELETE ON events TO editor;
               GRANT INSERT ON events TO appender;""")

        def connection(name):
            return sdk.connect("postgres", env={"PG_HOST": HOST, "PG_PORT": endpoint, "PG_DATABASE": "postgres",
                                               "PG_USER": name, "PG_PASSWORD": users[name]})

        sql_checks(sdk, "PostgreSQL", connection, lambda: sql("REVOKE UPDATE ON orders FROM editor;"))
        sql("""CREATE TABLE policy_rows (id INT PRIMARY KEY);
               ALTER TABLE policy_rows ENABLE ROW LEVEL SECURITY;
               CREATE POLICY visible_rows ON policy_rows FOR SELECT USING (true);
               GRANT SELECT ON policy_rows TO editor;""")
        with connection("editor") as editor:
            policy_query = {"sql": "SELECT id FROM policy_rows"}
            check.assertEqual(editor.call("query_sql", policy_query)["rows"], [])
            with editor.begin() as tx, check.assertRaises(sdk.ConnectorError) as failure:
                tx.call("query_sql", policy_query)
            check.assertEqual(failure.exception.code, "FAILED")
        appender = connection("appender")
        denied(sdk, lambda: appender.call("read_rows", {"table": "events"}))
        append = {"operation": "insert", "table": "events", "values": {"id": 8, "label": "sent"}}
        with appender.begin() as tx:
            check.assertTrue(tx.call("database_change", append)["pending"])
            denied(sdk, lambda: tx.call("query_sql", {"sql": "SELECT id FROM events"}))
            with check.assertRaises(sdk.ConnectorError):
                tx.commit()
        check.assertEqual(sql("SELECT count(*) FROM events;"), "0")
        appender.autocommit(append)
        check.assertEqual(sql("SELECT count(*) FROM events;"), "1")
        close_connections(sdk, appender)
        print("PostgreSQL: INSERT-only account wrote one event and could not read it")


def query_checks(reader, engine):
    # Use rows from both tables so a swapped binding or an
    # incorrectly scoped limit cannot pass using an empty result.
    def query(sql, params, limit=10):
        return reader.call("query_sql", {"sql": sql, "params": params, "limit": limit})

    alias, reference = ('"RankNo"', '"RankNo"') if engine == "PostgreSQL" else ("RankNo", "rankno")
    ranked = query(
        f"WITH ranked AS (SELECT id, ROW_NUMBER() OVER (PARTITION BY status ORDER BY id DESC) AS {alias} "
        f"FROM orders WHERE status = ?) SELECT id, {reference} AS pos FROM ranked WHERE {reference} <= ? ORDER BY pos",
        ["shipped", 1],
    )
    check.assertEqual(ranked["columns"], ["id", "pos"])
    check.assertEqual(ranked["rows"], [[42, 1]])
    union = "SELECT id AS item FROM orders WHERE id = ? UNION ALL SELECT id FROM events WHERE id = ? ORDER BY item"
    both = query(union, [42, 7])
    check.assertEqual(both["columns"], ["item"])
    check.assertEqual(both["rows"], [[7], [42]])
    check.assertFalse(both["truncated"])
    for capped in (query(union, [42, 7], limit=1), query(union + " LIMIT 1", [42, 7])):
        check.assertEqual(capped["rows"], [[7]])
        check.assertTrue(capped["truncated"])
    unique = query("SELECT status AS state FROM orders WHERE id = ? UNION SELECT label FROM events WHERE id = ?",
                   [42, 7])
    check.assertEqual(unique["rows"], [["shipped"]])
    print(f"{engine}: CTE, ordered window, alias, UNION, binding order and result caps OK")


def sql_checks(sdk, engine, connection, revoke):
    reader, writer = connection("reader"), connection("editor")
    check.assertTrue(reader.health()["ok"] and writer.health()["ok"])
    check.assertEqual(reader.list_tools(), writer.list_tools())
    update = {"operation": "update", "table": "orders", "where": {"id": 42}, "values": {"status": "shipped"}}
    event = {"operation": "insert", "table": "events", "values": {"id": 7, "label": "shipped"}}
    query = {"sql": "SELECT status FROM orders WHERE id = ?", "params": [42]}

    def observe(committed=False):
        check.assertEqual(reader.call("query_sql", query)["rows"], [["shipped" if committed else "pending"]])
        check.assertEqual(reader.call("read_rows", {"table": "events"})["rows"],
                          [[7, "shipped"]] if committed else [])

    observe()
    denied(sdk, lambda: reader.autocommit(update))
    pending = connection("editor")
    tx = pending.begin()
    tx.call("database_change", update)
    close_connections(sdk, pending)
    with check.assertRaises(sdk.ConnectorError):
        tx.commit()
    observe()
    print(f"{engine}: closing an active session discards its unfinished write")
    for outcome in ("rollback", "uncommitted", "constraint", "invalid query", "missing table", "commit"):
        with writer.begin() as tx:
            check.assertTrue(tx.call("database_change", update)["pending"])
            check.assertEqual(tx.call("read_rows", {"table": "orders"})["rows"], [[42, "shipped"]])
            check.assertEqual(tx.call("query_sql", query)["rows"], [["shipped"]])
            if outcome in ("invalid query", "missing table"):
                invalid = {"sql": query["sql"]} if outcome == "invalid query" else {"sql": "SELECT id FROM absent"}
                with check.assertRaises(sdk.ConnectorError) as failure:
                    tx.call("query_sql", invalid)
                check.assertEqual(failure.exception.code, "INVALID_REQUEST" if outcome == "invalid query" else "FAILED")
                with check.assertRaises(sdk.ConnectorError):
                    tx.commit()
            elif outcome == "constraint":
                # Fail the second change after the first succeeded. No partial commit is possible.
                duplicate = {"operation": "insert", "table": "orders", "values": {"id": 42, "status": "duplicate"}}
                with check.assertRaises(sdk.ConnectorError) as failure:
                    tx.call("database_change", duplicate)
                check.assertEqual(failure.exception.code, "FAILED")
                with check.assertRaises(sdk.ConnectorError):
                    tx.commit()
            else:
                check.assertTrue(tx.call("database_change", event)["pending"])
                check.assertEqual(tx.call("read_rows", {"table": "events"})["rows"], [[7, "shipped"]])
                query_checks(tx, engine)
                observe()
                if outcome == "rollback":
                    tx.rollback()
                elif outcome == "commit":
                    tx.commit()
        observe(outcome == "commit")
        print(f"{engine}: cross-table isolation and", outcome, "OK", flush=True)
    query_checks(reader, engine)
    deleted = {"operation": "delete", "table": "events", "where": {"id": 7}}
    check.assertTrue(writer.autocommit(deleted)["completed"])
    check.assertEqual(reader.call("read_rows", {"table": "events"})["rows"], [])
    revoke()
    denied(sdk, lambda: writer.autocommit({**update, "values": {"status": "cancelled"}}))
    check.assertEqual(reader.call("query_sql", query)["rows"], [["shipped"]])
    close_connections(sdk, reader, writer)
    print(f"{engine}: query, native write denial, explicit single delete and revoke OK")


def redis_server(sdk, binary, root):
    endpoint = port()
    passwords = {u: secrets.token_hex(24) for u in ("editor", "reader")}
    config = root / "redis.conf"
    config.write_text(f"bind {HOST}\nport {endpoint}\nprotected-mode yes\nsave \"\"\nappendonly no\n"
                      f"user default off\nuser editor on >{passwords['editor']} ~fixture:* +@all\n"
                      f"user reader on >{passwords['reader']} ~fixture:* +@read +ping\n")
    with server(root, [binary, config], root / "redis.log", b"Ready to accept connections"):
        env = {"REDIS_HOST": HOST, "REDIS_PORT": endpoint, "REDIS_TLS": "false"}
        writer = sdk.connect("redis", env={**env, "REDIS_USER": "editor", "REDIS_PASSWORD": passwords["editor"]})
        reader = sdk.connect("redis", env={**env, "REDIS_USER": "reader", "REDIS_PASSWORD": passwords["reader"]})
        check.assertTrue(writer.health()["ok"])
        key = {"key": "fixture:order42"}
        insert = {**key, "operation": "insert", "text": "pending"}
        denied(sdk, lambda: reader.call("database_change", insert))
        check.assertFalse(reader.call("get_value", key)["exists"])
        writer.call("database_change", insert)
        check.assertEqual(reader.call("get_value", key)["value"], "pending")
        writer.call("database_change", {**key, "operation": "update", "text": "shipped"})
        check.assertEqual(reader.call("get_value", key)["value"], "shipped")
        writer.call("database_change", {**key, "operation": "delete"})
        check.assertFalse(reader.call("get_value", key)["exists"])
        close_connections(sdk, reader, writer)
        print("Redis: native write denial and CRUD OK")


def mongodb(sdk, binary, root):
    from pymongo import MongoClient

    endpoint = port()
    args = [binary, "--bind_ip", HOST, "--port", endpoint, "--dbpath", root, "--auth", "--nounixsocket",
            "--wiredTigerCacheSizeGB", "0.25", "--setParameter", "diagnosticDataCollectionEnabled=false"]
    with server(root, args, root / "mongo.log", b"Waiting for connections"):
        bootstrap = secrets.token_hex(24)
        with MongoClient(HOST, int(endpoint), directConnection=True, serverSelectionTimeoutMS=5000) as client:
            client.admin.command("createUser", "bootstrap", pwd=bootstrap, roles=["userAdminAnyDatabase"])
        users = {"editor": "readWrite", "reader": "read"}
        conns = {}
        with MongoClient(HOST, int(endpoint), directConnection=True, username="bootstrap", password=bootstrap,
                         authSource="admin", serverSelectionTimeoutMS=5000) as client:
            for name, role in users.items():
                password = secrets.token_hex(24)
                client.fixture.command("createUser", name, pwd=password, roles=[role])
                conns[name] = sdk.connect("mongodb", env={"MONGO_HOST": HOST, "MONGO_PORT": endpoint,
                    "MONGO_DATABASE": "fixture", "MONGO_AUTH_DB": "fixture",
                    "MONGO_USER": name, "MONGO_PASSWORD": password})
        editor, reader = conns["editor"], conns["reader"]
        check.assertTrue(editor.health()["ok"])
        collection = {"collection": "orders"}
        editor.call("database_change", {**collection, "operation": "create_collection"})
        change = {**collection, "operation": "insert", "values": {"_id": 42, "state": "pending"}}
        editor.call("database_change", change)
        key = {**collection, "where": {"_id": 42}}
        change = {**key, "operation": "update", "values": {"state": "shipped"}}
        denied(sdk, lambda: reader.call("database_change", change))
        check.assertEqual(reader.call("find_documents", collection)["documents"][0]["state"], "pending")
        editor.call("database_change", change)
        check.assertEqual(reader.call("find_documents", collection)["documents"][0]["state"], "shipped")
        editor.call("database_change", {**key, "operation": "delete"})
        check.assertEqual(reader.call("find_documents", collection)["documents"], [])
        editor.call("database_change", {**collection, "operation": "drop_collection"})
        close_connections(sdk, reader, editor)
        print("MongoDB: native denial, collection lifecycle, document CRUD OK")


def clickhouse(sdk, binary, root):
    from xml.sax.saxutils import escape

    endpoint = port()
    password, read_password = secrets.token_hex(24), secrets.token_hex(24)
    config = root / "config.xml"
    users = root / "users.xml"
    config.write_text(f"""<clickhouse>
      <logger><level>information</level><console>1</console></logger>
      <listen_host>{HOST}</listen_host><http_port>{endpoint}</http_port>
      <path>{escape(str(root))}/data/</path><users_config>{escape(str(users))}</users_config>
      <mark_cache_size>67108864</mark_cache_size><uncompressed_cache_size>67108864</uncompressed_cache_size>
      <background_schedule_pool_size>8</background_schedule_pool_size>
      <mlock_executable>false</mlock_executable>
    </clickhouse>""")
    users.write_text(f"""<clickhouse>
      <profiles><default/></profiles>
      <users><default><password>{password}</password><networks><ip>{HOST}</ip></networks>
        <profile>default</profile><quota>default</quota></default>
        <reader><password>{read_password}</password><networks><ip>{HOST}</ip></networks>
          <profile>default</profile><quota>default</quota>
          <grants><query>GRANT SELECT ON *.*</query></grants>
        </reader>
      </users>
      <quotas><default/></quotas>
    </clickhouse>""")
    with server(root, [binary, "server", f"--config-file={config}"], root / "ch.log", b"Ready for connections"):
        env = {"CH_URL": f"http://{HOST}:{endpoint}", "CH_DATABASE": "default"}
        writer = sdk.connect("clickhouse", env={**env, "CH_PASSWORD": password})
        reader = sdk.connect("clickhouse", env={**env, "CH_USER": "reader", "CH_PASSWORD": read_password})
        check.assertTrue(writer.health()["ok"] and reader.health()["ok"])
        table = {"table": "orders"}
        writer.call("database_change", {**table, "operation": "create_table", "primary_key": "id",
                                        "columns": {"id": "integer", "label": "text"}})
        insert = {**table, "operation": "insert", "values": {"id": 42, "label": "pending"}}
        denied(sdk, lambda: reader.call("database_change", insert))
        check.assertEqual(reader.call("read_rows", table)["rows"], [])
        writer.call("database_change", insert)
        check.assertEqual(reader.call("read_rows", table)["rows"][0]["label"], "pending")
        key = {**table, "where": {"id": 42}}
        writer.call("database_change", {**key, "operation": "update", "values": {"label": "shipped"}})
        check.assertEqual(writer.call("read_rows", table)["rows"][0]["label"], "shipped")
        writer.call("database_change", {**key, "operation": "delete"})
        check.assertEqual(writer.call("read_rows", table)["rows"], [])
        writer.call("database_change", {**table, "operation": "drop_table"})
        close_connections(sdk, reader, writer)
        print("ClickHouse MergeTree: native denial, table lifecycle and row CRUD OK")


def elasticsearch(sdk, binary, root):
    import shutil

    endpoint = port()
    conf = root / "config"
    conf.mkdir()
    (conf / "jvm.options.d").mkdir()
    for name in ("jvm.options", "log4j2.properties"):
        shutil.copyfile(binary.parent.parent / "config" / name, conf / name)
    (conf / "elasticsearch.yml").write_text(f"""cluster.name: sdk-test
node.name: single
path.data: {root / 'data'}
path.logs: {root / 'logs'}
network.host: {HOST}
http.port: {endpoint}
transport.port: 0
discovery.type: single-node
ingest.geoip.downloader.enabled: false
xpack.security.enabled: true
xpack.security.autoconfiguration.enabled: false
xpack.ml.enabled: false
""")
    (conf / "roles.yml").write_text("""fixture_editor:
  indices:
    - names: [orders]
      privileges: [all]
fixture_reader:
  indices:
    - names: [orders]
      privileges: [read, view_index_metadata]
""")
    (conf / "users_roles").write_text("fixture_editor:editor\nfixture_reader:reader\n")
    passwords = {u: secrets.token_hex(24) for u in ("editor", "reader")}
    with (conf / "users").open("wb") as output:
        for name, password in passwords.items():
            row = subprocess.run(["htpasswd", "-niB", name], input=(password + "\n").encode(),
                                 stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=True, timeout=10)
            output.write(row.stdout.strip() + b"\n")
    runtime = {**sandbox(root), "ES_PATH_CONF": str(conf),
               "ES_JAVA_OPTS": "-Xms512m -Xmx512m -XX:ActiveProcessorCount=2"}
    with server(root, [binary], root / "es.log", b"] started", env=runtime, timeout=90):
        def connect(user):
            return sdk.connect("elasticsearch", env={"ES_URL": f"http://{HOST}:{endpoint}",
                "ES_USERNAME": user, "ES_PASSWORD": passwords[user]})

        writer, reader = connect("editor"), connect("reader")
        check.assertTrue(writer.health()["ok"] and reader.health()["ok"])
        index = {"index": "orders"}
        writer.call("database_change", {**index, "operation": "create_index", "columns": {"state": "text"}})
        key = {**index, "id": "order42"}
        writer.call("database_change", {**key, "operation": "insert", "values": {"state": "pending"}})
        update = {**key, "operation": "update", "values": {"state": "shipped"}}
        denied(sdk, lambda: reader.call("database_change", update))
        check.assertEqual(reader.call("get_document", key)["document"]["state"], "pending")
        writer.call("database_change", update)
        check.assertEqual(reader.call("get_document", key)["document"]["state"], "shipped")
        writer.call("database_change", {**key, "operation": "delete"})
        check.assertFalse(reader.call("get_document", key)["found"])
        writer.call("database_change", {**index, "operation": "drop_index"})
        close_connections(sdk, reader, writer)
        print("Elasticsearch: native denial, index lifecycle and document CRUD OK")


def main():
    parser = argparse.ArgumentParser(description="Run opt-in checks against fresh disposable loopback servers.")
    parser.add_argument("--kit", type=Path, required=True, help="trusted, extracted SDK directory")
    checks = {"mysqld": mysql, "redis-server": redis_server, "mongod": mongodb,
              "clickhouse": clickhouse, "elasticsearch": elasticsearch, "pg-bin": postgres}
    for name in checks:
        help_text = ("absolute path to PostgreSQL bin (initdb, postgres and psql)" if name == "pg-bin"
                     else f"path to a trusted {name} executable")
        parser.add_argument("--" + name, type=Path, help=help_text)
    args = parser.parse_args()
    if args.pg_bin and not args.pg_bin.is_absolute():
        parser.error("--pg-bin must be an absolute path to the PostgreSQL bin directory")
    selected = [(name, vars(args)[name.replace("-", "_")]) for name in checks if vars(args)[name.replace("-", "_")]]
    if not selected or os.name != "posix" or os.getuid() == 0:
        parser.error("provide a database executable and run as an unprivileged user on macOS or Linux")
    sys.path.insert(0, str(args.kit.resolve(strict=True)))
    import soduwork_connector as sdk
    check.assertTrue(Path(sdk.__file__).is_relative_to(args.kit.resolve()))
    os.umask(0o077)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(1))
    for name, binary in selected:
        with tempfile.TemporaryDirectory(prefix="sw-sdk-") as tmp:
            checks[name](sdk, binary.resolve(strict=True), Path(tmp).resolve())
        check.assertFalse(Path(tmp).exists())
        print(f"{name}: capabilities and close OK, stopped and temporary data removed", flush=True)


if __name__ == "__main__":
    main()
