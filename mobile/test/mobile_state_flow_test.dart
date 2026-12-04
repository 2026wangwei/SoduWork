import 'memory_device_auth.dart';
import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:soduwork_mobile/mobile_app.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:soduwork_mobile/core/cloud_conversation_request.dart';
import 'package:soduwork_mobile/core/device_store.dart';
import 'package:soduwork_mobile/core/soduwork_api.dart';
import 'package:soduwork_mobile/state/mobile_state.dart';
import 'package:soduwork_mobile/models/conversation_models.dart'
    show cloudExecutionFailure, workComputerExecutionFailure;

void main() {
  test('session failure wording follows the verified execution target', () async {
    var page = <String, dynamic>{
      'executionContext': {
        'runner': {'mode': 'remote', 'clientId': 'desktop-device'},
      },
      'error': cloudExecutionFailure,
    };
    final state = await _ready(MockClient((_) async => _json({
      'ok': true, 'status': 'failed', ...page,
    })));
    addTearDown(state.dispose);
    Future<dynamic> error(String id) async =>
        (await state.loadConversationSession(id))['error'];
    expect(await error('work'), workComputerExecutionFailure);
    page = {'error': cloudExecutionFailure};
    expect(await error('work'), workComputerExecutionFailure);
    expect(await error('unknown'), cloudExecutionFailure);
    page = {
      'runnerId': 'desktop-runner',
      'runnerClientId': 'desktop-device',
      'error': cloudExecutionFailure,
    };
    expect(await error('legacy'), workComputerExecutionFailure);
    page['runnerId'] = 'backend-local';
    expect(await error('hub-local'), cloudExecutionFailure);
    page = {
      'executionContext': {'runner': {'mode': 'remote'}},
      'error': cloudExecutionFailure,
    };
    expect(await error('cloud'), cloudExecutionFailure);
    for (final stopped in ['stopped', 'cancelled', 'canceled']) {
      page = {
        'status': stopped,
        'error': cloudExecutionFailure,
        'items': [{'kind': 'user', 'text': 'keep this turn'}],
      };
      final snapshot = await state.loadConversationSession('cloud');
      expect(snapshot['status'], stopped);
      expect(snapshot['error'], isEmpty, reason: 'User stop: $snapshot');
      expect(snapshot['items'], page['items']);
    }
    page = {'status': 'failed', 'error': cloudExecutionFailure};
    expect(await error('cloud'), cloudExecutionFailure);
    page = {'runnerKind': 'work-computer', 'error': '执行机读取失败'};
    expect(await error('specific'), '执行机读取失败');
  });
  test(
    'the accepted turn can stop before the list refresh finishes and a failed refresh keeps its receipt',
    () async {
      late CloudConversationRequest draft;
      final listStarted = Completer<void>();
      final listResponse = Completer<http.Response>();
      final stopped = <String>[];
      final state = await _ready(
        MockClient((request) async {
          if (request.url.path.endsWith('/ai-stop')) {
            stopped.add(request.url.path);
            return _json({'ok': true});
          }
          if (request.method == 'POST') {
            return _json({
              'ok': true,
              'taskId': 'saved-task',
              'phase': 'committed',
              'ref': 'saved-ref',
              'transferId': draft.id,
              'source': {
                'entryKind': 'cloud',
                'sessionId': draft.options['sessionId'],
                'adapterId': 'pi',
              },
            });
          }
          listStarted.complete();
          return listResponse.future;
        }),
      );
      addTearDown(state.dispose);
      draft = await CloudConversationRequest.prepare(
        text: '整理清单',
        agentId: 'pi',
      );
      state.pendingCloudRequest = draft;
      final sending = state.startCloudConversation(
        text: '整理清单',
        request: draft,
      );
      await listStarted.future;
      final receipt = await sending.timeout(const Duration(seconds: 2));
      expect(receipt['taskId'], 'saved-task');
      expect(state.pendingCloudRequest, isNull);
      await state.stopConversation(receipt['taskId'] as String);
      expect(stopped.single, endsWith('/saved-task/ai-stop'));
      final refreshed = Completer<void>();
      state.addListener(() {
        if (state.refreshError.isNotEmpty && !refreshed.isCompleted) {
          refreshed.complete();
        }
      });
      listResponse.complete(_json({'detail': 'list unavailable'}, 503));
      await refreshed.future;
      expect(state.refreshError, contains('list unavailable'));
    },
  );

  test(
    'an incomplete receipt keeps the original request for verification',
    () async {
      final state = await _ready(MockClient((_) async => _json({'ok': true})));
      addTearDown(state.dispose);
      final draft = await CloudConversationRequest.prepare(
        text: '整理清单',
        agentId: 'pi',
      );
      state.pendingCloudRequest = draft;
      await expectLater(
        state.startCloudConversation(text: '整理清单', request: draft),
        throwsA(
          isA<ApiFailure>().having(
            (error) => error.isNetwork,
            'uncertain',
            isTrue,
          ),
        ),
      );
      expect(state.pendingCloudRequest, same(draft));
    },
  );

  test('a late list refresh cannot replace an already refreshed sidebar', () async {
    final firstStarted = Completer<void>();
    final firstResult = Completer<http.Response>();
    final state = await _ready(MockClient((_) async {
      if (!firstStarted.isCompleted) {
        firstStarted.complete();
        return firstResult.future;
      }
      return _json([{'id':'second', 'origin':'cloud-conversation'}]);
    }));
    addTearDown(state.dispose);
    final first = state.loadConversations();
    await firstStarted.future;
    await state.loadConversations();
    firstResult.complete(_json([{'id':'first', 'origin':'cloud-conversation'}]));
    await first;
    expect(state.tasks.map((task) => task.id), ['second']);
  });

  test(
    'an old refresh cannot restore tasks or pending drafts after switching Hubs',
    () async {
      final oldResponse = Completer<http.Response>();
      final oldRequestStarted = Completer<void>();
      final newResponse = Completer<http.Response>();
      final state = await _ready(
        MockClient((request) async {
          if (request.url.path.endsWith('/clients/enroll')) {
            return _json({
              'session': 'new-session',
              'authState': 'active',
              'ownerUserId': 'new-user',
            });
          }
          if (request.url.path == '/api/v1/tasks') {
            if (request.url.host == 'old.test') {
              oldRequestStarted.complete();
              return oldResponse.future;
            }
            return newResponse.future;
          }
          if (request.url.path == '/api/v1/reports') return _json({});
          return _json({'items': []});
        }),
      );
      addTearDown(state.dispose);
      state.pendingCloudRequest = await CloudConversationRequest.prepare(
        text: '旧环境工作',
        agentId: 'pi',
      );
      final oldRefresh = state.refreshAll();
      await oldRequestStarted.future;
      await state.setEndpoint(
        environment: SoduWorkEnvironment.development,
        developmentUrl: 'http://new.test',
      );
      // Connecting may return while the new Hub is still loading its list.
      final newRefresh = state.refreshAll();
      newResponse.complete(_json([
        {'id': 'new-task', 'title': '新环境工作'},
      ]));
      await newRefresh;
      oldResponse.complete(
        _json([
          {'id': 'old-task', 'title': '旧环境工作'},
        ]),
      );
      await oldRefresh;
      expect(state.tasks.map((task) => task.id), ['new-task']);
      expect(state.enrollment?.ownerUserId, 'new-user');
      expect(state.pendingCloudRequest, isNull);
      expect(state.refreshError, isEmpty);
      expect(state.phase, MobilePhase.ready);
    },
  );
  test(
    're-enrollment with a different owner starts a fresh list on the same Hub',
    () async {
      final oldStarted = Completer<void>();
      final retiredList = Completer<http.Response>();
      final newStarted = Completer<void>();
      var newOwner = false;
      final state = await _ready(MockClient((request) async {
        if (request.url.path.endsWith('/clients/enroll')) {
          newOwner = true;
          return _json({
            'session': 'new-session', 'authState': 'active',
            'ownerUserId': 'new-user',
          });
        }
        if (request.url.path == '/api/v1/tasks') {
          if (!newOwner) {
            oldStarted.complete();
            return retiredList.future;
          }
          if (!newStarted.isCompleted) newStarted.complete();
          return _json([{'id': 'new-owner-task'}]);
        }
        return _json({'items': []});
      }));
      addTearDown(state.dispose);
      state.enrollment = const EnrollmentState(
        active: true, deviceId: 'mobile-test', deviceName: 'Mobile',
        authState: 'active', ownerUserId: 'old-user',
      );
      final oldRefresh = state.refreshAll();
      await oldStarted.future;
      await state.connect();
      await newStarted.future;
      retiredList.complete(_json([{'id': 'retired-owner-task'}]));
      await oldRefresh;
      await state.refreshAll();
      expect(state.enrollment?.ownerUserId, 'new-user');
      expect(state.tasks.map((item) => item.id), ['new-owner-task']);
    },
  );
  test(
    'finishing an old draft restore leaves the current Hub refresh in progress',
    () async {
      final state = _HeldRestoreState();
      final newStarted = Completer<void>();
      final newList = Completer<http.Response>();
      await _ready(MockClient((request) async {
        if (request.url.path.endsWith('/clients/enroll')) {
          return _json({
            'session': 'new-session',
            'authState': 'active',
            'ownerUserId': 'new-user',
          });
        }
        if (request.url.path == '/api/v1/tasks') {
          expect(request.url.host, 'new.test');
          newStarted.complete();
          return newList.future;
        }
        return _json({'items': []});
      }), state: state);
      addTearDown(state.dispose);
      final oldRefresh = state.refreshAll();
      await state.started.future;
      final switched = state.setEndpoint(
        environment: SoduWorkEnvironment.development,
        developmentUrl: 'http://new.test',
      );
      await newStarted.future;
      final newRefresh = state.refreshAll();
      state.release.complete();
      await oldRefresh;
      final newWasSyncing = state.syncing;
      newList.complete(_json([{'id': 'new-task'}]));
      await Future.wait([switched, newRefresh]);
      expect(newWasSyncing, isTrue);
      expect(state.syncing, isFalse);
      expect(state.tasks.single.id, 'new-task');
    },
  );
  testWidgets(
    'failed account login preserves the registered form and displays its error',
    (tester) async {
      tester.view.physicalSize = const Size(390, 1400);
      tester.view.devicePixelRatio = 1;
      addTearDown(() {
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
      });
      final response = Completer<http.Response>();
      final state = await _ready(MockClient((_) => response.future));
      addTearDown(state.dispose);
      state.phase = MobilePhase.pendingActivation;
      state.enrollment = const EnrollmentState(
        active: false,
        deviceId: 'fixture-device',
        deviceName: 'Test',
        authState: 'pending',
        ownerUserId: '',
      );
      await tester.pumpWidget(SoduWorkMobileApp(state: state));
      await tester.pump(const Duration(milliseconds: 400));
      await tester.tap(find.byKey(const Key('welcome-sign-in')));
      await tester.pumpAndSettle();
      await tester.enterText(
        find.widgetWithText(TextField, '账号'),
        'fixture-account',
      );
      await tester.enterText(
        find.widgetWithText(TextField, '密码'),
        'fixture-password',
      );
      await tester.pump();
      await tester.tap(find.text('登录并继续'));
      await tester.pump();
      expect(state.phase, MobilePhase.connecting);
      expect(state.enrollment?.deviceId, 'fixture-device');
      expect(state.enrollment?.active, isFalse);
      expect(find.text('正在登录…'), findsOneWidget);
      response.complete(
        _json({
          'detail': {
            'code': 'ACCOUNT_OR_PASSWORD_INVALID',
            'message': '账号或密码不正确',
          },
        }, 401),
      );
      await tester.pumpAndSettle();
      expect(find.text('账号或密码不正确'), findsOneWidget);
      expect(
        tester
            .widget<TextField>(find.widgetWithText(TextField, '账号'))
            .controller!
            .text,
        'fixture-account',
      );
      expect(
        tester
            .widget<TextField>(find.widgetWithText(TextField, '密码'))
            .controller!
            .text,
        'fixture-password',
      );
      expect(tester.takeException(), isNull);
    },
  );
  testWidgets(
    'sign in prioritizes the account form and keeps administrator activation collapsed on a small phone',
    (tester) async {
      tester.view.physicalSize = const Size(320, 568);
      tester.view.devicePixelRatio = 1;
      addTearDown(() {
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
      });
      final state = await _ready(MockClient((_) async => _json({})));
      addTearDown(state.dispose);
      state.phase = MobilePhase.pendingActivation;
      state.enrollment = const EnrollmentState(
        active: false,
        deviceId: 'fixture-device',
        deviceName: 'Test',
        authState: 'pending',
        ownerUserId: '',
      );
      await tester.pumpWidget(SoduWorkMobileApp(state: state));
      await tester.pump(const Duration(milliseconds: 400));
      await tester.tap(find.byKey(const Key('welcome-sign-in')));
      await tester.pumpAndSettle();
      expect(find.text('登录 SoduWork'), findsOneWidget);
      expect(find.text('设备激活码'), findsNothing);
      expect(find.byTooltip('显示密码'), findsOneWidget);
      await tester.enterText(
        find.widgetWithText(TextField, '账号'),
        'fixture-account',
      );
      await tester.testTextInput.receiveAction(TextInputAction.next);
      await tester.pump();
      final password = tester.widget<TextField>(
        find.widgetWithText(TextField, '密码'),
      );
      expect(password.focusNode!.hasFocus, isTrue);
      await tester.enterText(
        find.widgetWithText(TextField, '密码'),
        'fixture-password',
      );
      await tester.tap(find.byTooltip('显示密码'));
      await tester.pump();
      expect(
        tester
            .widget<TextField>(find.widgetWithText(TextField, '密码'))
            .obscureText,
        isFalse,
      );
      tester.testTextInput.hide();
      await tester.ensureVisible(
        find.byKey(const Key('administrator-activation')),
      );
      await tester.tap(find.text('通过管理员激活'));
      await tester.pumpAndSettle();
      expect(find.text('设备激活码'), findsOneWidget);
      expect(tester.takeException(), isNull);
    },
  );
}

Future<MobileState> _ready(http.Client client, {MobileState? state}) async {
  state ??= MobileState(store: _Store());
  final store = state.store;
  await state.init(connectNow: false);
  state.api.client.close();
  state.api = SoduWorkApi(store: store, endpoint: state.endpoint, client: client);
  state.phase = MobilePhase.ready;
  return state;
}

http.Response _json(Object value, [int status = 200]) => http.Response(
  jsonEncode(value),
  status,
  headers: {'content-type': 'application/json; charset=utf-8'},
);

class _HeldRestoreState extends MobileState {
  final started = Completer<void>();
  final release = Completer<void>();
  _HeldRestoreState() : super(store: _Store());

  @override
  Future<void> restorePendingBranch() async {
    if (endpoint.baseUrl.endsWith('old.test')) {
      started.complete();
      await release.future;
    } else {
      await super.restorePendingBranch();
    }
  }
}

class _Store extends DeviceStore with MemoryDeviceAuthentication {
  @override
  Future<void> init() async {}
  @override
  EndpointSettings loadEndpoint() => const EndpointSettings(
    environment: SoduWorkEnvironment.development,
    baseUrl: 'http://old.test',
  );
  @override
  Future<void> saveEndpoint(EndpointSettings endpoint) async {}
  @override
  Future<String?> readSession(String endpoint) async => 'test-session';
  @override
  Future<void> writeSession(String endpoint, String session) async {}
  @override
  Future<void> clearSession(String endpoint) async {}
  @override
  Future<DeviceCredentials> credentials(String endpoint) async =>
      const DeviceCredentials(
        id: 'mobile-test',
        secret: 'unit-test-device-secret',
        name: 'Mobile',
        platform: 'test',
      );
}
