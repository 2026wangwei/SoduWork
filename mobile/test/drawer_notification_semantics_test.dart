import 'dart:ui' show SemanticsAction;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:soduwork_mobile/state/mobile_state.dart';
import 'package:soduwork_mobile/ui/drawer_account_footer.dart';

class _UnreadState extends MobileState {
  @override
  int? unreadMessageCount;
}

void main() {
  testWidgets('drawer notification button keeps its name when unread changes', (
    tester,
  ) async {
    final state = _UnreadState();
    addTearDown(state.dispose);
    var opened = 0;

    for (final count in [0, 2, 105, 0]) {
      state.unreadMessageCount = count;
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: DrawerAccountFooter(
              state: state,
              visible: true,
              preview: true,
              onAccount: () {},
              onSettings: () {},
              onNotifications: () => opened++,
            ),
          ),
        ),
      );
      final notification = find.byTooltip('通知');
      final data = tester.getSemantics(notification).getSemanticsData();
      expect(data.label, '通知');
      expect(data.value, count == 0 ? '' : '$count 条未读消息');
      expect(data.flagsCollection.isButton, isTrue);
      expect(data.hasAction(SemanticsAction.tap), isTrue);
      if (count > 0) {
        expect(find.text(count > 99 ? '99+' : '$count'), findsOneWidget);
      }
      await tester.tap(notification);
    }
    expect(opened, 4);
  });
}
