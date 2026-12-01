import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:soduwork_mobile/ui/conversation_composer_controller.dart';
import 'package:soduwork_mobile/ui/conversation_voice_input.dart';

import 'voice_input_test_engine.dart';

void main() {
  late TestVoiceInputEngine engine;
  late ConversationComposerController controller;
  late List<Map<String, dynamic>> commands;

  Future<void> mount(WidgetTester tester) async {
    engine = TestVoiceInputEngine();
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
        home: Scaffold(
          body: ConversationVoiceInput(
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
}
