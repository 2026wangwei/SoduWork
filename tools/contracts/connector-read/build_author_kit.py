"""Build the standalone, offline connector author kit from reviewed local files."""

import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import stat
import tempfile
import zipfile


ROOT = Path(__file__).resolve().parents[3]
TOOLS = 'tools/contracts/connector-read'
BROWSER = 'tools/contracts/browser-access'
PLATFORM = 'client/main/connector-platform'
EXAMPLES = 'docs/superpowers/plans/connector-platform'
MODULES = 'client/node_modules'
MAX_FILE_BYTES = 1024 * 1024

# Explicit names only. In particular, never export policies, sessions, the
# operator's own fixtures, an entire npm package or a caller-selected directory.
SOURCES = {
    'LICENSE': 'LICENSE',
    'third-party/licenses/soduwork-legacy-MIT.txt': 'third-party/licenses/soduwork-legacy-MIT.txt',
    'client/core/creation-credentials.js': 'client/core/creation-credentials.js',
    **{name: f'{TOOLS}/kit/{name}' for name in ('README.md', 'README.zh-CN.md')},
    **{f'{TOOLS}/{name}.cjs': f'{TOOLS}/{name}.cjs' for name in (
        'kit', 'kit-browser', 'kit-replay', 'kit-managed', 'mcp-evidence',
    )},
    **{f'{BROWSER}/{name}': f'{BROWSER}/{name}' for name in (
        'lab.mjs', 'chrome.mjs', 'fixture-wire.mjs', 'author-replay.mjs',
        'fixtures/erp.html', 'fixtures/ppm.html', 'fixtures/site.js', 'fixtures/site.css',
        'fixtures/selection.html', 'fixtures/selection.css', 'fixtures/selection.js',
        'extension/adapters.json', 'extension/manifest.json', 'extension/reader.js',
        'extension/share.html', 'extension/share.css', 'extension/share.js',
        'extension/selection.cjs', 'extension/secure-channel.mjs',
        'native/host.cjs', 'native/grant.cjs',
    )},
    **{f'{PLATFORM}/{name}': f'{PLATFORM}/{name}' for name in (
        'author-connector.cjs', 'author-mcp.cjs', 'author-openapi.cjs',
        'local-mcp-schema.cjs', 'local-mcp.cjs', 'read-contract.cjs', 'connection-reference.cjs',
        'declaration-data.cjs', 'declaration.cjs', 'declaration-changes.cjs', 'driver-catalog.cjs',
        'rest-read.schema.json', 'mcp-read.schema.json',
    )},
    **{f'examples/{name}.json': f'{EXAMPLES}/{name}.json' for name in (
        'ppm.browser', 'erp.browser', 'ppm.browser-plan', 'erp.browser-plan',
        'observatory.openapi.example', 'observatory.author.example', 'observatory.cases.example',
        'observations.tool.example', 'observations.author.example', 'observations.cases.example',
        'ppm.tools.example', 'ppm.managed.example',
        'observations.mcp.connector', 'ppm.connector', 'ppm.extended.connector', 'ppm.cases.example', 'ppm.extended.cases.example',
    )},
}

# Static CommonJS imports reachable from ajv/dist/2020 and its JSON metaschema.
# No dependency discovery by loading JS, following package hints or walking npm.
AJV = {
    '': '2020 core',
    'compile/': 'errors index names ref_error resolve rules util',
    'compile/codegen/': 'code index scope',
    'compile/validate/': 'applicability boolSchema dataType defaults index keyword subschema',
    'refs/json-schema-2020-12/': 'index',
    'runtime/': 'equal ucs2length uri validation_error',
    'vocabularies/': 'code draft2020 metadata next',
    'vocabularies/applicator/': (
        'additionalItems additionalProperties allOf anyOf contains dependencies dependentSchemas '
        'if index items items2020 not oneOf patternProperties prefixItems properties propertyNames thenElse'
    ),
    'vocabularies/core/': 'id index ref',
    'vocabularies/discriminator/': 'index types',
    'vocabularies/dynamic/': 'dynamicAnchor dynamicRef index recursiveAnchor recursiveRef',
    'vocabularies/format/': 'format index',
    'vocabularies/unevaluated/': 'index unevaluatedItems unevaluatedProperties',
    'vocabularies/validation/': (
        'const dependentRequired enum index limitContains limitItems limitLength limitNumber '
        'limitProperties multipleOf pattern required uniqueItems'
    ),
}

# npm's integrity covers a tarball. Pin the actual runtime subset separately.
# On upgrade review the file list and recompute sha256(sums(package_files)).
PACKAGES = {
    'ajv': ('8.20.0', 'da092c6637a02880b53edc7bb11959c3c8751a6c39c818d470cc1d1e68954e59', (
        'LICENSE', 'dist/refs/data.json', 'dist/refs/json-schema-2020-12/schema.json',
        *(f'dist/{folder}{name}.js' for folder, names in AJV.items() for name in names.split()),
        *(f'dist/refs/json-schema-2020-12/meta/{name}.json' for name in (
            'applicator', 'content', 'core', 'format-annotation', 'meta-data', 'unevaluated', 'validation',
        )),
    )),
    'fast-uri': ('3.1.9', '203ce8cfff8fa42a3bd897c9b735320c79aeb42d6706612f76216c1b24dcfee8',
                 ('LICENSE', 'index.js', 'lib/schemes.js', 'lib/utils.js')),
    'fast-deep-equal': ('3.1.3', '0eef42eea50cdacc7e083f90dcf38595d12e0da80eadd340a936c1203a6ed675',
                        ('LICENSE', 'index.js')),
    'json-schema-traverse': ('1.0.0', '0ae086c60627fd66672427fa4b4705843336148f019b2af70c5bc2eec8045933',
                             ('LICENSE', 'index.js')),
    'require-from-string': ('2.0.2', 'fc32376ef9c2d7b70b13374c3aed1adecbf0b861cda67d286a76ddfdb9f31e39',
                            ('license', 'index.js')),
}


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def sums(files):
    return ''.join(f'{sha256(data)}  {name}\n' for name, data in sorted(files.items())).encode('ascii')


class KitError(ValueError):
    """A fixed diagnostic safe to display without input paths or file contents."""


def regular_path(path):
    """Require a real parent directory without links, including Windows junctions."""
    path = path.absolute()
    if '..' in path.parts or path.parent.resolve(strict=True) != path.parent:
        raise KitError('Invalid directory')
    return path


def read(path):
    path = regular_path(path)
    before = path.lstat()
    if not stat.S_ISREG(before.st_mode) or before.st_nlink != 1 or not 0 < before.st_size <= MAX_FILE_BYTES:
        raise KitError('Invalid source file')

    def open_file(filename, flags):
        return os.open(filename, flags | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_NONBLOCK', 0))

    with open(path, 'rb', opener=open_file) as stream:
        opened = os.fstat(stream.fileno())
        if not os.path.samestat(before, opened):
            raise KitError('Source file replaced')
        data = stream.read(before.st_size + 1)
        after = os.fstat(stream.fileno())
        current = path.lstat()
    if not os.path.samestat(before, current) or not os.path.samestat(opened, after):
        raise KitError('Source file replaced')
    # On Windows, lstat can report creation time as ctime while fstat reports
    # change time. Compare each timestamp with the same API across the read.
    if (before.st_ctime_ns != current.st_ctime_ns or opened.st_ctime_ns != after.st_ctime_ns
            or any(info.st_nlink != 1 or info.st_size != len(data) or info.st_mtime_ns != before.st_mtime_ns
                   for info in (before, opened, after, current))):
        raise KitError('Source file changed')
    return data


def package(**metadata):
    # No lifecycle scripts, development dependencies, exports or installation paths.
    return (json.dumps(dict(metadata, private=True, type='commonjs'), sort_keys=True) + '\n').encode('ascii')


def dependencies(root):
    lock = json.loads(read(root / 'client/package-lock.json'))['packages']
    files = {}
    for name, (version, digest, paths) in PACKAGES.items():
        location = f'{MODULES}/{name}'
        installed = json.loads(read(root / location / 'package.json'))
        if (installed['name'] != name or installed['version'] != version
                or lock[f'node_modules/{name}']['version'] != version):
            raise KitError('Unexpected dependency version')
        subset = {p: read(root / location / p) for p in paths}
        if sha256(sums(subset)) != digest:
            raise KitError('Unexpected runtime files')
        files[f'{location}/package.json'] = package(name=name, version=version)
        files.update({f'{location}/{p}': data for p, data in subset.items()})
    return files


def build(destination, root=ROOT):
    target = regular_path(destination)
    if target.suffix.lower() != '.zip':
        raise KitError('A new ZIP path is required')
    files = {name: read(root / src) for name, src in SOURCES.items()}
    files.update(dependencies(root))
    files['connector.cjs'] = b"require('./tools/contracts/connector-read/kit.cjs').main(process.argv.slice(2));\n"
    files['package.json'] = package()
    files['SHA256SUMS'] = sums(files)

    # Fixed timestamps, mode, order and stored bytes make the archive independent
    # of mtimes, the checkout location and the installed compression library.
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, 'w') as archive:
        for name, data in sorted(files.items()):
            info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            archive.writestr(info, data)
    payload = buffer.getvalue()
    # Publish a complete archive exclusively. If another builder wins, keep
    # its destination untouched and remove only our own temporary file.
    stream = tempfile.NamedTemporaryFile(dir=target.parent, delete=False)
    try:
        with stream:
            stream.write(payload)
            stream.flush()
            os.fsync(stream.fileno())
        os.link(stream.name, target)
    finally:
        Path(stream.name).unlink()
    return sha256(payload)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path, help='new .zip path in an existing directory')
    args = parser.parse_args()
    try:
        print(build(args.output))
    except KitError as exc:
        parser.error(str(exc))
    except OSError as exc:
        parser.error(f'File operation failed (errno {exc.errno}).')
    except (KeyError, ValueError, TypeError, RuntimeError):
        parser.error('Check the reviewed sources, locked desktop dependencies and fresh ZIP destination.')


if __name__ == '__main__':
    main()
