# Build and verify connector candidates

**English** · [简体中文](README.zh-CN.md)

Run from the repository root with Python 3.11 or later, Node.js 24 and the locked desktop dependencies already installed in `client/node_modules`. The [author kit](../contracts/connector-read/kit/README.md) and [standalone SDK](../connector-sdk/README.md) use their own reviewed builders. The default command needs no accounts, database servers, network or extra Python packages.

```sh
python3 -I -B -S tools/connector-delivery/build.py outputs/connector-candidate
```

Choose a fresh output directory for every run. The builder compares two builds byte for byte and verifies archive checksums before extraction. It generates a managed PPM declaration from synthetic data in a fresh directory and replays four reads. The standalone SDK rejects this declaration. Its personal credential path cannot supply the organization and user authorization required by managed PPM. Separate examples check local REST configuration, SQLite transactions and a plugin action. No live PPM call or model is involved.

| Output | How to use it |
| --- | --- |
| Author ZIP | Use the declaration API version and digest prefix in the filename to identify the build. The kit has no independent package version. |
| SDK ZIP | The filename includes the SDK package version and digest prefix. Extract the full archive into its own empty directory. |
| `compatibility.json` | Match filenames, API and report formats, component versions, minimum database Python version and driver names. The PPM target results apply only to the bundled synthetic case. |
| `SHA256SUMS` | Verify both ZIPs and the manifest against a trusted copy of the checksums. For example, run `shasum -a 256 -c SHA256SUMS` inside the output directory. |

These are unsigned local candidates. Checksums detect changes but do not establish who supplied the files. The command does not publish or authorize anything. Keep generated files out of Git.

## Repeat the checks

The Linux desktop end-to-end job runs the following offline regression. It compares complete candidate sets from different directories, checks failure on damaged archives and verifies that an existing output is preserved.

```sh
python3 -I -B -S tools/connector-delivery/test_delivery.py
```

## Optional native SQL checks

Use a non-root macOS or Linux account. In the selected Python environment, install the drivers for the engines you want to test. Versions come from [the runner requirements](../../hub-backend/requirements-runner.txt) and are included in the extracted SDK's `connector-runtime/requirements-network.txt`.

| Engine | Local test program | Python drivers |
| --- | --- | --- |
| PostgreSQL | `--pg-bin` points to a directory with `initdb`, `postgres` and `psql` | `pg8000` |
| MySQL | `--mysqld` points to the server executable in a complete MySQL distribution | `PyMySQL[rsa]` and `cryptography` |

Replace one or both paths with trusted local binaries and omit any unused flag. Keep `TMPDIR` short to avoid the Unix socket path limit in deep worktrees. The output directory can be elsewhere.

```sh
TMPDIR=/tmp python3 -I -B -S tools/connector-delivery/build.py outputs/connector-native \
  --pg-bin /path/to/postgresql/bin --mysqld /path/to/mysql/bin/mysqld
```

The [database test](../connector-runtime/test_live.py) uses the extracted SDK to check native permissions, queries, transaction visibility, rollback, commit and revocation. It starts fresh servers in private temporary directories on loopback and removes their data on exit. Supply no credentials, existing data directories or service addresses. A failed check stops delivery. The manifest describes package compatibility only and contains no local test results.
