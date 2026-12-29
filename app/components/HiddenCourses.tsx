import { makeStyles } from "../theme.tsx";
import { useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  Text,
  View,
} from "react-native";

import { shanghaiToday } from "../../backend/src/index.ts";
import type {
  BackendServices,
  HiddenCourseSummaryDTO,
} from "../../backend/src/index.ts";

interface HiddenCoursesProps {
  backend: BackendServices;
  courses: HiddenCourseSummaryDTO[];
  onRestored: (courseId: string) => Promise<void>;
}

interface UiError {
  code: string;
  message: string;
}

interface ActionError extends UiError {
  title: string;
}

function toUiError(error: unknown): UiError {
  if (typeof error === "object" && error !== null) {
    const candidate = error as {
      code?: unknown;
      message?: unknown;
      name?: unknown;
    };
    if (typeof candidate.code === "string" && candidate.code) {
      return {
        code: candidate.code,
        message:
          typeof candidate.message === "string" && candidate.message
            ? candidate.message
            : "操作失败，请重试。",
      };
    }
    if (typeof candidate.message === "string" && candidate.message) {
      return {
        code:
          typeof candidate.name === "string" && candidate.name
            ? candidate.name
            : "ERROR",
        message: candidate.message,
      };
    }
  }
  if (typeof error === "string" && error) {
    return { code: "UNKNOWN", message: error };
  }
  return { code: "UNKNOWN", message: String(error) };
}

function formatHiddenDate(hiddenAt: string): string {
  const parsed = new Date(hiddenAt);
  return Number.isNaN(parsed.getTime())
    ? "日期未知"
    : shanghaiToday(parsed);
}

export default function HiddenCourses({
  backend,
  courses,
  onRestored,
}: HiddenCoursesProps) {
  const styles = useStyles();
  const [expanded, setExpanded] = useState(false);
  const [busyCourseIds, setBusyCourseIds] = useState<string[]>([]);
  const [errorsByCourseId, setErrorsByCourseId] = useState<
    Record<string, ActionError>
  >({});
  const requestLocks = useRef(new Set<string>());

  if (courses.length === 0) return null;

  function setCourseError(courseId: string, error: ActionError) {
    setErrorsByCourseId((current) => ({
      ...current,
      [courseId]: error,
    }));
  }

  function clearCourseError(courseId: string) {
    setErrorsByCourseId((current) => {
      if (!(courseId in current)) return current;
      const next = { ...current };
      delete next[courseId];
      return next;
    });
  }

  async function restoreCourse(course: HiddenCourseSummaryDTO) {
    if (requestLocks.current.has(course.id)) return;
    requestLocks.current.add(course.id);
    setBusyCourseIds((current) =>
      current.includes(course.id) ? current : [...current, course.id],
    );
    clearCourseError(course.id);

    try {
      await backend.courses.restore(course.id, course.version);
      try {
        await onRestored(course.id);
      } catch (caught) {
        const uiError = toUiError(caught);
        setCourseError(course.id, {
          ...uiError,
          title: "刷新课程库失败",
          message: `课程已恢复，但刷新课程库失败：${uiError.message}`,
        });
      }
    } catch (caught) {
      const uiError = toUiError(caught);
      setCourseError(course.id, {
        ...uiError,
        title: "恢复课程失败",
      });
    } finally {
      requestLocks.current.delete(course.id);
      setBusyCourseIds((current) =>
        current.filter((courseId) => courseId !== course.id),
      );
    }
  }

  function confirmRestore(course: HiddenCourseSummaryDTO) {
    if (requestLocks.current.has(course.id)) return;
    Alert.alert(
      "恢复课程",
      "恢复后课程会重新出现在课程库；任务、计划和学习历史均保留，不会重新排期。",
      [
        { text: "取消", style: "cancel" },
        {
          text: "恢复课程",
          onPress: () => {
            void restoreCourse(course);
          },
        },
      ],
    );
  }

  return (
    <View style={styles.root} testID="hidden-courses-section">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => setExpanded((current) => !current)}
        style={({ pressed }) => [
          styles.toggle,
          pressed && styles.pressed,
        ]}
        testID="hidden-courses-toggle"
      >
        <View style={styles.toggleText}>
          <Text style={styles.title}>已隐藏课程 · {courses.length}</Text>
          <Text style={styles.subtitle}>
            {expanded
              ? "恢复后保留任务、计划和学习历史。"
              : "需要时可展开并恢复到课程库。"}
          </Text>
        </View>
        <Text style={styles.toggleAction}>
          {expanded ? "收起" : "展开"}
        </Text>
      </Pressable>

      {expanded ? (
        <View style={styles.list}>
          {courses.map((course) => {
            const busy = busyCourseIds.includes(course.id);
            const error = errorsByCourseId[course.id];
            return (
              <View
                key={course.id}
                style={styles.row}
                testID={`hidden-course-${course.id}`}
              >
                <View style={styles.rowMain}>
                  <View style={styles.rowText}>
                    <Text style={styles.courseTitle}>{course.title}</Text>
                    <Text style={styles.courseMeta}>
                      {course.episodeCount} 集 · 隐藏于{" "}
                      {formatHiddenDate(course.hiddenAt)}
                    </Text>
                  </View>
                  <Pressable
                    accessibilityLabel={`恢复课程：${course.title}`}
                    accessibilityRole="button"
                    accessibilityState={{ busy, disabled: busy }}
                    disabled={busy}
                    onPress={() => confirmRestore(course)}
                    style={({ pressed }) => [
                      styles.restoreButton,
                      busy && styles.restoreButtonDisabled,
                      pressed && !busy && styles.pressed,
                    ]}
                    testID={`course-restore-${course.id}`}
                  >
                    {busy ? (
                      <ActivityIndicator color="#164E46" size="small" />
                    ) : null}
                    <Text style={styles.restoreButtonText}>
                      {busy ? "恢复中…" : "恢复课程"}
                    </Text>
                  </Pressable>
                </View>

                {error ? (
                  <View style={styles.errorBox}>
                    <Text style={styles.errorTitle}>{error.title}</Text>
                    <Text selectable style={styles.errorText}>
                      {error.message}
                    </Text>
                  </View>
                ) : null}
              </View>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

const useStyles = makeStyles({
  root: {
    backgroundColor: "#FFFDF8",
    borderColor: "#DCD6C8",
    borderRadius: 14,
    borderWidth: 1,
    overflow: "hidden",
  },
  toggle: {
    alignItems: "center",
    flexDirection: "row",
    gap: 12,
    justifyContent: "space-between",
    minHeight: 62,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  toggleText: {
    flex: 1,
  },
  title: {
    color: "#17211E",
    fontSize: 16,
    fontWeight: "700",
  },
  subtitle: {
    color: "#66706B",
    fontSize: 12,
    lineHeight: 17,
    marginTop: 3,
  },
  toggleAction: {
    color: "#164E46",
    fontSize: 12,
    fontWeight: "700",
  },
  list: {
    borderTopColor: "#E7E0D2",
    borderTopWidth: 1,
    gap: 8,
    padding: 10,
  },
  row: {
    backgroundColor: "#FAF7EF",
    borderColor: "#E1DACB",
    borderRadius: 11,
    borderWidth: 1,
    padding: 10,
  },
  rowMain: {
    alignItems: "center",
    flexDirection: "row",
    gap: 10,
    justifyContent: "space-between",
  },
  rowText: {
    flex: 1,
  },
  courseTitle: {
    color: "#17211E",
    fontSize: 14,
    fontWeight: "700",
    lineHeight: 19,
  },
  courseMeta: {
    color: "#66706B",
    fontSize: 11,
    lineHeight: 16,
    marginTop: 3,
  },
  restoreButton: {
    alignItems: "center",
    backgroundColor: "#EEF5F2",
    borderColor: "#B8CEC6",
    borderRadius: 9,
    borderWidth: 1,
    flexDirection: "row",
    gap: 6,
    justifyContent: "center",
    minHeight: 40,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  restoreButtonDisabled: {
    opacity: 0.6,
  },
  restoreButtonText: {
    color: "#164E46",
    fontSize: 12,
    fontWeight: "700",
  },
  pressed: {
    opacity: 0.8,
  },
  errorBox: {
    backgroundColor: "#FCEDEA",
    borderColor: "#E4B8AE",
    borderRadius: 8,
    borderWidth: 1,
    marginTop: 9,
    padding: 9,
  },
  errorTitle: {
    color: "#8F2D1D",
    fontSize: 12,
    fontWeight: "700",
    marginBottom: 3,
  },
  errorText: {
    color: "#7A2A1D",
    fontSize: 11,
    lineHeight: 16,
  },
});
