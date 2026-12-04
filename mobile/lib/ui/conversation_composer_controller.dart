import 'dart:async';
import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';
import '../core/work_file_picker.dart';
import 'composer_file_payload.dart';

/// A presentation channel for the existing conversation controller. It never
/// creates a session, chooses permissions or submits a Hub request itself.
class ConversationComposerController extends ChangeNotifier {
  ConversationComposerController({required this.send, this.pickAttachments}) {
    editor.addListener(_edited);
  }
  final Future<void> Function(Map<String, dynamic>) send;
  final Future<List<XFile>> Function(String source)? pickAttachments;
  bool Function(String, Rect)? openWebAttachment;
  final editor = TextEditingController();
  final focus = FocusNode(debugLabel: 'mobile-conversation-editor');
  Map<String, dynamic>? view;
  String error = '';
  int _edit = 0, _version = 0, _generation = 0;
  bool _applying = false,
      _dirty = false,
      _disposed = false,
      _restorePending = false;
  Timer? _timer;
  Future<void>? _flight;
  bool _filesBusy = false;
  bool _allowPageFocus = true;
  int _stopSequence = 0;
  ({int sequence, String id})? _pendingStop;
  Timer? _stopTimeout;
  bool get stopPending => _pendingStop != null;
  int get generation => _generation;
  bool isCurrent(int value) => !_disposed && value == _generation;

  void focusForTyping() {
    if (!editor.selection.isValid) {
      _applying = true;
      try {
        editor.selection = TextSelection.collapsed(offset: editor.text.length);
      } finally {
        _applying = false;
      }
    }
    focus.requestFocus();
  }

  void reportError(String message) {
    if (_disposed) return;
    error = message;
    notifyListeners();
  }

  static List<Map<String, dynamic>> rows(dynamic value) => value is List
      ? value.whereType<Map>().map((v) => Map<String, dynamic>.from(v)).toList()
      : [];

  Future<Object?> receive(String method, Map<String, dynamic> value) async {
    if (_disposed) return null;
    if (method == 'composerView') {
      final version = value['version'];
      if (version is! int || version <= _version || value['text'] is! String) {
        return null;
      }
      _version = version;
      view =
          value.containsKey('recentPhotoSet') &&
              !value.containsKey('recentPhotos') &&
              view?['recentPhotoSet'] == value['recentPhotoSet']
          ? {...value, 'recentPhotos': view?['recentPhotos']}
          : value;
      final pendingStop = _pendingStop;
      if (pendingStop != null) {
        final stillStoppable = rows(value['toolbar']).any(
          (row) =>
              row['slot'] == 'send' &&
              row['id'] == pendingStop.id &&
              row['stop'] == true &&
              row['disabled'] != true &&
              row['busy'] != true,
        );
        if (!stillStoppable || value['stopRequest'] == pendingStop.sequence) {
          _clearPendingStop();
        }
      }
      if (_restorePending) {
        _restorePending = false;
        _edit = (value['edit'] as int? ?? 0) + 1;
        _dirty = true;
        unawaited(flush());
      }
      // Old bridge responses must never replace a newer local edit or IME range.
      if (value['edit'] == _edit &&
          !(editor.value.composing.isValid &&
              !editor.value.composing.isCollapsed)) {
        final text = value['text'] as String;
        if (editor.text != text) {
          final start = (value['selectionStart'] as int? ?? text.length).clamp(
            0,
            text.length,
          );
          final end = (value['selectionEnd'] as int? ?? start).clamp(
            0,
            text.length,
          );
          _applying = true;
          editor.value = TextEditingValue(
            text: text,
            selection: TextSelection(baseOffset: start, extentOffset: end),
          );
          _applying = false;
        }
      }
      notifyListeners();
    } else if (method == 'composerFocus') {
      if (view != null && _allowPageFocus) focus.requestFocus();
    } else if (method == 'composerFiles') {
      final source = value['source']?.toString() ?? 'files';
      if (!['files', 'gallery', 'camera'].contains(source)) {
        throw ArgumentError('附件来源不正确');
      }
      final generation = _generation;
      if (_filesBusy) throw StateError('文件正在添加，请稍后再试。');
      if (view == null || view?['disabled'] == true) {
        return {'files': <Object>[]};
      }
      _filesBusy = true;
      try {
        final files =
            await (pickAttachments?.call(source) ?? _pickFiles(source));
        if (!isCurrent(generation)) return {'files': <Object>[]};
        final encoded = await encodeComposerFiles(
          files,
          isCurrent: () => isCurrent(generation),
        );
        return isCurrent(generation)
            ? {'files': encoded}
            : {'files': <Object>[]};
      } finally {
        if (isCurrent(generation)) _filesBusy = false;
      }
    }
    return {'ok': true};
  }

  static Future<List<XFile>> _pickFiles(String source) async {
    if (source == 'gallery') return ImagePicker().pickMultiImage(limit: 20);
    if (source == 'camera') {
      final photo = await ImagePicker().pickImage(source: ImageSource.camera);
      return [?photo];
    }
    return pickWorkFiles();
  }

  void _edited() {
    if (_applying || _disposed || view == null) return;
    _edit++;
    _dirty = true;
    _timer ??= Timer(const Duration(milliseconds: 16), () {
      _timer = null;
      unawaited(flush());
    });
  }

  Future<void> flush() async {
    final generation = _generation;
    _timer?.cancel();
    _timer = null;
    if (_flight != null) {
      try {
        await _flight;
      } catch (_) {
        /* The original flush reports failure. */
      }
    }
    if (_disposed || generation != _generation || !_dirty) return;
    _dirty = false;
    final value = editor.value;
    final operation = send({
      'event': 'composer-command',
      'action': 'edit',
      'edit': _edit,
      'text': value.text,
      'start': value.selection.isValid
          ? value.selection.start
          : value.text.length,
      'end': value.selection.isValid ? value.selection.end : value.text.length,
      'composing': value.composing.isValid && !value.composing.isCollapsed,
    });
    _flight = operation;
    try {
      await operation;
    } catch (_) {
      if (!_disposed && generation == _generation) {
        error = '输入同步未完成，内容已保留，请重试。';
        _dirty = true;
        notifyListeners();
      }
      return;
    } finally {
      if (identical(_flight, operation)) _flight = null;
    }
    if (!_disposed && generation == _generation && error.isNotEmpty) {
      error = '';
      notifyListeners();
    }
    if (!_disposed && generation == _generation && _dirty) await flush();
  }

  void dismissKeyboard() {
    _allowPageFocus = false;
    focus.unfocus();
  }

  void touchTranscript() {
    if (focus.hasFocus) {
      dismissKeyboard();
    } else {
      // A deliberate action such as editing a message may ask for the editor.
      _allowPageFocus = true;
    }
  }

  Future<void> act(
    String action, {
    String? id,
    String? value,
    bool dismissEditor = false,
  }) async {
    // The desktop transcript can asynchronously request focus after sending.
    // Only a subsequent user action should bring back the mobile keyboard.
    if (dismissEditor) {
      dismissKeyboard();
    } else if (action == 'click' || action == 'quick') {
      _allowPageFocus = true;
    }
    final generation = _generation;
    // Opening a list only changes presentation. Edits keep their own delivery
    // order; selecting a row or creating an item still waits for the draft.
    final opensCatalog =
        action == 'quick' &&
        id != null &&
        rows(view?['quickActions']).any(
          (row) =>
              row['id'] == id &&
              row['slot'] == 'list' &&
              row['disabled'] != true &&
              const {
                'plugin',
                'requirement',
                'automation',
              }.contains(row['group']),
        );
    if (action != 'stop' && !opensCatalog) {
      await flush();
      if (_dirty) return;
    }
    if (_disposed || generation != _generation || view == null) return;
    final isStop = action == 'stop';
    int? stopRequest;
    if (isStop) {
      if (_pendingStop != null ||
          id == null ||
          !rows(view?['toolbar']).any(
            (row) =>
                row['slot'] == 'send' &&
                row['id'] == id &&
                row['stop'] == true &&
                row['disabled'] != true &&
                row['busy'] != true,
          )) {
        return;
      }
      stopRequest = ++_stopSequence;
      _pendingStop = (sequence: stopRequest, id: id);
      // Acknowledging command delivery does not confirm the button's state.
      // If the WebView cannot publish again, let the user retry after its IPC timeout.
      _stopTimeout = Timer(const Duration(seconds: 8), () {
        _clearPendingStop();
        error = '停止状态尚未确认，请核对后重试。';
        notifyListeners();
      });
      notifyListeners();
    }
    try {
      error = '';
      await send({
        'event': 'composer-command',
        'action': action,
        if (isStop) 'stopRequest': stopRequest,
        'id': ?id,
        'value': ?value,
      });
    } catch (_) {
      if (!_disposed && generation == _generation) {
        if (isStop) {
          if (_pendingStop?.sequence != stopRequest) return;
          _clearPendingStop();
        }
        error = '操作未完成，请重试。';
        notifyListeners();
      }
    }
  }

  static Future<List<Map<String, String>>> encodeFiles(List<XFile> files) =>
      encodeComposerFiles(files);

  Future<void> addFiles(List<XFile> files, {String? actionId}) async {
    final generation = _generation;
    if (_disposed || view == null || view?['disabled'] == true) return;
    if (_filesBusy) {
      reportError('文件正在添加，请稍后再试。');
      return;
    }
    _filesBusy = true;
    try {
      final encoded = await encodeComposerFiles(
        files,
        isCurrent: () => isCurrent(generation),
      );
      await flush();
      if (!isCurrent(generation) || view == null || view?['disabled'] == true) {
        return;
      }
      await send({
        'event': 'composer-command',
        'action': 'files',
        'files': encoded,
        'actionId': ?actionId,
      });
    } catch (failure) {
      if (!_disposed && generation == _generation) {
        error = failure.toString();
        notifyListeners();
      }
    } finally {
      if (isCurrent(generation)) _filesBusy = false;
    }
  }

  void _clearPendingStop() {
    _stopTimeout?.cancel();
    _stopTimeout = null;
    _pendingStop = null;
  }

  void reset() {
    _clearPendingStop();
    _restorePending =
        _restorePending || (view != null && (_dirty || _flight != null));
    _generation++;
    _filesBusy = false;
    _allowPageFocus = true;
    _timer?.cancel();
    _timer = null;
    _version = 0;
    _edit = 0;
    _dirty = false;
    _flight = null;
    view = null;
    focus.unfocus();
    notifyListeners();
  }

  @override
  void dispose() {
    _clearPendingStop();
    _disposed = true;
    _generation++;
    _timer?.cancel();
    editor.dispose();
    focus.dispose();
    super.dispose();
  }
}
