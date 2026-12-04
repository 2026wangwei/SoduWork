import 'package:soduwork_mobile/core/desktop_plugin_catalog.dart';
import 'package:soduwork_mobile/core/device_store.dart';
import 'package:soduwork_mobile/core/soduwork_api.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:soduwork_mobile/core/plugin_presentation.dart';

class LegacyCatalogApi extends SoduWorkApi {
  LegacyCatalogApi()
    : super(
        store: DeviceStore(),
        endpoint: const EndpointSettings(
          environment: SoduWorkEnvironment.development,
          baseUrl: 'https://fixture.invalid',
        ),
      );
  final detailIds = <String>[];
  @override
  Future<Map<String, dynamic>> desktopCapabilityRequest(
    String target,
    String operation,
    Map<String, dynamic> args,
    String requestId,
  ) async {
    expect(target, 'original-pc');
    expect(operation, 'plugin.get');
    final id = args['pluginId'] as String;
    detailIds.add(id);
    return {
      'plugin': {
        'pluginId': id,
        'checksum': 'v1',
        'localDraft': {
          'ui': {
            'contributions': [
              {
                'slot': id == 'old-app'
                    ? 'workspace.navigation'
                    : 'conversation.sidebar',
              },
            ],
          },
        },
      },
    };
  }
}

void main() {
  test('plugin source uses declared identity even when names match', () {
    final sources = [
      {'name': 'QA', 'personal': true, 'builtIn': true},
      {'name': 'QA', 'pluginId': 'local:one'},
      {'name': 'QA', 'scope': 'organization'},
      {'name': 'QA', 'scope': 'platform'},
    ];
    expect(sources.map(pluginOrigin), PluginOrigin.values);
    expect(pluginOrigin({'name': '企业插件'}), isNull);
    expect(matchesPluginQuery(sources[2], '  EnTerPrise '), isTrue);
    expect(matchesPluginQuery(sources[1], '个人插件'), isTrue);
    expect(matchesPluginQuery(sources[0], '个人插件'), isFalse);
  });

  test(
    'older desktop resolves only ambiguous interactive rows from the same PC',
    () async {
      final api = LegacyCatalogApi();
      addTearDown(api.client.close);
      final result = await desktopPluginRows(api, 'original-pc', {
        'plugins': [
          {'pluginId': 'developer', 'name': '即用开发'},
          {'pluginId': 'app', 'template': 'app'},
          for (final id in ['old-app', 'sidebar'])
            {
              'pluginId': id,
              'checksum': 'v1',
              'capabilities': {'interactiveUi': true},
            },
          {
            'pluginId': 'new-pc',
            'workspaceApplication': false,
            'capabilities': {'interactiveUi': true},
          },
        ],
      }, () {});
      expect(result.map((row) => row['pluginId']), [
        'developer',
        'sidebar',
        'new-pc',
      ]);
      expect(api.detailIds, ['old-app', 'sidebar']);
    },
  );

  test(
    'merges only visible installed or editable enterprise records and groups the users own publication',
    () {
      final local = [
        {'pluginId': 'local:one', 'key': 'same', 'personal': true},
      ];
      final receipt = {
        'pluginId': 'published',
        'key': 'same',
        'scope': 'organization',
        'qualifiedKey': 'org:one/same',
      };
      final dir = {
        'items': [
          {...receipt, 'installed': true},
          {
            'pluginId': 'other',
            'name': 'same',
            'key': 'same',
            'installed': true,
            'scope': 'organization',
            'qualifiedKey': 'org:two/same',
          },
          {'pluginId': 'other', 'installed': true},
          {
            'pluginId': 'editor',
            'permissions': {'canEdit': true},
          },
          {'pluginId': 'market', 'listed': true},
          {
            'pluginId': 'game',
            'installed': true,
            'ui': {
              'contributions': [
                {'slot': 'workspace.navigation'},
              ],
            },
          },
        ],
        'submissions': [receipt],
      };
      expect(
        managedEnterprisePlugins(local, dir).map((row) => row['pluginId']),
        ['other', 'editor'],
      );
    },
  );

  test('classifies formal and legacy navigation apps without name rules', () {
    expect(isWorkspaceApplication({'template': 'app'}), isTrue);
    expect(
      isWorkspaceApplication({
        'name': 'Any name',
        'ui': {
          'contributions': [
            null,
            {'slot': 'workspace.navigation'},
          ],
        },
      }),
      isTrue,
    );
    expect(isWorkspaceApplication({'name': 'Example workspace'}), isFalse);
  });

  test(
    'retains method and workflow plugins with unrelated or malformed UI',
    () {
      for (final ui in [
        null,
        'invalid',
        {},
        {'contributions': 'invalid'},
        {
          'contributions': [
            null,
            3,
            {'slot': 'conversation.toolbar'},
          ],
        },
      ]) {
        expect(
          isWorkspaceApplication({'template': 'workflow', 'ui': ui}),
          isFalse,
        );
      }
      expect(isWorkspaceApplication({'template': 'method'}), isFalse);
    },
  );
}
