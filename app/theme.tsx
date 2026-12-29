import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { Appearance, Pressable, StyleSheet, Text, useColorScheme, View } from "react-native";
import type { CoursePreferencesService, ThemeMode } from "../backend/src/services/preferences.ts";

const options = [
  ["system", "跟随系统"],
  ["light", "浅色"],
  ["dark", "深色"],
] as const;

const Theme = createContext({
  dark: false,
  mode: "system" as ThemeMode,
  setMode: (_value: ThemeMode) => {},
});

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [mode, setMode] = useState<ThemeMode>("system");
  const system = useColorScheme();
  useEffect(() => {
    Appearance.setColorScheme(mode === "system" ? "unspecified" : mode);
  }, [mode]);
  const dark = (mode === "system" ? system : mode) === "dark";
  return <Theme.Provider value={{ dark, mode, setMode }}>{children}</Theme.Provider>;
}

export function useTheme() {
  return useContext(Theme);
}

// Keep the original light palette. Each dark sheet is built once per module,
// so changing appearance does not remount forms or recreate list items.
const surfaces: Record<string, string> = {
  "#F3F0E8": "#101916", "#FFFDF8": "#1A2622", "#FFFFFF": "#1A2622",
  "#FBF9F2": "#202E29", "#F8F5ED": "#121F1B", "#FAF7EF": "#121F1B",
  "#164E46": "#155A50", "#215C53": "#15453E", "#8F2D1D": "#842F26",
  "#FCEDEA": "#442521", "#FFF4DC": "#392D1B", "#FFF6E5": "#392D1B",
  "#FFF0D4": "#432F18", "#DCEFE6": "#245143", "#EEF5F2": "#203F35",
  "#EAF4EF": "#203F35", "#ECF5F0": "#203F35", "#1E6B52": "#1A5947",
};
const inks: Record<string, string> = {
  "#164E46": "#99E7D1", "#21534A": "#99E7D1", "#1E6B52": "#99E7D1",
  "#8F2D1D": "#FFB6AA", "#7A2A1D": "#FFB6AA", "#9A3412": "#FFB6AA",
  "#6B4718": "#FFD493", "#8A5311": "#FFD493", "#6D4A1B": "#FFD493",
  "#7A5B2E": "#FFD493", "#66706B": "#BCCFC6", "#8A938E": "#B1C8BE",
  "#8A928E": "#B1C8BE", "#4A544F": "#C6D8D1", "#FFE6A5": "#FFE6A5",
};

function nightColor(key: string, value: string): string {
  if (!/^#[0-9a-f]{6}$/i.test(value)) return value;
  if (key === "color") return inks[value] ?? "#F0F6F2";
  if (key === "backgroundColor") return surfaces[value] ?? "#314039";
  if (key.endsWith("Color")) return value === "#164E46" ? "#74C9B1" : "#51675E";
  return value;
}

type Styles = Parameters<typeof StyleSheet.create>[0];
export function makeStyles<T extends Styles>(sheet: T & Styles) {
  const dark = Object.fromEntries(Object.entries(sheet).map(([key, style]) => [
    key,
    Object.fromEntries(Object.entries(style).map(([name, value]) => [
      name, typeof value === "string" ? nightColor(name, value) : value,
    ])),
  ])) as T;
  const lightStyles = StyleSheet.create(sheet);
  const darkStyles = StyleSheet.create(dark);
  return function useStyles(): T {
    return useTheme().dark ? darkStyles : lightStyles;
  };
}

export function ThemePicker({ preferences }: { preferences: CoursePreferencesService }) {
  const { mode, setMode } = useTheme();
  const [error, setError] = useState(false);
  const styles = usePickerStyles();
  return (
    <View style={styles.card}>
      <Text style={styles.title}>外观</Text>
      <View style={styles.row}>
        {options.map(([key, title]) => (
          <Pressable
            key={key}
            accessibilityRole="radio"
            accessibilityState={{ checked: mode === key }}
            testID={"theme-" + key}
            style={[styles.choice, key === mode && styles.active]}
            onPress={() => {
              try {
                preferences.setTheme(key);
                setMode(key);
                setError(false);
              } catch { setError(true); }
            }}>
            <Text style={[styles.label, key === mode && styles.selected]}>{title}</Text>
          </Pressable>
        ))}
      </View>
      {error ? <Text style={styles.error}>外观保存失败，请重试。</Text> : null}
    </View>
  );
}

const usePickerStyles = makeStyles({
  card: { padding: 16, gap: 10, borderRadius: 14, backgroundColor: "#FFFDF8" },
  title: { fontWeight: "700", fontSize: 18, color: "#17211E" },
  row: { flexDirection: "row", gap: 8 },
  choice: { flex: 1, alignItems: "center", justifyContent: "center", minHeight: 44, borderRadius: 10, backgroundColor: "#EEF5F2" },
  active: { backgroundColor: "#164E46" },
  label: { color: "#164E46", fontWeight: "600" },
  selected: { color: "#FFFDF8" },
  error: { color: "#8F2D1D" },
});
