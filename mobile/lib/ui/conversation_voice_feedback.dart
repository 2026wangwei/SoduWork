import 'dart:async';

import 'package:flutter/material.dart';

/// Paints above the composer without moving it or intercepting the held finger.
class ConversationVoiceFeedback extends StatefulWidget {
  const ConversationVoiceFeedback({
    super.key,
    required this.visible,
    required this.cancel,
    required this.label,
    required this.transcript,
    required this.levels,
  });

  final bool visible;
  final bool cancel;
  final String label;
  final String transcript;
  final Stream<double>? levels;

  @override
  State<ConversationVoiceFeedback> createState() =>
      _ConversationVoiceFeedbackState();
}

class _ConversationVoiceFeedbackState extends State<ConversationVoiceFeedback> {
  final _overlay = OverlayPortalController()..show();

  @override
  Widget build(BuildContext context) => OverlayPortal(
    controller: _overlay,
    overlayChildBuilder: (context) {
      final reduced = MediaQuery.disableAnimationsOf(context);
      return Positioned(
        bottom: 0,
        left: 0,
        right: 0,
        child: IgnorePointer(
          child: ExcludeSemantics(
            excluding: !widget.visible,
            child: AnimatedSwitcher(
              duration: reduced
                  ? Duration.zero
                  : const Duration(milliseconds: 180),
              reverseDuration: reduced
                  ? Duration.zero
                  : const Duration(milliseconds: 120),
              switchInCurve: Curves.easeOutCubic,
              switchOutCurve: Curves.easeOut,
              layoutBuilder: (current, previous) => Stack(
                alignment: Alignment.bottomCenter,
                children: [...previous, ?current],
              ),
              child: widget.visible
                  ? _ListeningSurface(
                      cancel: widget.cancel,
                      label: widget.label,
                      transcript: widget.transcript.trim(),
                      levels: widget.levels,
                    )
                  : const SizedBox.shrink(),
            ),
          ),
        ),
      );
    },
    child: const SizedBox.shrink(),
  );
}

class _ListeningSurface extends StatelessWidget {
  const _ListeningSurface({
    required this.cancel,
    required this.label,
    required this.transcript,
    required this.levels,
  });

  final bool cancel;
  final String label;
  final String transcript;
  final Stream<double>? levels;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final dark = colors.brightness == Brightness.dark;
    final accent = cancel ? colors.error : colors.primary;
    final tint = Color.lerp(colors.surface, accent, dark ? .32 : .18)!;
    final base = Color.lerp(colors.surface, accent, dark ? .12 : .06)!;
    final foreground = Color.lerp(colors.onSurface, accent, dark ? .20 : .28)!;
    final compact = MediaQuery.sizeOf(context).height < 430;
    final duration = MediaQuery.disableAnimationsOf(context)
        ? Duration.zero
        : const Duration(milliseconds: 160);
    return AnimatedContainer(
      key: const Key('voice-hold-surface'),
      duration: duration,
      curve: Curves.easeOutCubic,
      width: double.infinity,
      decoration: BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topCenter,
          end: Alignment.bottomCenter,
          stops: const [0, .32, .63, 1],
          colors: [colors.surface.withAlpha(0), colors.surface, base, tint],
        ),
      ),
      child: AnimatedContainer(
        duration: duration,
        curve: Curves.easeOutCubic,
        decoration: BoxDecoration(
          gradient: RadialGradient(
            center: const Alignment(.40, 1.45),
            radius: 1.05,
            colors: [
              (cancel ? accent : Color.lerp(accent, colors.secondary, .55)!)
                  .withValues(alpha: dark ? .34 : .26),
              accent.withValues(alpha: .08),
              accent.withAlpha(0),
            ],
            stops: const [0, .58, 1],
          ),
        ),
        child: SafeArea(
          top: false,
          minimum: EdgeInsets.fromLTRB(18, 0, 18, compact ? 8 : 16),
          child: Padding(
            padding: EdgeInsets.only(
              top: compact ? 18 : 36,
              bottom: compact ? 2 : 8,
            ),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                ConstrainedBox(
                  constraints: BoxConstraints(
                    maxWidth: 480,
                    minHeight: compact ? 24 : 40,
                  ),
                  child: Align(
                    heightFactor: 1,
                    alignment: Alignment.bottomCenter,
                    child: Text(
                      cancel ? '' : transcript,
                      maxLines: compact ? 1 : 2,
                      overflow: TextOverflow.ellipsis,
                      textAlign: TextAlign.center,
                      style: Theme.of(context).textTheme.titleMedium?.copyWith(
                        fontWeight: FontWeight.w600,
                        color: colors.onSurface,
                        height: 1.3,
                      ),
                    ),
                  ),
                ),
                SizedBox(height: compact ? 4 : 8),
                Row(
                  mainAxisAlignment: MainAxisAlignment.center,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(
                      cancel ? Icons.close_rounded : Icons.mic_none_rounded,
                      color: accent,
                      size: 18,
                    ),
                    const SizedBox(width: 6),
                    Flexible(
                      child: Semantics(
                        liveRegion: true,
                        child: Text(
                          label,
                          textAlign: TextAlign.center,
                          style: Theme.of(context).textTheme.labelLarge
                              ?.copyWith(
                                fontWeight: FontWeight.w600,
                                color: foreground,
                                height: 1.35,
                              ),
                        ),
                      ),
                    ),
                  ],
                ),
                SizedBox(height: compact ? 3 : 8),
                RepaintBoundary(
                  child: _InputTrace(
                    levels: levels,
                    color: accent,
                    cancel: cancel,
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _InputTrace extends StatefulWidget {
  const _InputTrace({
    required this.levels,
    required this.color,
    required this.cancel,
  });
  final Stream<double>? levels;
  final Color color;
  final bool cancel;

  @override
  State<_InputTrace> createState() => _InputTraceState();
}

class _InputTraceState extends State<_InputTrace> {
  static const _count = 29;
  StreamSubscription<double>? _subscription;
  final _revision = ValueNotifier(0);
  List<double> _samples = List.filled(_count, 0);

  void _listen() {
    _subscription?.cancel();
    _samples = List.filled(_count, 0);
    _subscription = widget.levels?.listen((level) {
      if (!mounted || widget.cancel || !level.isFinite) return;
      final sample = level.clamp(0.0, 1.0);
      if (sample == 0 && _samples.every((previous) => previous == 0)) return;
      List.copyRange(_samples, 0, _samples, 1);
      _samples.last = sample;
      _revision.value++;
    });
  }

  @override
  void initState() {
    super.initState();
    _listen();
  }

  @override
  void didUpdateWidget(_InputTrace oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.levels != oldWidget.levels) {
      _listen();
    } else if (widget.cancel != oldWidget.cancel) {
      _samples = List.filled(_count, 0);
    }
  }

  @override
  void dispose() {
    _subscription?.cancel();
    _revision.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => CustomPaint(
    key: const Key('voice-input-trace'),
    size: const Size(142, 25),
    painter: _TracePainter(_samples, widget.color, _revision),
  );
}

class _TracePainter extends CustomPainter {
  _TracePainter(this.samples, this.color, Listenable repaint)
    : super(repaint: repaint);
  final List<double> samples;
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    final step = size.width / samples.length;
    final middle = size.height / 2;
    final paint = Paint()
      ..strokeWidth = 2.6
      ..strokeCap = StrokeCap.round;
    for (var i = 0; i < samples.length; i++) {
      final x = (i + .5) * step;
      final halfHeight = samples[i] * (middle - paint.strokeWidth / 2);
      final edge = ((i < samples.length / 2 ? i : samples.length - i - 1) / 5)
          .clamp(0.0, 1.0);
      paint.color = color.withValues(alpha: .18 + .70 * edge);
      if (halfHeight < .5) {
        canvas.drawCircle(Offset(x, middle), paint.strokeWidth / 2, paint);
      } else {
        canvas.drawLine(
          Offset(x, middle - halfHeight),
          Offset(x, middle + halfHeight),
          paint,
        );
      }
    }
  }

  @override
  bool shouldRepaint(_TracePainter old) =>
      samples != old.samples || color != old.color;
}
