import 'dart:async';

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';

import '../core/held_voice_message.dart';
import '../core/voice_input.dart';
import '../core/voice_input_controller.dart';
import 'conversation_composer_controller.dart';
import 'conversation_composer_icon.dart';
import 'conversation_voice_feedback.dart';
import 'mobile_display_preferences.dart';
import 'mobile_haptics.dart';

/// Keeps the text editor mounted while the user holds the microphone.
/// Recognition may finish before the finger lifts; only a release can send.
class ConversationVoiceInput extends StatefulWidget {
  const ConversationVoiceInput({
    super.key,
    required this.controller,
    required this.enabled,
    required this.editor,
    this.engine,
  });

  final ConversationComposerController controller;
  final bool enabled;
  final Widget editor;
  final VoiceInputEngine? engine;

  @override
  State<ConversationVoiceInput> createState() => _ConversationVoiceInputState();
}

class _ConversationVoiceInputState extends State<ConversationVoiceInput>
    with WidgetsBindingObserver {
  late final _voice = VoiceInputController(
    engine: widget.engine,
    onTranscript: _result,
    onEmpty: () {
      setState(_reset);
      widget.controller.reportError(
        _english ? 'No speech detected. Try again.' : '没有识别到语音，请重试。',
      );
    },
    onInterrupted: () => setState(_reset),
  )..addListener(_changed);
  bool _voiceMode = false;
  HeldVoiceMessage? _session;
  Timer? _shortContact;
  final _touches = <int>{};
  bool _multipleTouches = false;
  bool get _holding => _session?.holding == true;
  bool get _buffersDuringStartup => switch (_voice.engine) {
    VoiceInputFinalization(:final canFinishWhileStarting) =>
      canFinishWhileStarting,
    _ => false,
  };
  bool get _cancelOnRelease => _session?.cancelOnRelease == true;
  bool get _english =>
      MobileDisplayScope.maybeOf(context)?.language == MobileLanguage.english;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  void _changed() {
    if (!mounted) return;
    if (_voice.status == VoiceInputStatus.failed) {
      _reset();
      if (_voice.failure?.useKeyboard == true) {
        _voiceMode = false;
        widget.controller.focusForTyping();
      }
      widget.controller.reportError(mobileText(context, _voice.message));
    }
    setState(() {});
  }

  void _reset() {
    _shortContact?.cancel();
    _shortContact = null;
    _session = null;
  }

  void _cancel() {
    _reset();
    _voice.cancel();
  }

  @override
  void didUpdateWidget(ConversationVoiceInput oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (_session != null &&
        (!widget.enabled ||
            !widget.controller.isCurrent(_session!.generation) ||
            widget.controller != oldWidget.controller)) {
      _cancel();
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed || _session == null) return;
    final starting = _voice.status == VoiceInputStatus.starting;
    _cancel();
    if (starting && state == AppLifecycleState.inactive) _retryAfterSetup();
  }

  void _retryAfterSetup() => widget.controller.reportError(
    _english
        ? 'When the microphone is ready, hold again to speak.'
        : '麦克风就绪后，请重新按住说话。',
  );

  void _toggleInput() {
    if (!widget.enabled || _session != null || _multipleTouches) return;
    final controller = widget.controller;
    if (controller.editor.text.isNotEmpty) return;
    final typing = _voiceMode;
    setState(() => _voiceMode = !typing);
    if (typing) {
      controller.focusForTyping();
    } else {
      controller.focus.unfocus();
    }
  }

  void _start(LongPressStartDetails event, {bool speechPad = false}) {
    final controller = widget.controller;
    if (!widget.enabled ||
        _session != null ||
        _multipleTouches ||
        controller.editor.text.isNotEmpty) {
      return;
    }
    controller.focus.unfocus();
    if (_voice.failure != null &&
        controller.error == mobileText(context, _voice.message)) {
      controller.reportError('');
    }
    _session = HeldVoiceMessage(
      generation: controller.generation,
      originY: event.globalPosition.dy,
    );
    // Capture the opening syllable, while keeping a brief press from sending.
    if (speechPad) {
      _shortContact = Timer(
        const Duration(milliseconds: 150),
        () => _shortContact = null,
      );
    }
    _voice.start(localeId: _english ? 'en-US' : 'zh-CN');
  }

  void _result(String text) {
    final ready = _session?.recognize(text);
    if (ready != null) _finish(ready);
  }

  void _finish(String text) {
    final generation = _session?.generation;
    setState(_reset);
    final controller = widget.controller;
    if (text.isEmpty ||
        generation == null ||
        !controller.isCurrent(generation) ||
        !widget.enabled ||
        controller.editor.text.isNotEmpty) {
      return;
    }
    controller.editor.value = TextEditingValue(
      text: text,
      selection: TextSelection.collapsed(offset: text.length),
    );
    controller.act('send-voice', value: text, dismissEditor: true);
  }

  void _release(LongPressEndDetails event) {
    final session = _session;
    if (session == null || !session.holding) return;
    if (_shortContact != null) {
      _cancel();
      return;
    }
    final y = event.globalPosition.dy;
    final ready = session.release(y);
    if (session.isCancelPosition(y)) {
      _cancel();
    } else if (_voice.status == VoiceInputStatus.starting &&
        !_buffersDuringStartup) {
      _cancel();
      _retryAfterSetup();
    } else if (ready != null) {
      _finish(ready);
    } else if (_voice.isActive) {
      setState(() {});
      _voice.stop();
    } else {
      setState(_reset);
    }
  }

  void _move(LongPressMoveUpdateDetails move) {
    final session = _session;
    if (session == null || !session.holding) return;
    final cancel = session.isCancelPosition(move.globalPosition.dy);
    if (cancel != session.cancelOnRelease) {
      if (cancel) MobileHaptics.selection(context);
      setState(() => session.cancelOnRelease = cancel);
    }
  }

  // Keep tracking the held finger if it leaves the pad to cancel. Another
  // finger anywhere on the screen makes this hold ambiguous until both lift.
  void _trackTouch(PointerDownEvent event) {
    if (_touches.isEmpty) {
      GestureBinding.instance.pointerRouter.addGlobalRoute(_observeTouch);
    }
    _touches.add(event.pointer);
  }

  void _observeTouch(PointerEvent event) {
    if (event is PointerDownEvent) {
      _touches.add(event.pointer);
      if (_touches.length > 1) {
        _multipleTouches = true;
        if (_holding) _cancel();
      }
    } else if (event is PointerUpEvent || event is PointerCancelEvent) {
      if (!_touches.remove(event.pointer)) return;
      if (event is PointerCancelEvent && _holding) _cancel();
      if (_touches.isEmpty) {
        GestureBinding.instance.pointerRouter.removeGlobalRoute(_observeTouch);
        _multipleTouches = false;
      }
    }
  }

  Widget _gesture(Widget child, {VoidCallback? tap}) => RawGestureDetector(
    behavior: HitTestBehavior.opaque,
    gestures: {
      if (tap != null)
        TapGestureRecognizer:
            GestureRecognizerFactoryWithHandlers<TapGestureRecognizer>(
              () => TapGestureRecognizer(debugOwner: this),
              (recognizer) {
                recognizer.gestureSettings = MediaQuery.maybeGestureSettingsOf(
                  context,
                );
                recognizer.onTap = tap;
              },
            ),
      LongPressGestureRecognizer:
          GestureRecognizerFactoryWithHandlers<LongPressGestureRecognizer>(
            () => LongPressGestureRecognizer(
              debugOwner: this,
              duration: tap == null ? kPressTimeout : kLongPressTimeout,
            ),
            (recognizer) {
              recognizer.gestureSettings = MediaQuery.maybeGestureSettingsOf(
                context,
              );
              recognizer.onLongPressStart = (event) =>
                  _start(event, speechPad: tap == null);
              recognizer.onLongPressMoveUpdate = _move;
              recognizer.onLongPressEnd = _release;
            },
          ),
    },
    child: child,
  );

  @override
  Widget build(
    BuildContext context,
  ) => ValueListenableBuilder<TextEditingValue>(
    valueListenable: widget.controller.editor,
    builder: (context, value, _) {
      final available = widget.enabled && value.text.isEmpty;
      final colors = Theme.of(context).colorScheme;
      final pending = _session != null;
      final showHold = available && (_voiceMode || pending);
      final label = _cancelOnRelease
          ? (_english ? 'Release to cancel' : '松开取消')
          : _holding && _voice.status == VoiceInputStatus.starting
          ? (_english ? 'Opening microphone…' : '正在打开麦克风…')
          : _holding
          ? (_english ? 'Release to send · Slide up to cancel' : '松开发送 · 上滑取消')
          : pending
          ? (_english ? 'Transcribing…' : '正在识别…')
          : (_english ? 'Hold to speak' : '按住说话');
      return Listener(
        onPointerDown: _trackTouch,
        child: Stack(
          children: [
            Row(
              children: [
                Expanded(
                  child: Stack(
                    alignment: Alignment.center,
                    children: [
                      Offstage(offstage: showHold, child: widget.editor),
                      if (showHold)
                        _gesture(
                          Container(
                            constraints: const BoxConstraints(minHeight: 44),
                            width: double.infinity,
                            alignment: Alignment.center,
                            decoration: BoxDecoration(
                              borderRadius: BorderRadius.circular(12),
                              color: _holding
                                  ? (_cancelOnRelease
                                        ? colors.errorContainer
                                        : colors.primaryContainer)
                                  : null,
                            ),
                            child: Text(
                              _holding
                                  ? (_english ? 'Hold to speak' : '按住说话')
                                  : label,
                              textAlign: TextAlign.center,
                              style: TextStyle(
                                fontWeight: FontWeight.w600,
                                color: _cancelOnRelease
                                    ? colors.onErrorContainer
                                    : colors.onSurface,
                              ),
                            ),
                          ),
                        ),
                    ],
                  ),
                ),
                if (available)
                  Semantics(
                    button: true,
                    label: _voiceMode
                        ? (_english ? 'Keyboard' : '切换键盘')
                        : (_english ? 'Voice input' : '语音输入'),
                    child: _gesture(
                      SizedBox.square(
                        dimension: 44,
                        child: Center(
                          child: IconTheme.merge(
                            data: IconThemeData(color: colors.onSurfaceVariant),
                            child: ConversationComposerIcon(
                              node: _voiceMode
                                  ? const {'icon': 'keyboard'}
                                  : const {'icon': 'voice'},
                              size: 27,
                            ),
                          ),
                        ),
                      ),
                      tap: _toggleInput,
                    ),
                  ),
              ],
            ),
            ConversationVoiceFeedback(
              visible: _holding,
              cancel: _cancelOnRelease,
              label: label,
              transcript: _session?.finalTranscript ?? _voice.transcript,
              levels: switch (_voice.engine) {
                VoiceInputMeter(:final levels) => levels,
                _ => null,
              },
            ),
          ],
        ),
      );
    },
  );

  @override
  void dispose() {
    _shortContact?.cancel();
    if (_touches.isNotEmpty) {
      GestureBinding.instance.pointerRouter.removeGlobalRoute(_observeTouch);
    }
    WidgetsBinding.instance.removeObserver(this);
    _voice.removeListener(_changed);
    _voice.dispose();
    super.dispose();
  }
}
