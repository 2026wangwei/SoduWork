import 'dart:async';

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:soduwork_mobile/core/voice_input.dart';
import 'package:soduwork_mobile/ui/conversation_composer_controller.dart';
import 'package:soduwork_mobile/ui/conversation_voice_input.dart';
import 'package:soduwork_mobile/ui/mobile_display_preferences.dart';

import 'voice_input_test_engine.dart';

class MeteredTestEngine extends TestVoiceInputEngine
    implements VoiceInputMeter {
  final samples = StreamController<double>.broadcast();

  @override
  Stream<double> get levels => samples.stream;
}

class BufferedTestEngine extends TestVoiceInputEngine
    implements VoiceInputFinalization {
  @override
  bool get canFinishWhileStarting => true;
  @override
  Duration get finalizationTimeout => const Duration(seconds: 20);
}

void main() {
  late TestVoiceInputEngine engine;
  late ConversationComposerController controller;
  late List<Map<String, dynamic>> commands;

  Future<void> mount(
    WidgetTester tester, {
    bool english = false,
    Brightness brightness = Brightness.light,
    TestVoiceInputEngine? input,
  }) async {
    final prefs = MobileDisplayPreferences(persist: false);
    if (english) await prefs.update(language: MobileLanguage.english);
    addTearDown(prefs.dispose);
    engine = input ?? TestVoiceInputEngine();
    commands = [];
    controller = ConversationComposerController(
      send: (value) async => commands.add(value),
    );
    await controller.receive('composerView', {
      'version': 1,
      'edit': 0,
      'text': '',
    });
    await tester.pumpWidget(
      MaterialApp(
        theme: ThemeData(brightness: brightness),
        home: Scaffold(
          body: MobileDisplayScope(
            preferences: prefs,
            child: ConversationVoiceInput(
              controller: controller,
              enabled: true,
              engine: engine,
              editor: TextField(
                controller: controller.editor,
                focusNode: controller.focus,
              ),
            ),
          ),
        ),
      ),
    );
    addTearDown(controller.dispose);
  }

  Future<TestGesture> hold(WidgetTester tester, Finder target) async {
    final gesture = await tester.startGesture(tester.getCenter(target));
    await tester.pump(kLongPressTimeout + const Duration(milliseconds: 10));
    engine.started!();
    await tester.pump();
    return gesture;
  }

  testWidgets(
    'recording trace redraws on microphone samples and stays quiet in the cancel zone',
    (tester) async {
      final input = MeteredTestEngine();
      addTearDown(input.samples.close);
      await mount(tester, input: input);
      final gesture = await hold(tester, find.bySemanticsLabel('语音输入'));
      final trace = find.byKey(const Key('voice-input-trace'));
      CustomPainter painter() => tester.widget<CustomPaint>(trace).painter!;
      final silent = painter();
      await tester.pump(const Duration(milliseconds: 350));
      expect(painter().shouldRepaint(silent), isFalse);
      final settledWidget = tester.widget<CustomPaint>(trace);
      var paints = 0;
      void onPaint() => paints++;
      painter().addListener(onPaint);
      input.samples.add(0);
      await tester.idle();
      expect(paints, 0);
      for (var i = 1; i <= 8; i++) {
        input.samples.add(i / 10);
        await tester.idle();
        await tester.pump();
        expect(paints, i, reason: 'each new sample invalidates the waveform');
        expect(tester.widget<CustomPaint>(trace), same(settledWidget));
      }
      painter().removeListener(onPaint);
      await gesture.moveBy(const Offset(0, -60));
      await tester.pump();
      final cancelling = painter();
      cancelling.addListener(onPaint);
      input.samples.add(0.91);
      await tester.idle();
      await tester.pump();
      expect(painter().shouldRepaint(cancelling), isFalse);
      expect(paints, 8, reason: 'the cancel zone ignores microphone samples');
      cancelling.removeListener(onPaint);
      await gesture.up();
      await tester.pumpAndSettle();
    },
  );

  for (final brightness in Brightness.values) {
    testWidgets(
      'the $brightness recording surface spans the bottom and keeps the last words until release',
      (tester) async {
        tester.view.devicePixelRatio = 1;
        tester.view.physicalSize = const Size(360, 740);
        addTearDown(tester.view.reset);
        await mount(tester, brightness: brightness);
        final gesture = await hold(tester, find.bySemanticsLabel('语音输入'));
        engine.transcript!('完成这项工作');
        engine.ended!();
        await tester.pumpAndSettle();
        final bounds = tester.getRect(
          find.byKey(const Key('voice-hold-surface')),
        );
        expect(bounds.left, 0);
        expect(bounds.right, 360);
        expect(bounds.bottom, 740);
        expect(bounds.height, lessThan(220));
        expect(find.text('完成这项工作'), findsOneWidget);
        await gesture.moveBy(const Offset(0, -52));
        await tester.pump();
        expect(find.text('松开取消'), findsOneWidget);
        expect(find.text('完成这项工作'), findsNothing);
        await gesture.moveBy(const Offset(0, 8));
        await tester.pump();
        expect(find.text('松开取消'), findsOneWidget);
        await gesture.up();
        await tester.pumpAndSettle();
        expect(find.byKey(const Key('voice-hold-surface')), findsNothing);
        expect(commands, isEmpty);
      },
    );
  }

  testWidgets('tap switches modes without recording and release sends once', (
    tester,
  ) async {
    await mount(tester);
    await tester.tap(find.bySemanticsLabel('语音输入'));
    await tester.pump();
    expect(engine.starts, 0);
    final gesture = await hold(tester, find.text('按住说话'));
    engine.transcript!('语音结果');
    engine.ended!();
    await tester.pump();
    expect(commands, isEmpty);
    await gesture.up();
    await tester.pump(const Duration(milliseconds: 40));
    expect(commands.map((c) => c['action']), ['edit', 'send-voice']);
    expect(commands.last['value'], '语音结果');
  });

  testWidgets('dedicated speech pad captures a short phrase before 500 ms', (
    tester,
  ) async {
    await mount(tester);
    await tester.tap(find.bySemanticsLabel('语音输入'));
    await tester.pump();
    final press = await tester.startGesture(
      tester.getCenter(find.text('按住说话')),
    );
    await tester.pump(const Duration(milliseconds: 105));
    expect(engine.starts, 1);
    engine.started!();
    engine.transcript!('你好');
    await tester.pump(const Duration(milliseconds: 200));
    await press.up();
    engine.ended!();
    await tester.pump(const Duration(milliseconds: 40));
    expect(
      commands.where((c) => c['action'] == 'send-voice').single['value'],
      '你好',
    );
  });

  testWidgets('brief contacts on the pad cannot send a buffered sound', (
    tester,
  ) async {
    await mount(tester);
    await tester.tap(find.bySemanticsLabel('语音输入'));
    await tester.pump();
    for (final ms in [80, 150, 195]) {
      final press = await tester.startGesture(
        tester.getCenter(find.text('按住说话')),
      );
      await tester.pump(Duration(milliseconds: ms));
      if (ms > 100) {
        engine.started!();
        engine.transcript!('误触');
        engine.ended!();
      } else {
        expect(engine.starts, 0);
      }
      await press.up();
      await tester.pumpAndSettle();
      expect(commands, isEmpty);
    }
  });

  testWidgets('another touch discards the ongoing hold and its late result', (
    tester,
  ) async {
    await mount(tester);
    await tester.tap(find.bySemanticsLabel('语音输入'));
    await tester.pump();
    final press = await hold(tester, find.text('按住说话'));
    final other = await tester.startGesture(const Offset(10, 380));
    await tester.pump();
    expect(engine.aborts, 1);
    engine.transcript!('误触');
    engine.ended!();
    await other.up();
    await press.up();
    await tester.pumpAndSettle();
    expect(commands, isEmpty);
  });

  testWidgets('scrolling across the speech pad before a hold never starts it', (
    tester,
  ) async {
    await mount(tester);
    await tester.tap(find.bySemanticsLabel('语音输入'));
    await tester.pump();
    for (final delta in [const Offset(-72, 0), const Offset(0, -72)]) {
      final press = await tester.startGesture(
        tester.getCenter(find.text('按住说话')),
      );
      await tester.pump(const Duration(milliseconds: 40));
      await press.moveBy(delta);
      await tester.pump(const Duration(milliseconds: 250));
      await press.up();
      await tester.pumpAndSettle();
      expect(engine.starts, 0);
      expect(commands, isEmpty);
    }
  });

  testWidgets('a permission prompt during a short buffered hold cannot send', (
    tester,
  ) async {
    await mount(tester, input: BufferedTestEngine());
    await tester.tap(find.bySemanticsLabel('语音输入'));
    await tester.pump();
    final press = await tester.startGesture(
      tester.getCenter(find.text('按住说话')),
    );
    await tester.pump(const Duration(milliseconds: 150));
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    engine.started!();
    engine.transcript!('误触');
    engine.ended!();
    await press.up();
    await tester.pumpAndSettle();
    expect(engine.aborts, 1);
    expect(engine.stops, 0);
    expect(commands, isEmpty);
    expect(controller.error, contains('重新按住'));
  });

  testWidgets('release preserves buffered audio awaiting its ready callback', (
    tester,
  ) async {
    await mount(tester, input: BufferedTestEngine());
    await tester.tap(find.bySemanticsLabel('语音输入'));
    await tester.pump();
    final press = await tester.startGesture(
      tester.getCenter(find.text('按住说话')),
    );
    await tester.pump(kLongPressTimeout + const Duration(milliseconds: 10));
    await press.up();
    await tester.pump();
    expect(engine.stops, 1);
    expect(engine.aborts, 0);
    engine.started!();
    engine.transcript!('喂喂喂你好');
    engine.ended!();
    await tester.pump(const Duration(milliseconds: 40));
    expect(
      commands.where((c) => c['action'] == 'send-voice').single['value'],
      '喂喂喂你好',
    );
  });

  testWidgets('direct hold can cancel even after recognition finished', (
    tester,
  ) async {
    await mount(tester);
    final gesture = await hold(tester, find.bySemanticsLabel('语音输入'));
    engine.transcript!('不要发送');
    engine.ended!();
    await gesture.moveBy(const Offset(0, -70));
    await tester.pump();
    expect(find.text('松开取消'), findsOneWidget);
    await gesture.up();
    engine.ended!();
    await tester.pump();
    expect(commands, isEmpty);
    expect(controller.editor.text, isEmpty);
  });

  testWidgets('sliding back into send restores the action and submits once', (
    tester,
  ) async {
    await mount(tester);
    await tester.tap(find.bySemanticsLabel('语音输入'));
    await tester.pump();
    final gesture = await hold(tester, find.text('按住说话'));
    engine.transcript!('临时文字');
    await tester.pump();
    expect(find.text('临时文字'), findsOneWidget);
    await gesture.moveBy(const Offset(0, -68));
    await tester.pump();
    expect(find.text('松开取消'), findsOneWidget);
    await gesture.moveBy(const Offset(0, 60));
    await tester.pump();
    expect(find.text('松开发送 · 上滑取消'), findsOneWidget);
    await gesture.up();
    engine.transcript!('最后一句');
    engine.ended!();
    await tester.pump(const Duration(milliseconds: 40));
    expect(
      commands.where((item) => item['action'] == 'send-voice').single['value'],
      '最后一句',
    );
  });

  testWidgets(
    'system pointer cancellation after the hold discards recognition',
    (tester) async {
      await mount(tester);
      final gesture = await hold(tester, find.bySemanticsLabel('语音输入'));
      engine.transcript!('取消');
      await gesture.cancel();
      engine.ended!();
      await tester.pumpAndSettle();
      expect(engine.aborts, greaterThan(0));
      expect(commands, isEmpty);
      expect(controller.editor.text, isEmpty);
    },
  );

  testWidgets('direct release waits for late final words', (tester) async {
    await mount(tester);
    final gesture = await hold(tester, find.bySemanticsLabel('语音输入'));
    engine.transcript!('初稿');
    await gesture.up();
    await tester.pump();
    expect(engine.stops, 1);
    expect(commands, isEmpty);
    engine.transcript!('完整的话');
    engine.ended!();
    await tester.pump(const Duration(milliseconds: 40));
    expect(commands.last['value'], '完整的话');
  });

  testWidgets('a system prompt interrupts the first hold without sending', (
    tester,
  ) async {
    await mount(tester);
    final gesture = await tester.startGesture(
      tester.getCenter(find.bySemanticsLabel('语音输入')),
    );
    await tester.pump(kLongPressTimeout + const Duration(milliseconds: 10));
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    engine.started!();
    engine.transcript!('不应发送');
    engine.ended!();
    await gesture.up();
    await tester.pump();
    expect(commands, isEmpty);
    expect(controller.error, contains('重新按住'));
    final next = await hold(tester, find.bySemanticsLabel('语音输入'));
    engine.transcript!('第二次按住');
    await next.up();
    engine.ended!();
    await tester.pump(const Duration(milliseconds: 40));
    expect(commands.last['value'], '第二次按住');
  });

  testWidgets(
    'short taps only switch input with no microphone or draft change',
    (tester) async {
      await mount(tester);
      await tester.tap(find.bySemanticsLabel('语音输入'));
      await tester.pump();
      await tester.tap(find.text('按住说话'));
      await tester.pump();
      expect(engine.starts, 0);
      await tester.tap(find.bySemanticsLabel('切换键盘'));
      await tester.pump();
      expect(find.byType(TextField), findsOneWidget);
      expect(engine.starts, 0);
      expect(controller.editor.text, isEmpty);
      expect(commands, isEmpty);
    },
  );

  testWidgets('late recognition stays out of a newly opened conversation', (
    tester,
  ) async {
    await mount(tester);
    await tester.tap(find.bySemanticsLabel('语音输入'));
    await tester.pump();
    final gesture = await hold(tester, find.text('按住说话'));
    await gesture.up();
    await tester.pump();
    controller.reset();
    engine.transcript!('旧会话的听写');
    engine.ended!();
    await tester.pumpAndSettle();
    expect(controller.editor.text, isEmpty);
    expect(commands, isEmpty);
  });

  testWidgets(
    'release during microphone setup cancels without a delayed send',
    (tester) async {
      await mount(tester);
      await tester.tap(find.bySemanticsLabel('语音输入'));
      await tester.pump();
      final gesture = await tester.startGesture(
        tester.getCenter(find.text('按住说话')),
      );
      await tester.pump(kLongPressTimeout + const Duration(milliseconds: 10));
      await gesture.up();
      await tester.pump();
      expect(engine.aborts, 1);
      engine.started!();
      engine.transcript!('不应该发送');
      engine.ended!();
      await tester.pump();
      expect(commands, isEmpty);
      expect(controller.editor.text, isEmpty);
      expect(find.text('按住说话'), findsOneWidget);
    },
  );

  testWidgets('missing recognizer returns to editable input without sending', (
    tester,
  ) async {
    await mount(tester, english: true);
    await tester.tap(find.bySemanticsLabel('Voice input'));
    await tester.pump();
    final gesture = await tester.startGesture(
      tester.getCenter(find.text('Hold to speak')),
    );
    await tester.pump(kLongPressTimeout + const Duration(milliseconds: 10));
    expect(engine.locale, 'en-US');
    engine.error!(const VoiceInputFailure('no-service'));
    await tester.pump();
    await gesture.up();
    await tester.pumpAndSettle();
    expect(find.byType(TextField), findsOneWidget);
    expect(controller.error, contains('No system speech recognizer'));
    expect(controller.focus.hasFocus, isTrue);
    expect(commands, isEmpty);
  });
}
