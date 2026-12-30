"""Offline smoke test for an independent application and a trusted plugin."""
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
from soduwork_connector import connect  # noqa: E402


def shipping_plugin(file):
    """Expose one business action. Keep the database connection private to this trusted caller."""
    database = connect("sqlite", env={"SQLITE_PATH": str(file)})

    def handle(action, order_id):
        if action != "record_shipment":
            raise PermissionError("Unsupported plugin action")
        if type(order_id) is not int or order_id < 1:
            raise ValueError("Invalid order")
        # This event is independent. The plugin chooses one committed insert.
        return database.autocommit({"operation": "insert", "table": "events",
                                    "values": {"order_id": order_id, "kind": "shipped"}})

    return handle


def main():
    with TemporaryDirectory() as directory:
        file = Path(directory) / "demo.db"
        with closing(sqlite3.connect(file)) as fixture:
            fixture.executescript("""
                CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT NOT NULL);
                INSERT INTO orders VALUES (42, 'pending');
                CREATE TABLE events (id INTEGER PRIMARY KEY, order_id INT NOT NULL, kind TEXT NOT NULL);
            """)
            for decision, status in (("cancel", "pending"), ("save", "shipped")):
                reply = subprocess.check_output(["node", str(ROOT / "example-app.cjs"), str(file),
                                                 sys.executable, decision], cwd=directory, timeout=70)
                if (json.loads(reply) != {"saved": decision == "save"}
                        or fixture.execute("SELECT status FROM orders WHERE id=42").fetchone() != (status,)):
                    raise RuntimeError("Unexpected order status")
                print(f"Application {decision} -> order 42 {status}", flush=True)
            handle = shipping_plugin(file)
            handle("record_shipment", 42)
            try:
                handle("delete_order", 42)
            except PermissionError:
                pass
            else:
                raise RuntimeError("The plugin must reject order deletion")
            if fixture.execute("SELECT status FROM orders WHERE id = 42").fetchone() != ("shipped",):
                raise RuntimeError("Unexpected order status")
            if fixture.execute("SELECT order_id, kind FROM events").fetchall() != [(42, "shipped")]:
                raise RuntimeError("Unexpected event")
            print("Plugin -> one event inserted, order deletion rejected by the caller before dispatch")


if __name__ == "__main__":
    main()
