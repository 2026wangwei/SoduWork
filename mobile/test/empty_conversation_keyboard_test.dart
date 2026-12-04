import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:soduwork_mobile/ui/conversation_composer_controller.dart';
import 'package:soduwork_mobile/ui/native_conversation_composer.dart';

void main() {
  testWidgets(
    'blank Android conversation keeps its page size as the IME moves',
    (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(390, 844);
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      addTearDown(tester.view.resetViewInsets);
      final controller = ConversationComposerController(send: (_) async {});
      addTearDown(controller.dispose);
      var version = 0;
      Future<void> update(bool welcome) => controller.receive('composerView', {
        'version': ++version,
        'emptyWelcome': welcome,
        'text': '',
        'toolbar': [],
        'chips': [],
        'panels': [],
        'quickActions': [],
        'attachmentActions': [],
      });
      await update(true);
      const page = Key('transcript-page');
      var taps = 0;
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: ConversationComposerLayout(
              controller: controller,
              child: GestureDetector(
                key: page,
                behavior: HitTestBehavior.opaque,
                onTap: () => taps++,
              ),
            ),
          ),
        ),
      );
      final transcript = find.byKey(page);
      final element = tester.element(transcript);
      final closed = tester.getRect(transcript);
      for (final bottom in [32.0, 80.0, 160.0, 260.0, 120.0, 0.0, 250.0]) {
        tester.view.viewInsets = FakeViewPadding(bottom: bottom);
        await tester.pump();
        final rect = tester.getRect(transcript);
        expect(rect.height, closed.height, reason: 'keyboard inset $bottom');
        expect(rect.center.dy, closeTo(closed.center.dy - bottom / 2, 0.1));
      }
      for (final visible in [361.0, 360.0, 320.0, 241.0, 206.0, 300.0, 359.0]) {
        tester.view.viewInsets = FakeViewPadding(
          bottom: closed.height - visible,
        );
        await tester.pump();
        final pageRect = tester.getRect(transcript);
        expect(pageRect.height, visible > 360 ? closed.height : 360);
        expect(pageRect.center.dy, closeTo(closed.top + visible / 2, 0.1));
        expect(tester.element(transcript), same(element));
      }
      tester.view.viewInsets = FakeViewPadding(bottom: closed.height - 100);
      await tester.pump();
      expect(tester.getSize(transcript).height, 100);
      tester.platformDispatcher.textScaleFactorTestValue = 1.8;
      addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
      tester.view.viewInsets = FakeViewPadding(bottom: closed.height - 240);
      await tester.pump();
      final largeType = tester.getRect(transcript);
      expect(largeType.height, lessThan(360));
      expect(largeType.top, closed.top);
      tester.platformDispatcher.clearTextScaleFactorTestValue();
      tester.view.viewInsets = const FakeViewPadding(bottom: 250);
      await tester.pump();
      await update(false);
      await tester.pump();
      expect(tester.element(transcript), same(element));
      final history = tester.getRect(transcript);
      expect(history.height, closed.height - 250);
      expect(history.top, closed.top);
      await tester.tapAt(Offset(history.center.dx, history.bottom - 4));
      expect(taps, 1);
      await update(true);
      tester.view.viewInsets = FakeViewPadding.zero;
      tester.view.physicalSize = const Size(844, 390);
      await tester.pump();
      final rotated = tester.getRect(transcript);
      expect(rotated.height, lessThanOrEqualTo(360));
      tester.view.viewInsets = const FakeViewPadding(bottom: 32);
      await tester.pump();
      final compact = tester.getRect(transcript);
      expect(compact.height, rotated.height);
      expect(compact.center.dy, closeTo(rotated.center.dy - 16, 0.1));
      tester.view.viewInsets = FakeViewPadding.zero;
      tester.view.physicalSize = const Size(260, 700);
      await tester.pump();
      final narrow = tester.getRect(transcript);
      tester.view.viewInsets = FakeViewPadding(bottom: narrow.height - 180);
      await tester.pump();
      expect(tester.getSize(transcript).height, 180);
      expect(tester.getTopLeft(transcript).dy, narrow.top);
      await tester.pumpWidget(const SizedBox());
    },
  );
}
