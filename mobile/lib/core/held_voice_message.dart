/// Joins a single gesture with its final speech result, in either order.
class HeldVoiceMessage {
  HeldVoiceMessage({required this.generation, required this.originY});

  final int generation;
  final double originY;
  bool holding = true;
  bool cancelOnRelease = false;
  bool _closed = false;
  String? _transcript;

  String? get finalTranscript => _transcript;

  // Give the cancel boundary some tolerance while the finger is resting on it.
  bool isCancelPosition(double y) =>
      y - originY <= (cancelOnRelease ? -36 : -48);

  String? recognize(String text) {
    if (_closed) return null;
    _transcript = text;
    return _takeReleasedText();
  }

  String? release(double y) {
    if (!holding) return null;
    holding = false;
    if (isCancelPosition(y)) {
      _closed = true;
      _transcript = null;
    }
    return _takeReleasedText();
  }

  String? _takeReleasedText() {
    if (_closed || holding || _transcript == null) return null;
    _closed = true;
    return _transcript;
  }
}
