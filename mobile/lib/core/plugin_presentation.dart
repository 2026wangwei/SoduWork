/// Match the PC catalog boundary, including legacy navigation applications.
bool isWorkspaceApplication(Map<String, dynamic> item) {
  if (item['workspaceApplication'] == true || item['template'] == 'app') {
    return true;
  }
  final ui = item['ui'];
  if (ui is! Map) return false;
  final contributions = ui['contributions'];
  return contributions is List &&
      contributions.whereType<Map>().any(
        (row) => row['slot'] == 'workspace.navigation',
      );
}

enum PluginOrigin {
  builtin('内置插件'),
  personal('个人插件'),
  organization('企业插件'),
  platform('平台插件');

  const PluginOrigin(this.label);
  final String label;
}

PluginOrigin? pluginOrigin(Map<String, dynamic> item) {
  if (item['builtIn'] == true) return PluginOrigin.builtin;
  if (item['personal'] == true) return PluginOrigin.personal;
  if (item['scope'] == 'organization') return PluginOrigin.organization;
  if (item['scope'] == 'platform') return PluginOrigin.platform;
  if (item['sourceKind'] == 'personal' ||
      (item['pluginId'] ?? '').toString().startsWith('local:')) {
    return PluginOrigin.personal;
  }
  return null;
}

bool matchesPluginQuery(Map<String, dynamic> item, String query) {
  final words = query.trim().toLowerCase();
  final origin = pluginOrigin(item);
  return words.isEmpty ||
      [
        item['name'],
        item['description'],
        item['version'],
        item['source'],
        origin?.label,
        origin?.name,
        if (origin == PluginOrigin.organization) 'enterprise',
        if (origin == PluginOrigin.builtin) 'built-in',
      ].whereType<String>().join(' ').toLowerCase().contains(words);
}

bool canManagePluginInstallation(Map<String, dynamic> row) {
  final permissions = row['permissions'];
  final policy = row['marketPolicy'];
  return row['installed'] == true ||
      (permissions is Map &&
          permissions['canUse'] == true &&
          (policy is! Map || policy['installation'] != 'not_available'));
}
