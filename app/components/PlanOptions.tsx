import { makeStyles } from "../theme.tsx";
import { Pressable, Text, TextInput, View } from "react-native";

import {
  PLAN_MODE_OPTIONS,
  WEEKDAY_OPTIONS,
  type UsePlanEditorResult,
} from "../hooks/usePlanEditor.ts";
import {
  MAX_DAILY_EPISODES,
  MIN_DAILY_EPISODES,
} from "../hooks/useWorkspace.ts";

interface PlanOptionsProps {
  editor: UsePlanEditorResult;
  disabled: boolean;
}

function isoWeekday(date: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return null;
  const day = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])),
  ).getUTCDay();
  return day === 0 ? 7 : day;
}

export default function PlanOptions({
  editor,
  disabled,
}: PlanOptionsProps) {
  const styles = useStyles();
  const modeOption = PLAN_MODE_OPTIONS.find(
    (option) => option.value === editor.planMode,
  );
  const skipDateTokens = Array.from(
    new Set(
      editor.skipDatesText
        .split(/[,，、\s]+/)
        .map((token) => token.trim())
        .filter((token) => token !== ""),
    ),
  );
  const overlappingSkipDates = skipDateTokens.filter((date) => {
    const weekday = isoWeekday(date);
    return weekday !== null && editor.restWeekdays.includes(weekday);
  });

  return (
    <View testID="plan-options">
      <Text style={styles.fieldLabel}>计划模式</Text>
      <View style={styles.modeRow}>
        {PLAN_MODE_OPTIONS.map((option) => {
          const selected = option.value === editor.planMode;
          return (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled, selected }}
              disabled={disabled}
              key={option.value}
              onPress={() => editor.changePlanMode(option.value)}
              style={({ pressed }) => [
                styles.modeChip,
                selected && styles.modeChipActive,
                disabled && styles.disabled,
                pressed && !disabled && styles.pressed,
              ]}
              testID={`plan-mode-${option.value}`}
            >
              <Text
                style={[
                  styles.modeChipText,
                  selected && styles.modeChipTextActive,
                ]}
              >
                {option.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <Text style={styles.hintText}>{modeOption?.hint ?? ""}</Text>

      {editor.planMode === "daily_minutes" ? (
        <>
          <Text style={styles.fieldLabel}>每天可用分钟（1–1440）</Text>
          <TextInput
            accessibilityLabel="每天可用分钟"
            editable={!disabled}
            keyboardType="number-pad"
            maxLength={4}
            onChangeText={editor.changeDailyMinutesText}
            placeholder="例如 30"
            placeholderTextColor="#8A928E"
            style={styles.textInput}
            testID="daily-minutes-input"
            value={editor.dailyMinutesText}
          />
          <Text style={styles.hintText}>
            按每天可用分钟拆集，可跨天学完一集；每项任务显示起止位置，完成只记录对应区间。
          </Text>
        </>
      ) : null}

      {editor.planMode === "daily_episodes" ? (
        <>
          <Text style={styles.fieldLabel}>
            每天学习集数（{MIN_DAILY_EPISODES}–{MAX_DAILY_EPISODES}）
          </Text>
          <View style={styles.stepperRow}>
            <Pressable
              accessibilityLabel="减少每天学习集数"
              accessibilityRole="button"
              disabled={disabled || editor.stepperValue <= MIN_DAILY_EPISODES}
              onPress={() => editor.adjustDailyEpisodes(-1)}
              style={({ pressed }) => [
                styles.stepperButton,
                (disabled || editor.stepperValue <= MIN_DAILY_EPISODES) &&
                  styles.disabled,
                pressed && styles.pressed,
              ]}
              testID="daily-episodes-decrease"
            >
              <Text style={styles.stepperButtonText}>−</Text>
            </Pressable>
            <TextInput
              editable={!disabled}
              keyboardType="number-pad"
              maxLength={2}
              onBlur={editor.commitDailyEpisodesInput}
              onChangeText={editor.changeDailyEpisodesText}
              selectTextOnFocus
              style={styles.episodesInput}
              testID="daily-episodes-input"
              value={editor.dailyEpisodesText}
            />
            <Pressable
              accessibilityLabel="增加每天学习集数"
              accessibilityRole="button"
              disabled={disabled || editor.stepperValue >= MAX_DAILY_EPISODES}
              onPress={() => editor.adjustDailyEpisodes(1)}
              style={({ pressed }) => [
                styles.stepperButton,
                (disabled || editor.stepperValue >= MAX_DAILY_EPISODES) &&
                  styles.disabled,
                pressed && styles.pressed,
              ]}
              testID="daily-episodes-increase"
            >
              <Text style={styles.stepperButtonText}>＋</Text>
            </Pressable>
          </View>
          {editor.parsedDailyEpisodes === null ? (
            <Text style={styles.validationText}>
              请输入 {MIN_DAILY_EPISODES}–{MAX_DAILY_EPISODES} 的整数。
            </Text>
          ) : null}
          <Text style={styles.hintText}>
            按整集排期，不拆集；每天时间只作提示。
          </Text>
        </>
      ) : null}

      {editor.planMode === "deadline" ? (
        <>
          <Text style={styles.fieldLabel}>最晚学完日（YYYY-MM-DD）</Text>
          <TextInput
            accessibilityLabel="最晚学完日"
            autoCapitalize="none"
            editable={!disabled}
            maxLength={10}
            onChangeText={editor.changeDeadlineText}
            placeholder="例如 2027-01-15"
            placeholderTextColor="#8A928E"
            style={styles.textInput}
            testID="deadline-input"
            value={editor.deadlineText}
          />
          <Text style={styles.fieldLabel}>每天分钟上限（1–1440）</Text>
          <TextInput
            accessibilityLabel="每天分钟上限"
            editable={!disabled}
            keyboardType="number-pad"
            maxLength={4}
            onChangeText={editor.changeMaxDailyMinutesText}
            placeholder="例如 60"
            placeholderTextColor="#8A928E"
            style={styles.textInput}
            testID="max-daily-minutes-input"
            value={editor.maxDailyMinutesText}
          />
        </>
      ) : null}

      <View style={styles.pairRow}>
        <View style={styles.pairField}>
          <Text style={styles.fieldLabel}>倍速（0.5–3.0）</Text>
          <TextInput
            accessibilityLabel="倍速"
            editable={!disabled}
            keyboardType="decimal-pad"
            maxLength={5}
            onChangeText={editor.changeSpeedText}
            style={styles.textInput}
            testID="plan-speed-input"
            value={editor.speedText}
          />
        </View>
        <View style={styles.pairField}>
          <Text style={styles.fieldLabel}>笔记系数（1.0–3.0）</Text>
          <TextInput
            accessibilityLabel="笔记系数"
            editable={!disabled}
            keyboardType="decimal-pad"
            maxLength={5}
            onChangeText={editor.changeNoteFactorText}
            style={styles.textInput}
            testID="plan-note-factor-input"
            value={editor.noteFactorText}
          />
        </View>
      </View>

      <Text style={styles.fieldLabel}>每周休息日</Text>
      <View style={styles.weekdayRow}>
        {WEEKDAY_OPTIONS.map((option) => {
          const selected = editor.restWeekdays.includes(option.value);
          return (
            <Pressable
              accessibilityLabel={`每周休息日 ${option.label}`}
              accessibilityRole="button"
              accessibilityState={{ disabled, selected }}
              disabled={disabled}
              key={option.value}
              onPress={() => editor.toggleRestWeekday(option.value)}
              style={({ pressed }) => [
                styles.weekdayChip,
                selected && styles.weekdayChipActive,
                disabled && styles.disabled,
                pressed && !disabled && styles.pressed,
              ]}
              testID={`rest-weekday-${option.value}`}
            >
              <Text
                style={[
                  styles.weekdayChipText,
                  selected && styles.weekdayChipTextActive,
                ]}
              >
                {option.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <Text style={styles.hintText}>
        选中的星期不安排学习，三种模式都生效。
      </Text>

      <Text style={styles.fieldLabel}>单次跳过日期</Text>
      <TextInput
        accessibilityLabel="单次跳过日期"
        autoCapitalize="none"
        editable={!disabled}
        onChangeText={editor.changeSkipDatesText}
        placeholder="YYYY-MM-DD，多个用逗号分隔"
        placeholderTextColor="#8A928E"
        style={styles.textInput}
        testID="skip-dates-input"
        value={editor.skipDatesText}
      />
      {skipDateTokens.length > 0 ? (
        <Text style={styles.hintText}>
          已设置单次跳过 {skipDateTokens.length} 天：{skipDateTokens.join("、")}
          {overlappingSkipDates.length > 0
            ? `（其中 ${overlappingSkipDates.join("、")} 与每周休息日重合，只按一天计）`
            : ""}
        </Text>
      ) : (
        <Text style={styles.hintText}>
          多个日期用逗号分隔，例如 2026-12-07, 2026-12-08。
        </Text>
      )}

      <Text style={styles.fieldLabel}>开始日期（YYYY-MM-DD）</Text>
      <TextInput
        accessibilityLabel="开始日期"
        autoCapitalize="none"
        editable={!disabled}
        maxLength={10}
        onChangeText={editor.changeStartDateText}
        style={styles.textInput}
        testID="plan-start-date-input"
        value={editor.startDateText}
      />
      <Text style={styles.hintText}>
        首次计划可从今天起选择；已有计划重新排期一律从今天开始。
      </Text>
    </View>
  );
}

const useStyles = makeStyles({
  fieldLabel: {
    color: "#2A3531",
    fontSize: 13,
    fontWeight: "700",
    marginBottom: 8,
    marginTop: 12,
  },
  modeRow: {
    flexDirection: "row",
    gap: 8,
  },
  modeChip: {
    alignItems: "center",
    backgroundColor: "#F8F5ED",
    borderColor: "#CFC8B9",
    borderRadius: 10,
    borderWidth: 1,
    flex: 1,
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: 6,
    paddingVertical: 8,
  },
  modeChipActive: {
    backgroundColor: "#164E46",
    borderColor: "#164E46",
  },
  modeChipText: {
    color: "#2A3531",
    fontSize: 13,
    fontWeight: "700",
  },
  modeChipTextActive: {
    color: "#FFFDF8",
  },
  textInput: {
    backgroundColor: "#F8F5ED",
    borderColor: "#CFC8B9",
    borderRadius: 10,
    borderWidth: 1,
    color: "#17211E",
    fontSize: 13,
    minHeight: 46,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  hintText: {
    color: "#66706B",
    fontSize: 12,
    lineHeight: 18,
    marginTop: 6,
  },
  validationText: {
    color: "#8A5311",
    fontSize: 12,
    lineHeight: 18,
    marginTop: 7,
  },
  stepperRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 10,
  },
  stepperButton: {
    alignItems: "center",
    backgroundColor: "#EEF5F2",
    borderColor: "#B8CEC6",
    borderRadius: 10,
    borderWidth: 1,
    height: 46,
    justifyContent: "center",
    width: 52,
  },
  stepperButtonText: {
    color: "#164E46",
    fontSize: 22,
    fontWeight: "700",
  },
  episodesInput: {
    backgroundColor: "#FFFDF8",
    borderColor: "#CFC8B9",
    borderRadius: 10,
    borderWidth: 1,
    color: "#17211E",
    flex: 1,
    fontSize: 20,
    fontWeight: "700",
    height: 46,
    paddingHorizontal: 8,
    textAlign: "center",
  },
  pairRow: {
    flexDirection: "row",
    gap: 10,
  },
  pairField: {
    flex: 1,
  },
  weekdayRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  weekdayChip: {
    alignItems: "center",
    backgroundColor: "#F8F5ED",
    borderColor: "#CFC8B9",
    borderRadius: 8,
    borderWidth: 1,
    minWidth: 44,
    paddingHorizontal: 8,
    paddingVertical: 7,
  },
  weekdayChipActive: {
    backgroundColor: "#164E46",
    borderColor: "#164E46",
  },
  weekdayChipText: {
    color: "#2A3531",
    fontSize: 12,
    fontWeight: "600",
  },
  weekdayChipTextActive: {
    color: "#FFFDF8",
  },
  disabled: {
    opacity: 0.45,
  },
  pressed: {
    opacity: 0.8,
  },
});
