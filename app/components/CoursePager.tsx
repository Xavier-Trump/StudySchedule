import { makeStyles } from "../theme.tsx";
import { useEffect, useRef } from "react";
import {
  Pressable,
  ScrollView,
  Text,
  View,
  type ScrollViewInstance,
} from "react-native";

import type { CourseSummaryDTO } from "../../backend/src/index.ts";

interface CoursePagerProps {
  courses: CourseSummaryDTO[];
  selectedCourseId: string | null;
  disabled?: boolean;
  onSelect: (courseId: string) => void;
  onAdd: () => void;
}

export default function CoursePager({
  courses,
  selectedCourseId,
  disabled = false,
  onSelect,
  onAdd,
}: CoursePagerProps) {
  const styles = useStyles();
  const scrollRef = useRef<ScrollViewInstance | null>(null);
  const tabLayouts = useRef<Record<string, { x: number; width: number }>>({});

  function scrollToCourse(courseId: string | null) {
    if (!courseId) return;
    const layout = tabLayouts.current[courseId];
    if (!layout) return;
    scrollRef.current?.scrollTo({
      animated: true,
      x: Math.max(0, layout.x - 16),
    });
  }

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      scrollToCourse(selectedCourseId);
    });
    return () => cancelAnimationFrame(frame);
  }, [courses, selectedCourseId]);

  return (
    <View style={styles.root} testID="course-pager">
      <ScrollView
        contentContainerStyle={styles.content}
        horizontal
        ref={scrollRef}
        showsHorizontalScrollIndicator={false}
      >
        {courses.map((course, index) => {
          const active = course.id === selectedCourseId;
          return (
            <Pressable
              accessibilityRole="tab"
              accessibilityState={{ disabled, selected: active }}
              disabled={disabled}
              key={course.id}
              onLayout={(event) => {
                const { width, x } = event.nativeEvent.layout;
                tabLayouts.current[course.id] = { width, x };
                if (active) {
                  requestAnimationFrame(() => {
                    scrollToCourse(course.id);
                  });
                }
              }}
              onPress={() => onSelect(course.id)}
              style={({ pressed }) => [
                styles.tab,
                active ? styles.tabActive : styles.tabInactive,
                pressed && !disabled && styles.tabPressed,
              ]}
              testID={`course-pager-option-${course.id}`}
            >
              <Text
                style={[
                  styles.tabIndex,
                  active ? styles.tabIndexActive : styles.tabIndexInactive,
                ]}
              >
                {String(index + 1).padStart(2, "0")}
              </Text>
              <View
                style={[
                  styles.tabDot,
                  active ? styles.tabDotActive : styles.tabDotInactive,
                ]}
              />
            </Pressable>
          );
        })}
        <Pressable
          accessibilityLabel="添加课程"
          accessibilityRole="button"
          disabled={disabled}
          onPress={onAdd}
          style={({ pressed }) => [
            styles.addTab,
            pressed && !disabled && styles.tabPressed,
            disabled && styles.disabled,
          ]}
          testID="course-pager-add"
        >
          <Text style={styles.addTabText}>＋</Text>
        </Pressable>
      </ScrollView>
    </View>
  );
}

const useStyles = makeStyles({
  root: {
    borderBottomColor: "#EEE7DA",
    borderBottomWidth: 1,
  },
  content: {
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  tab: {
    alignItems: "center",
    borderRadius: 12,
    justifyContent: "center",
    minHeight: 44,
    minWidth: 56,
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  tabInactive: {
    backgroundColor: "transparent",
  },
  tabActive: {
    backgroundColor: "#EEF5F2",
  },
  tabIndex: {
    fontFamily: "monospace",
    fontSize: 18,
    fontWeight: "700",
    letterSpacing: 0.6,
  },
  tabIndexActive: {
    color: "#164E46",
  },
  tabIndexInactive: {
    color: "#98A19D",
    fontWeight: "600",
  },
  tabDot: {
    borderRadius: 3,
    height: 3,
    marginTop: 4,
    width: 12,
  },
  tabDotActive: {
    backgroundColor: "#164E46",
  },
  tabDotInactive: {
    backgroundColor: "transparent",
  },
  addTab: {
    alignItems: "center",
    height: 44,
    justifyContent: "center",
    minWidth: 46,
  },
  addTabText: {
    color: "#7D8782",
    fontSize: 22,
    fontWeight: "500",
  },
  tabPressed: {
    opacity: 0.65,
  },
  disabled: {
    opacity: 0.4,
  },
});
