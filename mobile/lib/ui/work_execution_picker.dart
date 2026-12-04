import 'mobile_display_preferences.dart';
import '../core/execution_target.dart';
import 'package:flutter/cupertino.dart';
import 'package:flutter/material.dart';
import '../state/mobile_scope.dart';
import 'mobile_sheet.dart';
import 'mobile_sheet_pages.dart';
import 'mobile_theme.dart';

class WorkExecutionChoice {
  final String id, label, runnerId, runnerKind;
  final bool modelPick;
  const WorkExecutionChoice(
    this.id,
    this.label, {
    this.runnerId = '',
    this.runnerKind = 'cloud',
    this.modelPick = true,
  });
}

Future<WorkExecutionChoice?> showWorkExecutionPicker(
  BuildContext context, {
  String selectedAgent = '',
  String selectedRunnerId = '',
  bool locked = false,
}) {
  final nested = MobileSheetPages.maybeOf(context) != null;
  final presentationNavigator = Navigator.of(context);
  return showMobileSheet<WorkExecutionChoice>(
    context,
    title: '执行设置',
    initialSize: .76,
    builder: (context, scroll) => _ExecutionOptions(
      scroll: scroll,
      selected: selectedAgent,
      selectedRunnerId: selectedRunnerId,
      locked: locked,
      onSelected: (choice) =>
          (nested ? Navigator.of(context) : presentationNavigator).pop(choice),
    ),
  );
}

class _ExecutionOptions extends StatefulWidget {
  final ScrollController scroll;
  final String selected, selectedRunnerId;
  final bool locked;
  final ValueChanged<WorkExecutionChoice> onSelected;
  const _ExecutionOptions({
    required this.scroll,
    required this.selected,
    required this.selectedRunnerId,
    required this.locked,
    required this.onSelected,
  });
  @override
  State<_ExecutionOptions> createState() => _ExecutionOptionsState();
}

class _ExecutionOptionsState extends State<_ExecutionOptions> {
  List<Map<String, dynamic>> _targets = [];
  String _error = '';
  bool _loading = true;
  int? _identity;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final identity = MobileScope.of(context).identityRevision;
    if (_identity == null) {
      _identity = identity;
      _load();
    } else if (_identity != identity) {
      _targets = [];
      _loading = false;
      _error = '账号已切换，请关闭后重新打开。';
    }
  }

  Future<void> _load() async {
    final state = MobileScope.read(context), identity = _identity;
    if (state.identityRevision != identity) return;
    setState(() {
      _loading = true;
      _error = '';
    });
    try {
      final result = await state.cloudConversationTargets();
      if (!mounted || state.identityRevision != identity) return;
      final seen = <String>{};
      setState(() {
        _loading = false;
        _targets = (result['targets'] as List? ?? const [])
            .whereType<Map>()
            .map(normalizeExecutionTarget)
            .where(isUsableExecutionTarget)
            .where(
              (row) => seen.add('${row['runnerId'] ?? ''}:${row['agentId']}'),
            )
            .toList();
      });
    } catch (_) {
      if (!mounted || state.identityRevision != identity) return;
      setState(() {
        _loading = false;
        _error = '暂时无法读取执行底座，请重试。';
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = context.soduWorkTheme;
    return Material(
      type: MaterialType.transparency,
      child: ListView(
        controller: widget.scroll,
        padding: const EdgeInsets.fromLTRB(20, 4, 20, 28),
        children: [
          Text(
            mobileText(context, '执行底座'),
            style: TextStyle(
              fontSize: 18,
              fontWeight: FontWeight.w600,
              color: theme.ink,
            ),
          ),
          const SizedBox(height: 6),
          Text(
            widget.locked
                ? mobileText(context, '当前会话沿用开始时的底座，切换请新建对话。')
                : mobileText(context, '选择实际执行工作的 Agent，模型与底座分别设置。'),
            style: TextStyle(fontSize: 13, height: 1.5, color: theme.inkMuted),
          ),
          if (_loading)
            const Padding(
              padding: EdgeInsets.all(24),
              child: Center(child: CircularProgressIndicator()),
            ),
          if (_error.isNotEmpty) ...[
            Text(
              mobileText(context, _error),
              style: TextStyle(color: theme.inkSecondary),
            ),
            TextButton(
              onPressed: _load,
              child: Text(mobileText(context, '重试')),
            ),
          ],
          if (!_loading && _error.isEmpty && _targets.isEmpty)
            Padding(
              padding: EdgeInsets.symmetric(vertical: 18),
              child: Text(
                mobileText(
                  context,
                  '还没有可用的个人云执行环境。请在 PC「云端环境」配置并检查连接，完成后在手机刷新。',
                ),
              ),
            ),
          for (final target in _targets)
            ListTile(
              contentPadding: EdgeInsets.zero,
              leading: Icon(CupertinoIcons.command, color: theme.ink, size: 23),
              title: Text(
                '${isWorkComputerExecutionTarget(target) ? '本人在线 PC' : '云端执行机'} · ${(target['cliName'] ?? target['agentId']).toString()}',
              ),
              subtitle: Text(
                (target['runnerName'] ?? target['machineLabel'] ?? '')
                    .toString(),
                style: TextStyle(
                  color: theme.inkMuted,
                  fontSize: 12,
                  height: 1.5,
                ),
              ),
              trailing:
                  widget.selected == target['agentId'] &&
                      (widget.selectedRunnerId.isEmpty ||
                          widget.selectedRunnerId == target['runnerId'])
                  ? Icon(CupertinoIcons.check_mark, color: theme.ink, size: 20)
                  : null,
              enabled: !widget.locked,
              onTap: widget.locked
                  ? null
                  : () => widget.onSelected(
                      WorkExecutionChoice(
                        target['agentId'] as String,
                        (target['cliName'] ?? target['agentId']).toString(),
                        runnerId: (target['runnerId'] ?? '').toString(),
                        runnerKind: executionTargetKind(target),
                        modelPick: target['modelPick'] == true,
                      ),
                    ),
            ),
        ],
      ),
    );
  }
}
