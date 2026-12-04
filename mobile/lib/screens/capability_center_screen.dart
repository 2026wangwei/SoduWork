import '../core/desktop_plugin_use.dart';
import '../ui/compact_filter_tabs.dart';
import '../core/plugin_improvement.dart';
import 'package:flutter/material.dart';
import '../ui/mobile_display_preferences.dart';
import 'connector_catalog_screen.dart';
import 'plugin_catalog_screen.dart';
import 'skill_catalog_screen.dart';
import 'desktop_capabilities_screen.dart';

class CapabilityCenterScreen extends StatelessWidget {
  final ValueChanged<DesktopPluginUse>? onUse;
  final VoidCallback? onConversationCreate;
  final ValueChanged<PluginImprovement>? onImprove;
  const CapabilityCenterScreen({
    super.key,
    this.onConversationCreate,
    this.onImprove,
    this.onUse,
  });
  @override
  Widget build(BuildContext context) => DesktopCapabilitiesScreen(
    onConversationCreate: onConversationCreate,
    onImprove: onImprove,
    onUse: onUse,
    onEnterprise: () async {
      final create = await Navigator.of(context).push<bool>(
        MaterialPageRoute(
          builder: (_) =>
              _EnterpriseDirectory(canCreate: onConversationCreate != null),
        ),
      );
      if (create == true && context.mounted) onConversationCreate?.call();
    },
  );
}

class _EnterpriseDirectory extends StatefulWidget {
  const _EnterpriseDirectory({required this.canCreate});
  final bool canCreate;
  @override
  State<_EnterpriseDirectory> createState() => _EnterpriseDirectoryState();
}

class _EnterpriseDirectoryState extends State<_EnterpriseDirectory> {
  int _tab = 0;
  final Set<int> _visited = {0};

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: Text(mobileText(context, '企业目录'))),
    body: SafeArea(
      top: false,
      child: Column(
        children: [
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16),
            child: CompactFilterTabs<int>(
              options: [
                for (final entry in const [
                  (0, '插件'),
                  (1, '连接器'),
                  (2, '技能'),
                  (3, '市场'),
                ])
                  (entry.$1, mobileText(context, entry.$2)),
              ],
              selected: _tab,
              onSelected: (value) => setState(() {
                _tab = value;
                _visited.add(value);
              }),
            ),
          ),
          Expanded(
            child: IndexedStack(
              index: _tab,
              children: [
                PluginCatalogScreen(
                  key: const ValueKey('plugins'),
                  onConversationCreate: widget.canCreate
                      ? () => Navigator.of(context).pop(true)
                      : null,
                ),
                if (_visited.contains(1))
                  const ConnectorCatalogScreen()
                else
                  const SizedBox.shrink(),
                if (_visited.contains(2))
                  const SkillCatalogScreen()
                else
                  const SizedBox.shrink(),
                if (_visited.contains(3))
                  const PluginCatalogScreen(
                    key: ValueKey('market'),
                    marketOnly: true,
                  )
                else
                  const SizedBox.shrink(),
              ],
            ),
          ),
        ],
      ),
    ),
  );
}
