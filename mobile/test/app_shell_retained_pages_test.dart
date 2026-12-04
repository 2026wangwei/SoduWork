import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:soduwork_mobile/preview_main.dart';
import 'package:soduwork_mobile/screens/app_shell.dart';

void main() {
  testWidgets('the app shell retains its workspace and resource page stacks', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({});
    await tester.pumpWidget(const MobilePreview());
    await tester.pumpAndSettle();
    expect(find.byType(WorkspacePageStack), findsNWidgets(2));
  });

  testWidgets('keyboard insets resize only the visible workspace page', (
    tester,
  ) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);

    // Use the same Flutter surface controller as webview_flutter_android. The
    // mock is the Android end of the channel; count actual outgoing sizes.
    final sizes = <Size>[];
    var creations = 0;
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(SystemChannels.platform_views, (
      call,
    ) async {
      if (call.method == 'create') {
        creations++;
        return 1;
      }
      if (call.method == 'resize') {
        final size = Size(call.arguments['width'], call.arguments['height']);
        sizes.add(size);
        return {'width': size.width, 'height': size.height};
      }
      return null;
    });
    addTearDown(
      () => messenger.setMockMethodCallHandler(
        SystemChannels.platform_views,
        null,
      ),
    );
    final webView = PlatformViewLink(
      viewType: 'plugins.flutter.io/webview',
      surfaceFactory: (context, controller) => AndroidViewSurface(
        controller: controller as AndroidViewController,
        gestureRecognizers: const {},
        hitTestBehavior: PlatformViewHitTestBehavior.opaque,
      ),
      onCreatePlatformView: (params) =>
          PlatformViewsService.initSurfaceAndroidView(
              id: params.id,
              viewType: 'plugins.flutter.io/webview',
              layoutDirection: TextDirection.ltr,
            )
            ..addOnPlatformViewCreatedListener(params.onPlatformViewCreated)
            ..create(),
    );
    final resource = ValueNotifier(false);
    final focus = FocusNode();
    final editor = TextEditingController(text: 'kept draft');
    final historyKey = GlobalKey();
    final hiddenTabConstraints = <BoxConstraints>[];
    final pluginHeights = <double>[];
    addTearDown(resource.dispose);
    addTearDown(focus.dispose);
    addTearDown(editor.dispose);
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Column(
            children: [
              const SizedBox(height: 50),
              Expanded(
                child: ValueListenableBuilder<bool>(
                  valueListenable: resource,
                  builder: (context, showingPlugin, _) => WorkspacePageStack(
                    index: showingPlugin ? 1 : 0,
                    children: [
                      WorkspacePageStack(
                        index: 0,
                        children: [
                          TickerMode(
                            enabled: !showingPlugin,
                            child: Column(
                              children: [
                                Expanded(
                                  child: SizedBox(
                                    key: historyKey,
                                    child: webView,
                                  ),
                                ),
                                SizedBox(
                                  height: 60,
                                  child: TextField(
                                    controller: editor,
                                    focusNode: focus,
                                  ),
                                ),
                              ],
                            ),
                          ),
                          LayoutBuilder(
                            builder: (_, bounds) {
                              hiddenTabConstraints.add(bounds);
                              return const SizedBox.expand();
                            },
                          ),
                        ],
                      ),
                      if (showingPlugin)
                        LayoutBuilder(
                          builder: (_, bounds) {
                            pluginHeights.add(bounds.maxHeight);
                            return const SizedBox.expand();
                          },
                        )
                      else
                        const SizedBox.shrink(),
                    ],
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
    Future<void> frame() async {
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 17));
    }

    Future<void> setInset(double height) async {
      tester.view.viewInsets = FakeViewPadding(bottom: height);
      await frame();
    }

    await frame();
    final historyElement = historyKey.currentContext;
    focus.requestFocus();
    await frame();
    hiddenTabConstraints.clear();
    sizes.clear();
    for (final h in [20.0, 80.0, 160.0, 80.0, 0.0]) {
      await setInset(h);
    }
    expect(sizes.map((s) => s.height), [714, 654, 574, 654, 734]);
    expect(hiddenTabConstraints, isEmpty);
    expect(pluginHeights, isEmpty);
    expect(focus.hasFocus, isTrue);

    resource.value = true;
    await frame();
    expect(focus.hasFocus, isFalse);
    expect(TickerMode.valuesOf(historyElement!).enabled, isFalse);
    sizes.clear();
    // Navigation rebuilds this fixture's LayoutBuilder using its retained bounds.
    expect(hiddenTabConstraints.every((c) => c.maxHeight == 794), isTrue);
    hiddenTabConstraints.clear();
    pluginHeights.clear();
    for (final h in [20.0, 80.0, 160.0, 80.0, 0.0]) {
      await setInset(h);
    }
    expect(sizes, isEmpty);
    expect(hiddenTabConstraints, isEmpty);
    expect(pluginHeights, [774, 714, 634, 714, 794]);

    tester.view.physicalSize = const Size(844, 390);
    await setInset(100);
    expect(sizes, isEmpty);
    resource.value = false;
    await tester.pump();
    expect(tester.getSize(find.byKey(historyKey)), const Size(844, 180));
    await frame();
    expect(sizes, [const Size(844, 180)]);
    expect(creations, 1);
    expect(historyKey.currentContext, same(historyElement));
    expect(editor.text, 'kept draft');
    expect(focus.hasFocus, isFalse);
    expect(TickerMode.valuesOf(historyElement).enabled, isTrue);
    await tester.pumpWidget(const SizedBox());
    await frame();
  });
}
