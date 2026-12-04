import 'dart:convert';
import 'soduwork_api.dart';
import 'dart:math';
import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// Matches the PC sidebar's project organization, never task execution state.
/// The Hub owns synchronized projects; local storage is an offline cache.
class ConversationProject {
  final String id, name;
  final List<String> chatIds;
  const ConversationProject(this.id, this.name, this.chatIds);
  Map<String, dynamic> toJson() => {
    'id': id,
    'name': name,
    'chatIds': chatIds,
    'folders': <String>[],
    'collapsed': false,
    'businessProjectId': '',
  };
}

class ConversationProjects {
  final String storageKey;
  final SoduWorkApi? api;
  final bool Function()? isCurrent;
  bool _supportsEmptyProjects = false;
  static final changes = ValueNotifier<int>(0);
  static final _writes = <String, Future<void>>{};
  ConversationProjects(String hub, String owner, {this.api, this.isCurrent})
    : storageKey = owner.isEmpty
          ? ''
          : 'soduwork.mobile.sidebar.v1.${base64Url.encode(utf8.encode(jsonEncode([hub, owner])))}';

  void _checkScope() {
    if (isCurrent?.call() == false) {
      throw const FormatException('账号或电脑已切换，请重新打开项目。');
    }
  }

  Future<List<ConversationProject>> read() => _read();

  Future<List<ConversationProject>> _read({Map<String, int>? revisions}) async {
    _checkScope();
    if (storageKey.isEmpty) throw const FormatException('请先登录账号');
    if (api != null) {
      final data = await api!.conversationProjects();
      _checkScope();
      var items = (data['items'] as List).cast<Map<String, dynamic>>();
      final prefs = await SharedPreferences.getInstance();
      _supportsEmptyProjects = data['supportsEmptyProjects'] == true;
      // Only replay an explicitly saved empty draft, never an ordinary cache.
      if (_supportsEmptyProjects && _emptyProjects(prefs).isNotEmpty) {
        items = await _publishDrafts(prefs, items);
      }
      // Server results are authoritative. Reading must never recreate deleted
      // projects or upload stale member references from an offline cache.
      _checkScope();
      revisions?.addEntries(
        items.map(
          (item) => MapEntry(item['id'] as String, item['revision'] as int),
        ),
      );
      final snapshot = jsonEncode({
        'version': 1,
        'projects': items
            .where((r) => r['deleted'] != true)
            .map(
              (r) => {
                'id': r['id'],
                'name': r['name'],
                'chatIds': r['chatIds'],
              },
            )
            .followedBy(
              _emptyProjects(prefs).entries
                  .where((draft) {
                    final remote = items
                        .where((item) => item['id'] == draft.key)
                        .firstOrNull;
                    return remote == null ||
                        (remote['deleted'] == true &&
                            remote['revision'] == draft.value['revision']);
                  })
                  .map(
                    (draft) => {
                      'id': draft.key,
                      'name': draft.value['name'],
                      'chatIds': <String>[],
                    },
                  ),
            )
            .toList(),
      });
      await prefs.setString(storageKey, snapshot);
      _checkScope();
      return _decodeRows(snapshot);
    }
    return _readCache();
  }

  // Only explicitly created empty groups belong here. A missing cloud row
  // must never turn an old synchronized project into a local draft.
  Map<String, dynamic> _emptyProjects(SharedPreferences prefs) =>
      jsonDecode(prefs.getString('$storageKey:emptyProjects') ?? '{}')
          as Map<String, dynamic>;

  Future<List<Map<String, dynamic>>> _publishDrafts(
    SharedPreferences prefs,
    List<Map<String, dynamic>> items,
  ) async {
    final drafts = _emptyProjects(prefs);
    final directory = {for (final row in items) row['id'] as String: row};
    for (final entry in drafts.entries.toList()) {
      _checkScope();
      final draft = entry.value;
      final row = directory[entry.key];
      if ((row == null && draft['revision'] == 0) ||
          (row?['deleted'] == true && row?['revision'] == draft['revision'])) {
        try {
          directory[entry.key] = await api!.saveConversationProject(entry.key, {
            'name': draft['name'],
            'revision': draft['revision'],
            'deleted': false,
            'chatIds': <String>[],
            'keepEmpty': true,
          });
        } on ApiFailure catch (error) {
          if (error.status != 409) rethrow;
          // Another device or reader won the race. Do not retry this write.
          final fresh = await api!.conversationProjects();
          _checkScope();
          return (fresh['items'] as List).cast<Map<String, dynamic>>();
        }
      }
      _checkScope();
      final latest = _emptyProjects(prefs);
      if (jsonEncode(latest[entry.key]) == jsonEncode(draft)) {
        latest.remove(entry.key);
        await prefs.setString('$storageKey:emptyProjects', jsonEncode(latest));
      }
    }
    return directory.values.toList();
  }

  Future<List<ConversationProject>> _readCache() async {
    if (storageKey.isEmpty) throw const FormatException('请先登录账号');
    final raw = (await SharedPreferences.getInstance()).getString(storageKey);
    return raw == null ? [] : _decodeRows(raw);
  }

  List<ConversationProject> _decodeRows(String raw) {
    final data = jsonDecode(raw);
    if (data is! Map || data['version'] != 1 || data['projects'] is! List) {
      throw const FormatException('项目分组无法读取，原数据已保留');
    }
    final rows = <ConversationProject>[];
    final seen = <String>{};
    for (final row in data['projects']) {
      if (row is! Map ||
          row['id'] is! String ||
          row['name'] is! String ||
          row['chatIds'] is! List ||
          !seen.add(row['id'])) {
        throw const FormatException('项目分组格式不正确，原数据已保留');
      }
      rows.add(
        ConversationProject(
          row['id'],
          row['name'],
          List<String>.unmodifiable((row['chatIds'] as List).cast<String>()),
        ),
      );
    }
    return rows;
  }

  Future<void> _change(void Function(List<ConversationProject>) change) {
    if (storageKey.isEmpty) {
      return Future.error(const FormatException('请先登录账号'));
    }
    final operation = (_writes[storageKey] ?? Future<void>.value()).then((
      _,
    ) async {
      final revisions = <String, int>{};
      final rows = await _read(revisions: revisions);
      _checkScope();
      final before = {for (final row in rows) row.id: row};
      change(rows);
      if (api != null) {
        for (final row in rows) {
          for (final id in row.chatIds) {
            if (before[row.id]?.chatIds.contains(id) ?? false) continue;
            if (id.startsWith('account:pc-') ||
                id.startsWith('pc-') ||
                id.startsWith('member:')) {
              throw const FormatException('这条电脑会话尚未同步到账号，请先在电脑端整理。');
            }
          }
        }
        final prefs = await SharedPreferences.getInstance();

        for (final id in {...before.keys, ...rows.map((r) => r.id)}) {
          final matches = rows.where((r) => r.id == id);
          final after = matches.isEmpty ? null : matches.first;
          final previous = before[id];
          if (jsonEncode(previous?.toJson()) == jsonEncode(after?.toJson())) {
            continue;
          }
          final body = <String, dynamic>{
            'name': after?.name ?? previous!.name,
            'revision': revisions[id] ?? 0,
            if (_supportsEmptyProjects) 'keepEmpty': true,
            'deleted': after == null,
          };
          if (after != null && !listEquals(previous?.chatIds, after.chatIds)) {
            body['chatIds'] = after.chatIds;
          }
          _checkScope();
          final drafts = _emptyProjects(prefs);
          final local = drafts[id];
          final localOnly =
              local != null && (revisions[id] ?? 0) == local['revision'];
          if (!_supportsEmptyProjects &&
              localOnly &&
              (after == null || after.chatIds.isEmpty)) {
            if (after == null) {
              drafts.remove(id);
            } else {
              drafts[id] = {'name': after.name, 'revision': local['revision']};
            }
          } else {
            try {
              final result = await api!.saveConversationProject(id, body);
              if (after != null &&
                  after.chatIds.isEmpty &&
                  result['deleted'] == true) {
                drafts[id] = {
                  'name': after.name,
                  'revision': result['revision'],
                };
              } else {
                drafts.remove(id);
              }
            } on ApiFailure catch (error) {
              if (previous != null ||
                  after == null ||
                  after.chatIds.isNotEmpty ||
                  error.status != 422 ||
                  error.message != '只有包含云端会话的分组才会同步') {
                rethrow;
              }
              drafts[id] = {'name': after.name, 'revision': 0};
            }
          }
          _checkScope();
          if (!await prefs.setString(
            '$storageKey:emptyProjects',
            jsonEncode(drafts),
          )) {
            throw StateError('项目未保存，请重试');
          }
        }
      }
      if (!await (await SharedPreferences.getInstance()).setString(
        storageKey,
        jsonEncode({
          'version': 1,
          'projects': rows.map((r) => r.toJson()).toList(),
        }),
      )) {
        throw StateError('项目未保存，请重试');
      }
      changes.value++;
    });
    late final Future<void> pending;
    void release() {
      if (identical(_writes[storageKey], pending)) {
        _writes.remove(storageKey);
      }
    }

    pending = operation.then<void>(
      (_) => release(),
      onError: (Object _, StackTrace _) {
        release();
        if (isCurrent?.call() != false) changes.value++;
      },
    );
    _writes[storageKey] = pending;
    return operation;
  }

  Future<void> save(String name, {String? id}) async {
    if (id == null) {
      await create(name);
    } else {
      await _save(name, id, create: false);
    }
  }

  Future<String> create(String name) async {
    final id =
        'project-${DateTime.now().microsecondsSinceEpoch}-${Random.secure().nextInt(1 << 30)}';
    await _save(name, id, create: true);
    return id;
  }

  Future<void> _save(String name, String id, {required bool create}) =>
      _change((rows) {
        name = name.trim();
        if (name.isEmpty || name.runes.length > 80) {
          throw const FormatException('项目名称需要1至80个字');
        }
        if (rows.any(
          (r) => r.id != id && r.name.toLowerCase() == name.toLowerCase(),
        )) {
          throw const FormatException('已有同名项目，请换一个名称');
        }
        if (create) {
          if (rows.length >= 100) throw const FormatException('最多创建100个项目');
          rows.add(ConversationProject(id, name, const []));
        } else {
          final i = rows.indexWhere((r) => r.id == id);
          if (i < 0) throw const FormatException('项目已移除，请刷新');
          rows[i] = ConversationProject(id, name, rows[i].chatIds);
        }
      });

  Future<void> assign(
    String id,
    List<String> chats, {
    List<String>? expectedChatIds,
    Map<String, Set<String>> equivalentIds = const {},
  }) => _change((rows) {
    if (!rows.any((r) => r.id == id)) throw const FormatException('项目已移除，请刷新');
    if (expectedChatIds != null &&
        !setEquals(
          expectedChatIds.toSet(),
          rows.firstWhere((r) => r.id == id).chatIds.toSet(),
        )) {
      throw const FormatException('项目已在其他设备更新，请刷新后重新整理。');
    }
    final unique = chats.toSet().toList();
    if (unique.length > 1000) throw const FormatException('单个项目最多整理1000个会话');
    for (var i = 0; i < rows.length; i++) {
      final r = rows[i];
      rows[i] = ConversationProject(
        r.id,
        r.name,
        r.id == id
            ? unique
            : r.chatIds
                  .where(
                    (c) => !unique.any(
                      (id) =>
                          id == c || (equivalentIds[id]?.contains(c) ?? false),
                    ),
                  )
                  .toList(),
      );
    }
  });

  /// Move one logical conversation without replacing other project members.
  Future<void> moveChat(String? target, String? chatId, Set<String> aliases) =>
      _change((rows) {
        if (target != null && !rows.any((r) => r.id == target)) {
          throw const FormatException('项目已移除，请刷新');
        }
        if (target != null &&
            (chatId == null ||
                chatId.startsWith('account:pc-') ||
                chatId.startsWith('member:'))) {
          throw const FormatException('这条电脑会话尚未同步到账号，请先在电脑端整理。');
        }
        for (var i = 0; i < rows.length; i++) {
          final row = rows[i];
          final ids = row.chatIds.where((id) => !aliases.contains(id)).toList();
          if (row.id == target) ids.add(chatId!);
          rows[i] = ConversationProject(row.id, row.name, ids.toSet().toList());
        }
      });

  Future<void> remove(String id) =>
      _change((rows) => rows.removeWhere((r) => r.id == id));
}
