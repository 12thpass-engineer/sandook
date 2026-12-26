import 'package:flutter/material.dart';

ThemeData sandookTheme(Brightness brightness, {String? fontFamily}) {
  final isDark = brightness == Brightness.dark;
  Color pick(int light, int dark) => Color(isDark ? dark : light);
  final canvas = pick(0xfff4f8f6, 0xff131314);
  final surface = pick(0xffffffff, 0xff1e1f20);
  final raised = pick(0xffffffff, 0xff282a2c);
  final text = pick(0xff1f1f1f, 0xffe3e3e3);
  final secondary = pick(0xff444746, 0xffc4c7c5);
  final primary = pick(0xff12473f, 0xff8fd3bf);
  final onPrimary = pick(0xffffffff, 0xff06372e);
  final accent = pick(0xfff5b02e, 0xffffc857);

  final colors = ColorScheme.fromSeed(seedColor: const Color(0xff12473f), brightness: brightness).copyWith(
    primary: primary,
    onPrimary: onPrimary,
    secondary: accent,
    onSecondary: const Color(0xff2a1c00),
    secondaryContainer: pick(0xffcfe7de, 0xff23483f),
    onSecondaryContainer: pick(0xff0b2f29, 0xffd6f3ea),
    tertiary: accent,
    surface: canvas,
    onSurface: text,
    onSurfaceVariant: secondary,
    surfaceContainerLowest: surface,
    surfaceContainerLow: surface,
    surfaceContainer: surface,
    surfaceContainerHigh: raised,
    surfaceContainerHighest: pick(0xffe6eeea, 0xff333537),
  );

  return ThemeData(
    colorScheme: colors,
    fontFamily: fontFamily,
    scaffoldBackgroundColor: canvas,
    materialTapTargetSize: MaterialTapTargetSize.padded,
    appBarTheme: AppBarTheme(backgroundColor: canvas, surfaceTintColor: Colors.transparent),
    cardTheme: CardThemeData(color: surface, elevation: 0, margin: const EdgeInsets.symmetric(horizontal: 12, vertical: 4)),
    floatingActionButtonTheme: FloatingActionButtonThemeData(backgroundColor: accent, foregroundColor: const Color(0xff2a1c00)),
    navigationBarTheme: NavigationBarThemeData(backgroundColor: Colors.transparent, height: 68, indicatorColor: colors.secondaryContainer),
    inputDecorationTheme: InputDecorationTheme(filled: true, fillColor: raised, border: OutlineInputBorder(borderRadius: BorderRadius.circular(28), borderSide: BorderSide.none)),
  );
}
