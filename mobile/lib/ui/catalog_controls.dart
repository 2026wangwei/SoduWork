import 'dart:math' as math;
import 'package:flutter/material.dart';
import '../core/plugin_presentation.dart';

import 'mobile_display_preferences.dart';
import 'mobile_outline_icon.dart';

double catalogControlHeight(BuildContext context) =>
    math.max(44, MediaQuery.textScalerOf(context).scale(14) * 1.5 + 12);

class CatalogSearchField extends StatelessWidget {
  const CatalogSearchField({
    super.key,
    required this.controller,
    required this.hint,
    this.onChanged,
    this.onSubmitted,
    this.maxLength,
    this.trailing,
  });

  final TextEditingController controller;
  final String hint;
  final ValueChanged<String>? onChanged;
  final ValueChanged<String>? onSubmitted;
  final int? maxLength;
  final Widget? trailing;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), colors = theme.colorScheme;
    final border = OutlineInputBorder(
      borderRadius: BorderRadius.circular(10),
      borderSide: BorderSide.none,
    );
    return ValueListenableBuilder<TextEditingValue>(
      valueListenable: controller,
      builder: (context, value, _) => TextField(
        controller: controller,
        textAlignVertical: TextAlignVertical.center,
        maxLength: maxLength,
        style: theme.textTheme.bodyMedium?.copyWith(fontSize: 14),
        textInputAction: TextInputAction.search,
        keyboardAppearance: theme.brightness,
        onChanged: onChanged,
        onSubmitted: onSubmitted,
        decoration: InputDecoration(
          constraints: BoxConstraints.tightFor(
            height: catalogControlHeight(context),
          ),
          hintText: mobileText(context, hint),
          hintStyle: theme.textTheme.bodyMedium?.copyWith(
            color: colors.onSurfaceVariant,
          ),
          isDense: true,
          filled: true,
          fillColor: colors.surfaceContainerLow,
          contentPadding: const EdgeInsets.symmetric(
            horizontal: 12,
            vertical: 6,
          ),
          border: border,
          enabledBorder: border,
          focusedBorder: border.copyWith(
            borderSide: BorderSide(color: colors.primary, width: 1.5),
          ),
          prefixIconConstraints: const BoxConstraints(
            minWidth: 34,
            minHeight: 38,
          ),
          prefixIcon: MobileOutlineIcon(
            Icons.search,
            size: 18,
            color: colors.onSurfaceVariant,
          ),
          suffixIconConstraints: const BoxConstraints(
            minWidth: 38,
            minHeight: 38,
          ),
          suffixIcon: trailing == null && value.text.isEmpty
              ? null
              : Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    if (value.text.isNotEmpty)
                      IconButton(
                        visualDensity: VisualDensity.compact,
                        tooltip: mobileText(context, '清空搜索'),
                        icon: const MobileOutlineIcon(
                          Icons.close_rounded,
                          size: 17,
                        ),
                        onPressed: () {
                          controller.clear();
                          onChanged?.call('');
                        },
                      ),
                    ?trailing,
                  ],
                ),
          counterText: '',
        ),
      ),
    );
  }
}

class PluginOriginMenu extends StatelessWidget {
  const PluginOriginMenu({
    super.key,
    required this.value,
    required this.items,
    required this.onChanged,
  });
  final PluginOrigin? value;
  final Iterable<Map<String, dynamic>> items;
  final ValueChanged<PluginOrigin?> onChanged;

  @override
  Widget build(BuildContext context) {
    final options = items.map(pluginOrigin).whereType<PluginOrigin>().toSet();
    if (options.length < 2 && value == null) return const SizedBox.shrink();
    final colors = Theme.of(context).colorScheme;
    return PopupMenuButton<String>(
      tooltip: mobileText(context, '筛选插件来源'),
      initialValue: value?.name ?? 'all',
      onSelected: (key) =>
          onChanged(key == 'all' ? null : PluginOrigin.values.byName(key)),
      itemBuilder: (_) => [
        CheckedPopupMenuItem(
          value: 'all',
          checked: value == null,
          child: Text(mobileText(context, '全部来源')),
        ),
        for (final origin in PluginOrigin.values)
          if (options.contains(origin) || value == origin)
            CheckedPopupMenuItem(
              value: origin.name,
              checked: value == origin,
              child: Text(mobileText(context, origin.label)),
            ),
      ],
      child: Container(
        constraints: const BoxConstraints(
          minWidth: 42,
          minHeight: 38,
          maxWidth: 96,
        ),
        padding: const EdgeInsets.symmetric(horizontal: 7),
        alignment: Alignment.center,
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (value != null)
              Flexible(
                child: Text(
                  mobileText(context, value!.label),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(color: colors.primary, fontSize: 12),
                ),
              ),
            Icon(
              Icons.filter_list_rounded,
              size: 18,
              color: value == null ? colors.onSurfaceVariant : colors.primary,
            ),
          ],
        ),
      ),
    );
  }
}

class CatalogSourceOption extends StatelessWidget {
  const CatalogSourceOption({
    super.key,
    required this.label,
    required this.selected,
    required this.onPressed,
  });

  final String label;
  final bool selected;
  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), colors = theme.colorScheme;
    return ChoiceChip(
      selected: selected,
      onSelected: onPressed == null ? null : (_) => onPressed!(),
      showCheckmark: true,
      checkmarkColor: colors.onPrimaryContainer,
      color: WidgetStateProperty.resolveWith(
        (states) => states.contains(WidgetState.selected)
            ? colors.primaryContainer
            : colors.surfaceContainerLow,
      ),
      side: BorderSide(
        color: selected ? colors.primary : colors.outlineVariant,
      ),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
      materialTapTargetSize: MaterialTapTargetSize.padded,
      labelPadding: const EdgeInsets.symmetric(horizontal: 3),
      label: Text(
        mobileText(context, label),
        maxLines: 1,
        style: theme.textTheme.labelMedium?.copyWith(
          fontWeight: selected ? FontWeight.w600 : FontWeight.w500,
          color: selected
              ? colors.onPrimaryContainer
              : onPressed == null
              ? colors.onSurface.withValues(alpha: .38)
              : colors.onSurfaceVariant,
        ),
      ),
    );
  }
}
