import 'package:flutter/material.dart';
import '../ui/capability_widgets.dart';
import '../ui/mobile_display_preferences.dart';

class CloudEnvironmentSettings extends StatefulWidget {
  const CloudEnvironmentSettings({super.key, required this.scrollController});
  final ScrollController scrollController;

  @override
  State<CloudEnvironmentSettings> createState() => _EnvironmentSettingsState();
}

class _EnvironmentSettingsState
    extends CapabilityState<CloudEnvironmentSettings> {
  List<Map<String, dynamic>>? _environments;
  bool _canManage = false;

  @override
  void initialize() => _refresh();

  Future<void> _refresh() => perform((api) async {
    final catalog = await api.cloudEnvironments();
    if (!current) return;
    final permissions = catalog['permissions'];
    setState(() {
      _canManage = permissions is Map && permissions['canManage'] == true;
      _environments = capabilityRows(catalog['environments']);
    });
  });

  bool _canChange(Map<String, dynamic> row) =>
      _canManage &&
      row['canManage'] == true &&
      row['ownerUserId'] is String &&
      row['ownerUserId'] == owner!.enrollment?.ownerUserId &&
      (row['ownerUserId'] as String).isNotEmpty &&
      (row['managementState'] ?? '') == '' &&
      (row['mode'] == 'accepting' || row['mode'] == 'draining');

  Future<void> _setAccepting(Map<String, dynamic> row, bool accepting) async {
    if (!current || busy || !_canChange(row)) return;
    await perform((api) async {
      final updated = await api.setCloudEnvironmentAccepting(
        row['id'] as String,
        accepting: accepting,
      );
      if (!current) return;
      setState(() {
        _environments = [
          for (final item in _environments!)
            if (item['id'] == updated['id']) updated else item,
        ];
      });
    });
  }

  @override
  Widget build(BuildContext context) {
    if (invalidated) return identityNotice;
    return Material(
      type: MaterialType.transparency,
      child: ListView(
        controller: widget.scrollController,
        padding: const EdgeInsets.fromLTRB(16, 0, 16, 24),
        children: [
          Align(
            alignment: AlignmentDirectional.centerEnd,
            child: IconButton(
              tooltip: mobileText(context, '刷新'),
              onPressed: busy ? null : _refresh,
              icon: const Icon(Icons.refresh_outlined),
            ),
          ),
          ...feedback,
          if (_environments?.isEmpty == true && error.isEmpty)
            text('当前账号尚未连接个人云端环境，请先在电脑端配置。'),
          for (final row
              in _environments ?? const <Map<String, dynamic>>[]) ...[
            ListTile(
              contentPadding: EdgeInsets.zero,
              leading: const Icon(Icons.cloud_outlined),
              title: Text(
                row['name']?.toString() ?? mobileText(context, '云端环境'),
              ),
              subtitle: Text(
                mobileText(context, row['statusText']?.toString() ?? ''),
              ),
            ),
            if (row['id'] is String && _canChange(row))
              SwitchListTile.adaptive(
                contentPadding: EdgeInsets.zero,
                title: text('接收新会话'),
                subtitle: text('暂停后，已开始的会话可以继续。'),
                value: row['mode'] == 'accepting',
                onChanged: busy ? null : (value) => _setAccepting(row, value),
              ),
          ],
        ],
      ),
    );
  }
}
