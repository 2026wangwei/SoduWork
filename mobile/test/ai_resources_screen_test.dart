import 'memory_device_auth.dart';
import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:soduwork_mobile/core/device_store.dart';
import 'package:soduwork_mobile/core/soduwork_api.dart';
import 'package:soduwork_mobile/screens/ai_resources_screen.dart';
import 'package:soduwork_mobile/sdk/soduwork_brand.dart';
import 'package:soduwork_mobile/state/mobile_scope.dart';
import 'package:soduwork_mobile/state/mobile_state.dart';
import 'package:soduwork_mobile/ui/mobile_theme.dart';

void main() {
  testWidgets(
    '320px dark page loads authorized models without automatically testing models',
    (tester) async {
      tester.view.physicalSize = const Size(320, 568);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final routes = <String>[];
      final state = _State(
        MockClient((request) async {
          routes.add(request.url.path);
          if (request.url.path.endsWith('/ai-agents')) return _catalog();
          return _json({'environments': []});
        }),
      );
      addTearDown(state.dispose);
      await tester.pumpWidget(_app(state, dark: true));
      await tester.pumpAndSettle();
      expect(find.text('团队模型 A'), findsOneWidget);
      expect(routes, equals(['/api/v1/ai-agents']));
      expect(find.text('云端环境'), findsNothing);
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets(
    'explicit model check blocks duplicate input and retains actionable failures',
    (tester) async {
      final response = Completer<http.Response>();
      var configs = 0;
      final state = _State(
        MockClient((request) async {
          if (request.url.path.endsWith('/ai-agents')) return _catalog();
          if (request.url.path.endsWith('/config')) {
            configs++;
            return response.future;
          }
          return _json({'environments': []});
        }),
      );
      addTearDown(state.dispose);
      await tester.pumpWidget(_app(state));
      await tester.pumpAndSettle();
      await tester.tap(find.text('测试所选模型连接'));
      await tester.pump();
      expect(find.text('正在检查…'), findsOneWidget);
      expect(
        tester.widget<FilledButton>(find.byType(FilledButton)).onPressed,
        isNull,
      );
      response.complete(_json({'ok': false, 'reason': '公司网关额度不足'}));
      await tester.pumpAndSettle();
      expect(find.text('公司网关额度不足'), findsOneWidget);
      expect(configs, 1);
      expect(
        tester
            .widget<ListTile>(find.widgetWithText(ListTile, '团队模型 A'))
            .selected,
        isTrue,
      );
    },
  );

  testWidgets('a failed catalog request can be retried', (tester) async {
    var calls = 0;
    final state = _State(
      MockClient((request) async {
        expect(request.url.path, '/api/v1/ai-agents');
        return ++calls == 1 ? _json({'detail': '模型服务暂不可用'}, 503) : _catalog();
      }),
    );
    addTearDown(state.dispose);
    await tester.pumpWidget(_app(state));
    await tester.pumpAndSettle();
    await tester.tap(find.text('重新加载'));
    await tester.pumpAndSettle();
    expect(find.text('团队模型 A'), findsOneWidget);
    expect(calls, 2);
  });

  testWidgets('switching account discards late previous-account catalogs', (
    tester,
  ) async {
    final oldCatalog = Completer<http.Response>();
    var catalogCalls = 0;
    final state = _State(
      MockClient((request) async {
        if (request.url.path.endsWith('/ai-agents')) {
          catalogCalls++;
          return catalogCalls == 1
              ? oldCatalog.future
              : _json({
                  'modelOptions': [
                    {'name': 'new', 'label': '新账号模型'},
                  ],
                });
        }
        return _json({'environments': []});
      }),
    );
    addTearDown(state.dispose);
    await tester.pumpWidget(_app(state));
    await tester.pump();
    state.switchIdentity();
    await tester.pump();
    await tester.pump();
    oldCatalog.complete(_catalog());
    await tester.pumpAndSettle();
    expect(find.text('新账号模型'), findsOneWidget);
    expect(find.text('团队模型 A'), findsNothing);
    expect(tester.takeException(), isNull);
  });
}

Widget _app(MobileState state, {bool dark = false}) => MobileScope(
  state: state,
  child: MaterialApp(
    theme: SoduWorkTheme.light(
      SoduWorkBrandTheme(brightness: dark ? Brightness.dark : Brightness.light),
    ),
    home: const AiResourcesScreen(),
  ),
);

class _State extends MobileState {
  int revision = 1;
  _State(http.Client client) {
    api = SoduWorkApi(
      store: _Store(),
      endpoint: const EndpointSettings(
        environment: SoduWorkEnvironment.development,
        baseUrl: 'https://hub.test',
      ),
      client: client,
    );
  }
  @override
  int get identityRevision => revision;
  void switchIdentity() {
    revision++;
    notifyListeners();
  }
}

class _Store extends DeviceStore with MemoryDeviceAuthentication {
  @override
  Future<String?> readSession(String endpoint) async =>
      'fixture-device-session';
}

http.Response _catalog() => _json({
  'defaultModel': 'chat-a',
  'modelOptions': [
    {'name': 'chat-a', 'label': '团队模型 A', 'providerName': '企业模型服务'},
  ],
});
http.Response _json(Object data, [int status = 200]) => http.Response(
  jsonEncode(data),
  status,
  headers: {'content-type': 'application/json; charset=utf-8'},
);
