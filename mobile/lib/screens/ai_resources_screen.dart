import '../ui/mobile_outline_icon.dart';
import '../ui/mobile_display_preferences.dart';
import '../ui/mobile_sheet.dart';
import '../ui/mobile_theme.dart';
import 'package:flutter/material.dart';

import '../core/model_probe.dart';
import '../core/soduwork_api.dart';
import '../state/mobile_scope.dart';
import '../state/mobile_state.dart';
import '../ui/work_widgets.dart';

class AiResourcesScreen extends StatefulWidget {
  const AiResourcesScreen({super.key});

  @override
  State<AiResourcesScreen> createState() => _AiResourcesScreenState();
}

class _AiResourcesScreenState extends State<AiResourcesScreen> {
  MobileState? _state;
  int _identity = -1;
  int _request = 0;
  bool _loading = true;
  bool _testing = false;
  List<Map<String, dynamic>> _models = const [];
  String _selected = '';
  String _modelError = '';
  String _probeError = '';
  ModelProbeResult? _result;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final state = MobileScope.of(context);
    if (_state != state || _identity != state.identityRevision) {
      _state = state;
      _identity = state.identityRevision;
      _request++;
      _models = const [];
      _selected = '';
      _modelError = _probeError = '';
      _result = null;
      _loading = true;
      _testing = false;
      _load();
    }
  }

  bool _current(MobileState state, int identity) =>
      mounted && _state == state && state.identityRevision == identity;

  Future<void> _load() async {
    final state = _state!;
    final identity = _identity;
    final request = ++_request;
    try {
      final data = await state.api.modelResourceCatalog();
      if (!_current(state, identity) || request != _request) return;
      final rows = _rows(data['modelOptions']);
      final seen = <String>{};
      final options = rows
          .where(
            (row) =>
                _text(row['name']).isNotEmpty && seen.add(_text(row['name'])),
          )
          .toList();
      for (final name in [data['defaultModel'], ..._list(data['models'])]) {
        if (_text(name).isNotEmpty && seen.add(_text(name))) {
          options.add({'name': _text(name), 'label': _text(name)});
        }
      }
      setState(() {
        _models = options;
        _modelError = '';
        if (_selected.isEmpty && options.isNotEmpty) {
          final preferred = _text(data['defaultModel']);
          _selected = seen.contains(preferred)
              ? preferred
              : _text(options.first['name']);
        }
      });
    } on ApiFailure catch (error) {
      if (_current(state, identity) && request == _request) {
        setState(() => _modelError = error.message);
      }
    }
    if (_current(state, identity) && request == _request) {
      setState(() => _loading = false);
    }
  }

  Future<void> _refresh() async {
    setState(() => _loading = true);
    await _load();
  }

  Future<void> _testModel() async {
    if (_testing || _loading) return;
    final state = _state!;
    final identity = _identity;
    setState(() {
      _testing = true;
      _probeError = '';
      _result = null;
    });
    try {
      final result = await ModelProbe(
        state.api,
      ).run(_selected, isCurrent: () => _current(state, identity));
      if (_current(state, identity)) setState(() => _result = result);
    } on ApiFailure catch (error) {
      if (_current(state, identity)) {
        setState(() => _probeError = error.message);
      }
    } finally {
      if (_current(state, identity)) setState(() => _testing = false);
    }
  }

  Widget _modelCard(Map<String, dynamic> model) {
    final theme = context.soduWorkTheme;
    final colors = Theme.of(context).colorScheme;
    final selected = _selected == _text(model['name']);
    final enabled = !_testing && !_loading;
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Material(
        color: theme.surface,
        clipBehavior: Clip.antiAlias,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(16),
          side: BorderSide(color: theme.line, width: .7),
        ),
        child: ListTile(
          contentPadding: const EdgeInsets.symmetric(
            horizontal: 12,
            vertical: 4,
          ),
          minLeadingWidth: 40,
          horizontalTitleGap: 12,
          leading: Container(
            width: 40,
            height: 40,
            decoration: BoxDecoration(
              color: selected && enabled
                  ? colors.primaryContainer
                  : theme.surfaceMuted,
              borderRadius: BorderRadius.circular(11),
            ),
            child: Icon(
              selected ? Icons.radio_button_checked : Icons.radio_button_off,
              size: 21,
              color: !enabled
                  ? Theme.of(context).disabledColor
                  : selected
                  ? colors.onPrimaryContainer
                  : theme.inkSecondary,
            ),
          ),
          title: Text(
            _text(model['label']).isEmpty
                ? _text(model['name'])
                : _text(model['label']),
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            style: const TextStyle(
              fontSize: 15,
              fontWeight: FontWeight.w600,
              height: 1.35,
            ),
          ),
          subtitle: Padding(
            padding: const EdgeInsets.only(top: 3),
            child: Text(
              [
                _text(model['name']),
                _text(model['providerName']),
              ].where((value) => value.isNotEmpty).toSet().join(' · '),
              style: TextStyle(
                fontSize: 12,
                height: 1.45,
                color: enabled
                    ? theme.inkMuted
                    : Theme.of(context).disabledColor,
              ),
            ),
          ),
          selected: selected,
          selectedColor: colors.onPrimaryContainer,
          enabled: enabled,
          onTap: () => setState(() {
            _selected = _text(model['name']);
            _probeError = '';
            _result = null;
          }),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final valid = _models.any((row) => _text(row['name']) == _selected);
    return Scaffold(
      appBar: MobileSheetScope.maybeOf(context) != null
          ? null
          : AppBar(
              title: Text(mobileText(context, '我的模型')),
              actions: [
                IconButton(
                  tooltip: mobileText(context, '刷新资源'),
                  onPressed: _loading || _testing ? null : _refresh,
                  icon: const MobileOutlineIcon(Icons.refresh_rounded),
                ),
              ],
            ),
      body: RefreshIndicator(
        onRefresh: _testing ? () async {} : _refresh,
        child: ListView(
          controller: MobileSheetScope.maybeOf(context)?.scrollController,
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
          children: [
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 4),
              child: Text(
                mobileText(context, '当前账号已授权的模型，实际可用性以所选电脑为准。'),
                style: TextStyle(
                  fontSize: 12,
                  height: 1.5,
                  color: context.soduWorkTheme.inkMuted,
                ),
              ),
            ),
            if (_loading) ...[
              const SizedBox(height: 16),
              const LinearProgressIndicator(),
            ],
            const SizedBox(height: 8),
            if (_modelError.isNotEmpty) _message(_modelError, error: true),
            if (!_loading && _models.isEmpty && _modelError.isEmpty)
              _message('当前账号还没有可用模型。请联系团队管理员分配企业模型，或在电脑端配置个人模型。'),
            if (_selected.isNotEmpty && !valid && !_loading)
              _message('之前选择的模型已不可用，请重新选择。', error: true),
            for (final model in _models) _modelCard(model),
            if (_models.isNotEmpty) ...[
              const SizedBox(height: 4),
              FilledButton.icon(
                onPressed: valid && !_loading && !_testing ? _testModel : null,
                icon: _testing
                    ? const SizedBox(
                        width: 16,
                        height: 16,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : const MobileOutlineIcon(Icons.network_check_rounded),
                label: Text(
                  _testing
                      ? mobileText(context, '正在检查…')
                      : mobileText(context, '测试所选模型连接'),
                ),
              ),
              const SizedBox(height: 6),
              Text(
                mobileText(context, '点击后发送一条简短测试消息，可能产生少量模型用量。不会执行电脑操作。'),
                style: TextStyle(
                  fontSize: 12,
                  height: 1.5,
                  color: context.soduWorkTheme.inkMuted,
                ),
              ),
            ],
            if (_probeError.isNotEmpty) _message(_probeError, error: true),
            if (_result != null)
              _message(
                '连接正常 · ${(_result!.elapsed.inMilliseconds / 1000).toStringAsFixed(1)} 秒\n已收到模型回复。完整工作执行还需可用执行环境。',
              ),
            if (_modelError.isNotEmpty)
              TextButton.icon(
                onPressed: _loading || _testing ? null : _refresh,
                icon: const MobileOutlineIcon(Icons.refresh),
                label: Text(mobileText(context, '重新加载')),
              ),
          ],
        ),
      ),
    );
  }

  Widget _message(String text, {bool error = false}) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 8),
    child: WorkSurface(
      padding: const EdgeInsets.all(12),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.only(top: 2),
            child: MobileOutlineIcon(
              error ? Icons.error_outline_rounded : Icons.info_outline_rounded,
              size: 18,
              color: error
                  ? Theme.of(context).colorScheme.error
                  : context.soduWorkTheme.inkMuted,
            ),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              text,
              style: TextStyle(
                fontSize: 13,
                height: 1.5,
                color: error
                    ? Theme.of(context).colorScheme.error
                    : context.soduWorkTheme.inkSecondary,
              ),
            ),
          ),
        ],
      ),
    ),
  );
}

String _text(dynamic value) => value is String ? value.trim() : '';
List<dynamic> _list(dynamic value) => value is List ? value : const [];
List<Map<String, dynamic>> _rows(dynamic value) => _list(value)
    .whereType<Map>()
    .map((row) => row.map((key, value) => MapEntry(key.toString(), value)))
    .toList();
