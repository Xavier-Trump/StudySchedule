import { makeStyles } from "../theme.tsx";
import { useEffect, useRef, useState } from "react";
import {
  Linking,
  PermissionsAndroid,
  Platform,
  Pressable,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";

import type { BackendServices } from "../../backend/src/index.ts";
import { configureReminder } from "../modules/study-tools";

type ReminderValue = { enabled: boolean; time: string };

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const INITIAL: ReminderValue = { enabled: false, time: "20:00" };

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : "请稍后重试";
}

export default function ReminderSettings({
  backend,
}: {
  backend: BackendServices;
}) {
  const styles = useStyles();
  const [saved, setSaved] = useState<ReminderValue>(INITIAL);
  const [time, setTime] = useState(INITIAL.time);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [permissionDenied, setPermissionDenied] = useState(false);
  const lock = useRef(false);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const value = await backend.preferences.reminder();
        if (!active) return;
        setSaved(value);
        setTime(value.time);
        try {
          configureReminder(value.enabled, value.time);
        } catch (error) {
          setNotice(`读取设置成功，但同步原生提醒失败：${errorMessage(error)}`);
        }
      } catch (error) {
        setNotice(`读取提醒设置失败：${errorMessage(error)}`);
      } finally {
        if (active) setReady(true);
      }
    })();
    return () => {
      active = false;
    };
  }, [backend]);

  async function apply(next: ReminderValue) {
    if (lock.current || !ready) return;
    if (!TIME_PATTERN.test(next.time)) {
      setNotice("请输入 HH:mm 格式的时间，例如 20:00。");
      return;
    }

    lock.current = true;
    setBusy(true);
    setNotice(null);
    setPermissionDenied(false);
    const previous = saved;

    try {
      if (next.enabled && Number(Platform.Version) >= 33) {
        const result = await PermissionsAndroid.request(
          PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS,
        );
        if (result !== PermissionsAndroid.RESULTS.GRANTED) {
          setPermissionDenied(true);
          setNotice(
            result === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN
              ? "通知权限已被关闭，请到系统设置开启后重试。"
              : "未授予通知权限，可重试授权或到系统设置开启。",
          );
          return;
        }
      }

      let backendUpdated = false;
      try {
        await backend.preferences.setReminder(next.enabled, next.time);
        backendUpdated = true;
        configureReminder(next.enabled, next.time);
      } catch (error) {
        if (backendUpdated) {
          try {
            await backend.preferences.setReminder(previous.enabled, previous.time);
            configureReminder(previous.enabled, previous.time);
            setTime(previous.time);
          } catch {
            setNotice("保存失败，设置可能未完全恢复，请重新进入设置。");
            return;
          }
        }
        throw error;
      }

      setSaved(next);
      setTime(next.time);
      setNotice("提醒设置已保存。");
    } catch (error) {
      setNotice(`保存失败：${errorMessage(error)}`);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  async function openSettings() {
    try {
      await Linking.openSettings();
    } catch (error) {
      setNotice(`无法打开系统设置：${errorMessage(error)}`);
    }
  }

  const disabled = busy || !ready;

  return (
    <View style={styles.card}>
      <Text style={styles.title}>每日提醒</Text>
      <View style={styles.row}>
        <View style={styles.copy}>
          <Text style={styles.label}>启用每日提醒</Text>
          <Text style={styles.hint}>
            {saved.enabled ? "已开启，只在有今日待办时提醒。" : "默认关闭。"}
          </Text>
        </View>
        <Switch
          testID="reminder-enabled-switch"
          accessibilityLabel="启用每日提醒"
          value={saved.enabled}
          disabled={disabled}
          onValueChange={(enabled) => void apply({ enabled, time })}
        />
      </View>

      <Text style={styles.label}>北京时间（HH:mm）</Text>
      <View style={styles.timeRow}>
        <TextInput
          testID="reminder-time-input"
          accessibilityLabel="提醒时间"
          value={time}
          onChangeText={setTime}
          editable={!disabled}
          maxLength={5}
          placeholder="20:00"
          style={styles.input}
        />
        <Pressable
          testID="reminder-save-time"
          accessibilityRole="button"
          style={[styles.button, disabled && styles.disabled]}
          disabled={disabled}
          onPress={() => void apply({ enabled: saved.enabled, time })}
        >
          <Text style={styles.buttonText}>保存时间</Text>
        </Pressable>
      </View>

      {notice ? (
        <Text testID="reminder-message" accessibilityRole="alert" style={styles.notice}>
          {notice}
        </Text>
      ) : null}

      {permissionDenied ? (
        <View style={styles.actions}>
          <Pressable
            testID="reminder-retry-permission"
            accessibilityRole="button"
            style={styles.button}
            disabled={disabled}
            onPress={() => void apply({ enabled: true, time })}
          >
            <Text style={styles.buttonText}>重试授权</Text>
          </Pressable>
          <Pressable
            testID="reminder-open-settings"
            accessibilityRole="button"
            style={styles.button}
            disabled={disabled}
            onPress={() => void openSettings()}
          >
            <Text style={styles.buttonText}>打开系统设置</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

const useStyles = makeStyles({
  card: { gap: 10, padding: 16, borderRadius: 12, backgroundColor: "#FFFFFF" },
  title: { fontSize: 18, fontWeight: "600", color: "#17211E" },
  row: { flexDirection: "row", alignItems: "center" },
  copy: { flex: 1 },
  label: { fontSize: 15, color: "#17211E" },
  hint: { marginTop: 2, fontSize: 12, color: "#4A544F" },
  input: { flex: 1, paddingHorizontal: 10, paddingVertical: 8, borderWidth: 1, borderColor: "#B7C7D3", borderRadius: 8, color: "#17211E" },
  timeRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  button: { paddingHorizontal: 12, paddingVertical: 9, borderRadius: 8, backgroundColor: "#164E46" },
  disabled: { opacity: 0.5 },
  buttonText: { color: "#FFFFFF", fontSize: 13 },
  notice: { fontSize: 13, color: "#9A3412" },
  actions: { flexDirection: "row", gap: 8 },
});
