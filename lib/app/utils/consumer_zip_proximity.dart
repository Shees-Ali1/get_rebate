/// Consumer ZIP search constants — original feature specs.
const int kConsumerSearchRadiusMiles = 25;
const int kClosestFallbackCount = 3;
const int kClosestFallbackRadiusMiles = 250;

double minDistanceForClaimedZips(
  Iterable<String> claimedZips,
  Map<String, double> zipMap,
) {
  if (claimedZips.isEmpty || zipMap.isEmpty) return double.infinity;
  double best = double.infinity;
  for (final z in claimedZips) {
    final t = z.trim();
    final d = zipMap[t];
    if (d != null && d < best) best = d;
  }
  return best;
}

/// Primary: professionals with a claimed ZIP inside [radiusZipMap].
/// Fallback: if none, return up to [fallbackCount] closest using [fallbackZipMap].
List<T> selectByZipProximity<T>({
  required List<T> items,
  required Map<String, double> radiusZipMap,
  Map<String, double>? fallbackZipMap,
  required Iterable<String> Function(T item) claimedZipsOf,
  String exactZip = '',
  int fallbackCount = kClosestFallbackCount,
}) {
  if (items.isEmpty) return const [];

  final exact = exactZip.trim();

  double score(T item, Map<String, double> map) =>
      minDistanceForClaimedZips(claimedZipsOf(item), map);

  bool isExact(T item) {
    if (exact.isEmpty) return false;
    return claimedZipsOf(item).any((z) => z.trim() == exact);
  }

  int compare(T a, T b, Map<String, double> map) {
    final aExact = isExact(a);
    final bExact = isExact(b);
    if (aExact != bExact) return aExact ? -1 : 1;
    return score(a, map).compareTo(score(b, map));
  }

  final inRadius = items
      .where((item) => score(item, radiusZipMap) < double.infinity)
      .toList()
    ..sort((a, b) => compare(a, b, radiusZipMap));

  if (inRadius.isNotEmpty) return inRadius;

  final mapForFallback =
      (fallbackZipMap != null && fallbackZipMap.isNotEmpty)
          ? fallbackZipMap
          : radiusZipMap;

  final fallback = items
      .where((item) => score(item, mapForFallback) < double.infinity)
      .toList()
    ..sort((a, b) => compare(a, b, mapForFallback));

  if (fallbackCount <= 0) return const [];
  return fallback.take(fallbackCount).toList();
}
