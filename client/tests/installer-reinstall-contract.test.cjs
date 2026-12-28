'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
test('updates stage immutable payloads without invoking an old uninstaller or deleting live files', () => {
  const s = read('build/install-versioned.nsh');
  assert.doesNotMatch(s, /!insertmacro (uninstallOldVersion|handleUninstallResult|_soduworkStopAll)/);
  assert.doesNotMatch(s, /Delete "\$appExe"|RMDir \/r "\$INSTDIR"/);
  assert.match(s, /!insertmacro soduworkReplaceLauncher/);
  assert.doesNotMatch(s, /kernel32::ReplaceFileW/);
  assert.match(read('build/installer.nsh'), /MoveFileExW.*i 9/);
  assert.match(s, /SoduWork\.previous\.exe/);
  assert.match(s, /MoveFileExW.*soduwork-active.*i 9/);
  assert.ok(s.indexOf('.soduwork-verify.cjs') < s.indexOf('w "$soduWorkRoot\\.soduwork-active", i 9'));
});
test('legacy /S updates preserve existing links; manual installs still use the standard wizard', () => {
  assert.match(read('build/install-versioned.nsh'), /\$\{Silent\}[\s\S]*keepShortcuts "true"/);
  assert.match(read('scripts/prepare-installer.cjs'), /NSIS transaction hooks changed/);
  assert.doesNotMatch(read('build/installer.nsh'), /taskkill|RMDir|DeleteReg/);
});

test('enabled desktop/start-menu shortcuts use the exact upstream global', () => {
  const source = read('build/install-versioned.nsh');
  assert.match(source, /Var \/GLOBAL keepShortcuts/);
  assert.match(source, /!insertmacro addStartMenuLink \$keepShortcuts/);
  assert.match(source, /!insertmacro addDesktopLink \$keepShortcuts/);
});
// Exercise the same transaction reset that runs under the exclusive lock,
// before registry checks or context writes can delay the first fresh snapshot.
function progressReset() {
  const reset = read('build/install-versioned.nsh').match(/StrCpy \$soduworkLock \$0\s+([\s\S]*?)!insertmacro soduworkDetectPreviousInstall/);
  assert.ok(reset, 'reset progress immediately after taking the installation lock');
  return reset[1];
}
test('installer phases publish atomically and discard stale transaction state', () => {
  const hook = read('build/installer.nsh');
  const install = read('build/install-versioned.nsh');
  const phase = hook.match(/!macro soduworkPhase phase[\s\S]*?!macroend/);
  assert.ok(phase, 'phase writer must remain a dedicated macro');
  assert.match(phase[0], /\.soduwork-update-phase\.next/);
  assert.match(phase[0], /!insertmacro soduworkMoveLauncher/);
  assert.match(phase[0], /phase-write-failed phase=\$\{phase\}/);
  assert.doesNotMatch(install, /!insertmacro soduWorkProgress 100\b/);
  assert.match(phase[0], /!if "\$\{phase\}" == "committed"\s+\$\{Else\}[\s\S]*?!insertmacro soduWorkProgress 100 0 0/);
  const reset = progressReset();
  assert.match(reset, /Delete "\$soduWorkRoot\\\.soduwork-update-phase"/);
  assert.match(reset, /Delete "\$soduWorkRoot\\\.soduwork-update-phase\.next"/);
  assert.match(reset, /Delete "\$soduWorkRoot\\\.soduwork-update-progress"/);
  assert.match(reset, /Delete "\$soduWorkRoot\\\.soduwork-update-progress\.next"/);
});
test('blocked phase publication leaves progress at 99 until the next successful commit',
  { skip: process.platform !== 'win32' }, async t => {
    const { spawnSync } = require('node:child_process');
    const { getMakeNsisPath } = require('app-builder-lib/out/toolsets/windows');
    const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'soduwork-phase-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
    const compiler = await getMakeNsisPath();
    const exe = path.join(dir, 'phase.exe'), script = path.join(dir, 'phase.nsi');
    const hook = path.resolve(__dirname, '../build/installer.nsh');
    fs.writeFileSync(script, `Unicode true
RequestExecutionLevel user
SilentInstall silent
OutFile "${exe}"
!include "LogicLib.nsh"
!define VERSION "test"
!include "${hook}"
Var soduWorkRoot
Var soduWorkStartedAt
Section
StrCpy $soduWorkRoot "$EXEDIR"
StrCpy $soduWorkStartedAt 0
!insertmacro soduworkPhase "committed"
${progressReset()}
CopyFiles /SILENT "$EXEDIR\\.soduwork-update-progress" "$EXEDIR\\reset.txt"
!insertmacro soduworkPhase "activating"
!insertmacro soduWorkProgress 99 0 0
CreateDirectory "$EXEDIR\\.soduwork-update-phase.next"
!insertmacro soduworkPhase "committed"
CopyFiles /SILENT "$EXEDIR\\.soduwork-update-progress" "$EXEDIR\\blocked.txt"
RMDir "$EXEDIR\\.soduwork-update-phase.next"
!insertmacro soduworkPhase "committed"
SectionEnd
`);
    const compiled = spawnSync(compiler.path, ['/V2', '/INPUTCHARSET', 'UTF8', script],
      { env: { ...process.env, ...compiler.env }, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    assert.equal(compiled.status, 0, compiled.stdout + compiled.stderr);
    const result = spawnSync(exe, [], { windowsHide: true, timeout: 30000 });
    assert.equal(result.status, 0, result.error?.message);
    const snapshot = name => fs.readFileSync(path.join(dir, name), 'ascii');
    assert.equal(snapshot('reset.txt'), '0|0|0');
    assert.equal(snapshot('blocked.txt'), '99|0|0');
    assert.equal(snapshot('.soduwork-update-phase'), 'committed');
    assert.equal(snapshot('.soduwork-update-progress'), '100|0|0');
  });
test('stable launcher waits for the installer and can recover the original layout', () => {
  const s = read('build/launcher.nsi');
  assert.match(s, /CreateFileW/);
  assert.match(s, /SetErrorLevel 0\s+Quit/);
  assert.match(s, /\$1 == 32/);
  assert.match(s, /SoduWork\.previous\.exe/);
  // The distribution's executable name is also used for isolated fixtures.
  assert.match(s, /soduwork-versions\\\$target\\\$exeName/);
  assert.match(s, /StrCpy \$exeName "\$\{SODUWORK_EXECUTABLE_NAME\}"/);
});

test('ordinary and UAC inner installs execute the same transaction with upstream uninstaller', () => {
  const hook = read('build/installer.nsh');
  const section = read('build/installSection.nsh');
  assert.match(hook, /!macro customHeader[\s\S]*!cd/);
  assert.match(section, /!include.*install-versioned\.nsh/);
  assert.doesNotMatch(section, /UAC_IsInnerInstance|uninstallOldVersion/);
  assert.equal(JSON.parse(read('package.json')).build.nsis.script, undefined);
});

test('installation identity is created once before activation and revoked on explicit uninstall', () => {
  const install = read('build/install-versioned.nsh');
  const uninstall = read('build/file-open.nsh');
  assert.match(install, /\$\{IfNot\} \$\{FileExists\} "\$soduWorkRoot\\\.soduwork-install-id"\s+System::Call 'ole32::CoCreateGuid/);
  assert.ok(install.indexOf('StrCpy $soduworkInstallOrigin "inherited"') < install.indexOf('!insertmacro soduworkReplaceLauncher'));
  assert.match(install, /FileWrite \$0 "\$1\$\\n\$soduworkInstallOrigin"/);
  assert.ok(install.indexOf('install-id-write-failed') < install.indexOf('pointer-switch-failed'));
  assert.match(uninstall, /\$\{IfNot\} \$\{isUpdated\}\s+Delete "\$INSTDIR\\\.soduwork-install-id"\s+\$\{EndIf\}/);
});
