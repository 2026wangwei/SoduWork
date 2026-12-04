import 'cloud_conversation_request.dart';
import 'plugin_presentation.dart';
import 'soduwork_api.dart';

List<Map<String, dynamic>> _rows(dynamic value) => value is List
    ? value
          .whereType<Map>()
          .map((row) => Map<String, dynamic>.from(row))
          .toList()
    : [];

/// Older PCs omit navigation slots from their summaries. Inspect only ambiguous
/// interactive entries and retain no draft content in the catalog.
Future<List<Map<String, dynamic>>> desktopPluginRows(
  SoduWorkApi api,
  String target,
  Map<String, dynamic> catalog,
  void Function() check, {
  void Function()? onUnclassified,
}) async {
  final plugins = <Map<String, dynamic>>[];
  final seen = <String>{};
  for (final row in _rows(catalog['plugins'])) {
    final id = row['pluginId'];
    if (isWorkspaceApplication(row) || (id is String && !seen.add(id))) {
      continue;
    }
    final capabilities = row['capabilities'];
    if (row['workspaceApplication'] == null &&
        row['ui'] == null &&
        capabilities is Map &&
        capabilities['interactiveUi'] == true) {
      check();
      try {
        final detail = await api.desktopCapabilityRequest(
          target,
          'plugin.get',
          {'pluginId': id},
          mobileRequestId(),
        );
        check();
        final plugin = detail['plugin'];
        if (plugin is! Map ||
            plugin['pluginId'] != id ||
            plugin['checksum'] != row['checksum'] ||
            plugin['localDraft'] is! Map) {
          throw const ApiFailure('插件版本已变化，请刷新目录后重试。');
        }
        final draft = Map<String, dynamic>.from(plugin['localDraft'] as Map);
        if (isWorkspaceApplication(draft)) continue;
      } catch (_) {
        check();
        if (onUnclassified == null) rethrow;
        onUnclassified();
        continue;
      }
    }
    plugins.add(row);
  }
  return plugins;
}

/// Use account-owned publication receipts to group a published local copy.
/// Identical display names or keys alone do not identify the same plugin.
List<Map<String, dynamic>> managedEnterprisePlugins(
  List<Map<String, dynamic>> local,
  Map<String, dynamic> directory,
) {
  final receipts = _rows(directory['submissions']);
  final seen = local.map((row) => row['pluginId']).toSet();
  return _rows(directory['items']).where((row) {
    final id = row['pluginId'];
    final permissions = row['permissions'];
    if (id is! String ||
        id.isEmpty ||
        row['personal'] == true ||
        isWorkspaceApplication(row) ||
        !(row['installed'] == true ||
            (permissions is Map && permissions['canEdit'] == true)) ||
        !seen.add(id)) {
      return false;
    }
    final key = row['key'];
    if (key is! String || key.isEmpty || row['scope'] != 'organization') {
      return true;
    }
    final matching = local.where((item) => item['key'] == key);
    if (matching.length != 1 || matching.single['builtIn'] == true) return true;
    final own = receipts.where(
      (item) => item['scope'] == 'organization' && item['key'] == key,
    );
    final qualified = row['qualifiedKey'];
    return !(qualified is String &&
        RegExp(r'^org:[^/]+/[^/]+$').hasMatch(qualified) &&
        qualified.endsWith('/$key') &&
        own.isNotEmpty &&
        own.every(
          (receipt) =>
              receipt['pluginId'] == id && receipt['qualifiedKey'] == qualified,
        ));
  }).toList();
}
