import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:soduwork_mobile/core/voice_input_android.dart';
import 'package:soduwork_mobile/core/voice_input_controller.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  const channel = MethodChannel('soduwork/speech-services');
  final messenger =
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
  final calls = <MethodCall>[];

  setUp(() {
    calls.clear();
    messenger.setMockMethodCallHandler(channel, (call) async {
      calls.add(call);
      return null;
    });
  });
  tearDown(() => messenger.setMockMethodCallHandler(channel, null));

  Future<void> event(int id, String event, [String? value]) async {
    await messenger.handlePlatformMessage(
      channel.name,
      const StandardMethodCodec().encodeMethodCall(
        MethodCall('event', {'id': id, 'event': event, 'value': value}),
      ),
      (_) {},
    );
  }

  testWidgets(
    'microphone levels belong to the active hold and never commit text',
    (tester) async {
      final engine = AndroidSpeechInput();
      final words = <String>[];
      final samples = <double>[];
      final controller = VoiceInputController(
        engine: engine,
        onTranscript: words.add,
      );
      final subscription = engine.levels.listen(samples.add);
      addTearDown(controller.dispose);
      addTearDown(subscription.cancel);
      controller.start();
      await tester.pump();
      final id = calls.single.arguments['id'] as int;
      await event(id, 'started', 'offline');
      await event(id - 1, 'level', '0.8');
      await event(id, 'level', 'NaN');
      await event(id, 'level', '0.22');
      await event(id, 'level', '1.1');
      await tester.pump();
      expect(samples, [0.22, 1.0]);
      controller.cancel();
      await event(id, 'level', '0.5');
      expect(samples, [0.22, 1.0]);
      expect(words, isEmpty);
    },
  );

  testWidgets('Android holds recognize inside the composer and finish once', (
    tester,
  ) async {
    final words = <String>[];
    final controller = VoiceInputController(
      engine: AndroidSpeechInput(),
      onTranscript: words.add,
    );
    addTearDown(controller.dispose);
    expect(calls, isEmpty);
    controller.start();
    await tester.pump();
    expect(calls.single.method, 'start');
    final id = calls.single.arguments['id'] as int;
    expect(calls.single.arguments['locale'], 'zh-CN');
    await event(id, 'started', 'offline');
    await event(id, 'text', '测试');
    expect(controller.transcript, '测试');
    controller.stop();
    await tester.pump();
    expect(calls.last.method, 'stop');
    expect(calls.last.arguments['id'], id);
    expect(words, isEmpty);
    await tester.pump(const Duration(seconds: 7));
    expect(controller.status, VoiceInputStatus.stopping);
    await event(id, 'done', '测试语音');
    await event(id, 'done', '迟到');
    expect(words, ['测试语音']);
    expect(controller.status, VoiceInputStatus.idle);
  });

  testWidgets('cancellation discards queued callbacks during the next hold', (
    tester,
  ) async {
    final words = <String>[];
    final controller = VoiceInputController(
      engine: AndroidSpeechInput(),
      onTranscript: words.add,
    );
    addTearDown(controller.dispose);
    controller.start();
    await tester.pump();
    final old = calls.single.arguments['id'] as int;
    controller.cancel();
    controller.start(localeId: 'en-US');
    await tester.pump();
    final current = calls.last.arguments['id'] as int;
    expect(calls.map((call) => call.method), ['start', 'cancel', 'start']);
    expect(current, isNot(old));
    expect(calls.last.arguments['locale'], 'en-US');
    await event(old, 'started');
    await event(old, 'done', '迟到结果');
    await event(old, 'error', 'audio-capture');
    expect(controller.status, VoiceInputStatus.starting);
    await event(current, 'interrupted');
    expect(controller.status, VoiceInputStatus.idle);
    expect(words, isEmpty);
  });

  testWidgets('early release, permission refusal and empty finals stay empty', (
    tester,
  ) async {
    final words = <String>[];
    final controller = VoiceInputController(
      engine: AndroidSpeechInput(),
      onTranscript: words.add,
    );
    addTearDown(controller.dispose);
    controller.start();
    controller.stop();
    await tester.pump();
    final first = calls.first.arguments['id'] as int;
    await event(first, 'done', '');
    expect(words, isEmpty);
    controller.start();
    await tester.pump();
    final second = calls.last.arguments['id'] as int;
    await event(second, 'error', 'permission');
    expect(controller.failure?.code, 'permission');
    await event(second, 'done', '权限已失效');
    controller.start();
    await tester.pump();
    final third = calls.last.arguments['id'] as int;
    await event(third, 'started');
    await event(third, 'text', '仅显示预览');
    await event(third, 'done', '');
    expect(words, isEmpty);
    expect(controller.status, VoiceInputStatus.idle);
  });

  testWidgets('early Chinese stop still gets the offline decode budget', (
    tester,
  ) async {
    final words = <String>[];
    final controller = VoiceInputController(
      engine: AndroidSpeechInput(),
      onTranscript: words.add,
    );
    addTearDown(controller.dispose);
    for (final locale in ['zh-CN', 'cmn_Hans']) {
      controller.start(localeId: locale);
      controller.stop();
      await tester.pump();
      final id = calls.last.arguments['id'] as int;
      await tester.pump(const Duration(seconds: 6));
      expect(controller.status, VoiceInputStatus.stopping);
      await event(id, 'done', '你好');
      expect(controller.status, VoiceInputStatus.idle);
    }
    expect(words, ['你好', '你好']);
  });
}
