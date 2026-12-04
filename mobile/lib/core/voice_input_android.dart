import 'dart:async';

import 'package:flutter/services.dart';

import 'voice_input.dart';

/// The native side owns one recognizer and tags every callback with its hold.
class AndroidSpeechInput
    implements VoiceInputEngine, VoiceInputFinalization, VoiceInputMeter {
  static const _channel = MethodChannel('soduwork/speech-services');
  static AndroidSpeechInput? _owner;
  static int _nextId = 0;
  final _levels = StreamController<double>.broadcast();
  @override
  Stream<double> get levels => _levels.stream;

  int? _id;
  bool _offline = false;

  @override
  bool get canFinishWhileStarting => _offline;

  @override
  Duration get finalizationTimeout => Duration(seconds: _offline ? 20 : 5);
  void Function()? _started, _ended, _interrupted;
  void Function(String text)? _transcript;
  void Function(VoiceInputFailure failure)? _error;

  @override
  VoiceInputAvailability get availability =>
      const VoiceInputAvailability(true, '使用设备语音识别');

  @override
  void start({
    String localeId = 'zh-CN',
    required void Function() onStarted,
    required void Function(String text) onTranscript,
    required void Function(VoiceInputFailure failure) onError,
    required void Function() onEnded,
    required void Function() onInterrupted,
  }) {
    if (_owner != null) {
      onError(const VoiceInputFailure('busy'));
      return;
    }
    final id = ++_nextId;
    _owner = this;
    _id = id;
    // Match the native Chinese capture path even if release beats "started".
    final language = localeId.split(RegExp('[-_]')).first.toLowerCase();
    _offline = language == 'zh' || language == 'cmn';
    _started = onStarted;
    _transcript = onTranscript;
    _error = onError;
    _ended = onEnded;
    _interrupted = onInterrupted;
    _channel.setMethodCallHandler(_receive);
    unawaited(_command('start', id, localeId));
  }

  Future<void> _command(String method, int id, [String? locale]) async {
    try {
      await _channel.invokeMethod<void>(method, {'id': id, 'locale': ?locale});
    } on PlatformException catch (error) {
      if (_id == id) _fail(error.code);
    } on MissingPluginException {
      if (_id == id) _fail('no-service');
    }
  }

  Future<void> _receive(MethodCall call) async {
    if (call.method != 'event' || _id == null) return;
    final args = call.arguments as Map;
    if (args['id'] != _id) return;
    final value = args['value'] as String?;
    switch (args['event']) {
      case 'started':
        _offline = value == 'offline';
        _started?.call();
      case 'level':
        final level = double.tryParse(value ?? '');
        if (level != null && level.isFinite) {
          _levels.add(level.clamp(0.0, 1.0));
        }
      case 'text':
        _transcript?.call(value ?? '');
      case 'done':
        final transcript = _transcript;
        final ended = _ended;
        _clear();
        transcript?.call(value ?? '');
        ended?.call();
      case 'error':
        _fail(value ?? 'unavailable');
      case 'interrupted':
        final interrupted = _interrupted;
        _clear();
        interrupted?.call();
    }
  }

  void _fail(String code) {
    final error = _error;
    _clear();
    error?.call(VoiceInputFailure(code));
  }

  void _clear() {
    if (_owner == this) {
      _owner = null;
      _channel.setMethodCallHandler(null);
    }
    _id = null;
    _started = _ended = _interrupted = null;
    _transcript = null;
    _error = null;
  }

  @override
  void stop() {
    final id = _id;
    if (id != null) unawaited(_command('stop', id));
  }

  @override
  void abort() {
    final id = _id;
    _clear();
    if (id != null) unawaited(_command('cancel', id));
  }

  @override
  void dispose() {
    abort();
    unawaited(_levels.close());
  }
}
