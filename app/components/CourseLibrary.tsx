import { makeStyles } from "../theme.tsx";
import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  Text,
  TextInput,
  View,
} from "react-native";

import type {
  BackendServices,
  CourseSummaryDTO,
} from "../../backend/src/index.ts";
import CourseActions from "./CourseActions.tsx";

interface CourseLibraryProps {
  backend: BackendServices;
  courses: CourseSummaryDTO[];
  currentId: string | null;
  busy: boolean;
  onSelect: (id: string) => void;
  onChanged: () => Promise<void>;
}

type LibraryFilter = "all" | "planned" | "unplanned" | "stale";

type LibraryFailure =
  | {
      kind: "alias-write";
      courseId: string;
      alias: string | null;
      title: string;
      message: string;
    }
  | {
      kind: "order-write";
      ids: string[];
      title: string;
      message: string;
    }
  | {
      kind: "alias-refresh" | "order-refresh";
      title: string;
      message: string;
    };

interface AliasOverride {
  displayTitle: string;
  baseTitle: string;
}

interface OrderOverride {
  ids: string[];
  baseKey: string;
}

interface UiError {
  code: string;
  message: string;
}

const FILTER_OPTIONS: Array<{ key: LibraryFilter; label: string }> = [
  { key: "all", label: "全部" },
  { key: "planned", label: "有计划" },
  { key: "unplanned", label: "未计划" },
  { key: "stale", label: "待重排" },
];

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

function originalTitleOf(course: CourseSummaryDTO): string {
  return course.originalTitle ?? course.title;
}

function courseIdsKey(courses: CourseSummaryDTO[]): string {
  return JSON.stringify(courses.map((course) => course.id));
}

function sameIds(left: string[], right: string[]): boolean {
  return (
    left.length === right.length &&
    left.every((id, index) => id === right[index])
  );
}

function matchesFilter(
  course: CourseSummaryDTO,
  filter: LibraryFilter,
): boolean {
  switch (filter) {
    case "all":
      return true;
    case "planned":
      return course.activePlan !== null;
    case "unplanned":
      return course.activePlan === null;
    case "stale":
      return course.activePlan !== null && course.planStale;
  }
}

export default function CourseLibrary({
  backend,
  courses,
  currentId,
  busy,
  onSelect,
  onChanged,
}: CourseLibraryProps) {
  const styles = useStyles();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<LibraryFilter>("all");
  const [sorting, setSorting] = useState(false);
  const [orderDraft, setOrderDraft] = useState<string[]>([]);
  const [editingAliasId, setEditingAliasId] = useState<string | null>(
    null,
  );
  const [aliasDraft, setAliasDraft] = useState("");
  const [validationError, setValidationError] = useState<{
    courseId: string;
    message: string;
  } | null>(null);
  const [localBusy, setLocalBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<LibraryFailure | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [aliasOverrides, setAliasOverrides] = useState<
    Record<string, AliasOverride>
  >({});
  const [orderOverride, setOrderOverride] =
    useState<OrderOverride | null>(null);
  const operationLock = useRef(false);

  useEffect(() => {
    setAliasOverrides((current) => {
      let changed = false;
      const next = { ...current };
      for (const [courseId, override] of Object.entries(current)) {
        const source = courses.find((course) => course.id === courseId);
        if (!source || source.title !== override.baseTitle) {
          delete next[courseId];
          changed = true;
        }
      }
      return changed ? next : current;
    });

    setOrderOverride((current) => {
      if (!current) return current;
      return courseIdsKey(courses) === current.baseKey ? current : null;
    });
  }, [courses]);

  useEffect(() => {
    if (
      editingAliasId !== null &&
      !courses.some((course) => course.id === editingAliasId)
    ) {
      setEditingAliasId(null);
      setAliasDraft("");
      setValidationError(null);
    }
  }, [courses, editingAliasId]);

  const rawOrderKey = courseIdsKey(courses);
  const courseById = new Map(
    courses.map((course) => [course.id, course] as const),
  );
  const effectiveCourses = orderOverride
    ? [
        ...orderOverride.ids.flatMap((id) => {
          const course = courseById.get(id);
          return course ? [course] : [];
        }),
        ...courses.filter(
          (course) => !orderOverride.ids.includes(course.id),
        ),
      ]
    : courses;
  const effectiveById = new Map(
    effectiveCourses.map((course) => [course.id, course] as const),
  );

  function displayTitleOf(course: CourseSummaryDTO): string {
    return aliasOverrides[course.id]?.displayTitle ?? course.title;
  }

  const normalizedQuery = query.trim().toLowerCase();
  const filteredCourses = effectiveCourses.filter((course) => {
    if (!matchesFilter(course, filter)) return false;
    if (!normalizedQuery) return true;
    return [
      displayTitleOf(course),
      originalTitleOf(course),
      course.ownerName ?? "",
    ].some((value) => value.toLowerCase().includes(normalizedQuery));
  });

  const fullIndexById = new Map(
    effectiveCourses.map((course, index) => [course.id, index] as const),
  );
  const draftIdSet = new Set(orderDraft);
  const editableOrderIds = [
    ...orderDraft.filter((id) => effectiveById.has(id)),
    ...effectiveCourses
      .map((course) => course.id)
      .filter((id) => !draftIdSet.has(id)),
  ];
  const sortingCourses = editableOrderIds.flatMap((id) => {
    const course = effectiveById.get(id);
    return course ? [course] : [];
  });
  const orderChanged = !sameIds(
    editableOrderIds,
    effectiveCourses.map((course) => course.id),
  );
  const refreshPending =
    failure?.kind === "alias-refresh" ||
    failure?.kind === "order-refresh";
  const mutationLocked = busy || localBusy !== null || refreshPending;
  const selectionLocked = busy || localBusy !== null;
  const editingAnotherCourse = editingAliasId !== null;

  function clearAliasEditor() {
    setEditingAliasId(null);
    setAliasDraft("");
    setValidationError(null);
  }

  function beginAliasEdit(course: CourseSummaryDTO) {
    if (mutationLocked || editingAliasId !== null) return;
    const currentTitle = displayTitleOf(course);
    const originalTitle = originalTitleOf(course);
    setEditingAliasId(course.id);
    setAliasDraft(currentTitle === originalTitle ? "" : currentTitle);
    setValidationError(null);
    setNotice(null);
    if (failure?.kind === "alias-write") setFailure(null);
  }

  function cancelAliasEdit(courseId: string) {
    if (localBusy !== null) return;
    clearAliasEditor();
    if (
      failure?.kind === "alias-write" &&
      failure.courseId === courseId
    ) {
      setFailure(null);
    }
  }

  function changeAliasDraft(courseId: string, next: string) {
    setAliasDraft(next);
    setValidationError(null);
    if (
      failure?.kind === "alias-write" &&
      failure.courseId === courseId
    ) {
      setFailure(null);
    }
  }

  function beginSorting() {
    if (
      mutationLocked ||
      editingAliasId !== null ||
      effectiveCourses.length < 2
    ) {
      return;
    }
    clearAliasEditor();
    setOrderDraft(effectiveCourses.map((course) => course.id));
    setSorting(true);
    setFailure(null);
    setNotice(null);
  }

  function cancelSorting() {
    if (localBusy !== null) return;
    setSorting(false);
    setOrderDraft([]);
    if (failure?.kind === "order-write") setFailure(null);
  }

  function moveCourse(courseId: string, direction: -1 | 1) {
    if (mutationLocked || localBusy !== null) return;
    const currentIndex = editableOrderIds.indexOf(courseId);
    const nextIndex = currentIndex + direction;
    if (
      currentIndex < 0 ||
      nextIndex < 0 ||
      nextIndex >= editableOrderIds.length
    ) {
      return;
    }
    const next = [...editableOrderIds];
    [next[currentIndex], next[nextIndex]] = [
      next[nextIndex],
      next[currentIndex],
    ];
    setOrderDraft(next);
    if (failure?.kind === "order-write") setFailure(null);
  }

  async function saveAlias(
    course: CourseSummaryDTO,
    alias: string | null,
  ) {
    if (operationLock.current || mutationLocked) return;
    operationLock.current = true;
    setLocalBusy(
      `${alias === null ? "alias-restore" : "alias-save"}:${course.id}`,
    );
    setFailure(null);
    setValidationError(null);
    setNotice(null);
    try {
      await backend.preferences.setAlias(course.id, alias);
      setAliasOverrides((current) => ({
        ...current,
        [course.id]: {
          displayTitle: alias ?? originalTitleOf(course),
          baseTitle: course.title,
        },
      }));
      clearAliasEditor();
      try {
        await onChanged();
        setNotice(alias === null ? "已恢复原名。" : "本地名称已保存。");
      } catch (caught) {
        const uiError = toUiError(caught);
        setFailure({
          kind: "alias-refresh",
          title: "刷新课程库失败",
          message: `已保存，刷新失败：${uiError.message}`,
        });
      }
    } catch (caught) {
      const uiError = toUiError(caught);
      setFailure({
        kind: "alias-write",
        courseId: course.id,
        alias,
        title: alias === null ? "恢复原名失败" : "保存本地名称失败",
        message: uiError.message,
      });
    } finally {
      operationLock.current = false;
      setLocalBusy(null);
    }
  }

  function submitAlias(course: CourseSummaryDTO) {
    if (operationLock.current || mutationLocked) return;
    const trimmed = aliasDraft.trim();
    if (trimmed.length < 1 || trimmed.length > 200) {
      setValidationError({
        courseId: course.id,
        message:
          trimmed.length < 1
            ? "本地名称不能为空；如需显示原名，请点“恢复原名”。"
            : "本地名称最多 200 个字符。",
      });
      return;
    }
    void saveAlias(course, trimmed);
  }

  function restoreOriginal(course: CourseSummaryDTO) {
    if (operationLock.current || mutationLocked) return;
    void saveAlias(course, null);
  }

  async function saveOrder(ids: string[]) {
    if (operationLock.current || mutationLocked) return;
    operationLock.current = true;
    setLocalBusy("order-save");
    setFailure(null);
    setNotice(null);
    try {
      await backend.preferences.setOrder(ids);
      setOrderOverride({
        ids: [...ids],
        baseKey: rawOrderKey,
      });
      setSorting(false);
      setOrderDraft([]);
      try {
        await onChanged();
        setNotice("课程顺序已保存。");
      } catch (caught) {
        const uiError = toUiError(caught);
        setFailure({
          kind: "order-refresh",
          title: "刷新课程库失败",
          message: `已保存，刷新失败：${uiError.message}`,
        });
      }
    } catch (caught) {
      const uiError = toUiError(caught);
      setSorting(false);
      setOrderDraft([]);
      setFailure({
        kind: "order-write",
        ids: [...ids],
        title: "保存课程顺序失败",
        message: uiError.message,
      });
    } finally {
      operationLock.current = false;
      setLocalBusy(null);
    }
  }

  async function retryFailure() {
    if (!failure || operationLock.current || localBusy !== null || busy) {
      return;
    }

    if (failure.kind === "alias-write") {
      const course = effectiveById.get(failure.courseId);
      if (course) {
        await saveAlias(course, failure.alias);
      }
      return;
    }

    if (failure.kind === "order-write") {
      await saveOrder(failure.ids);
      return;
    }

    operationLock.current = true;
    setLocalBusy("refresh");
    try {
      await onChanged();
      setFailure(null);
      setNotice("课程库已刷新。");
    } catch (caught) {
      const uiError = toUiError(caught);
      setFailure({
        ...failure,
        message: `已保存，刷新失败：${uiError.message}`,
      });
    } finally {
      operationLock.current = false;
      setLocalBusy(null);
    }
  }

  const countLabel =
    sorting || filteredCourses.length === effectiveCourses.length
      ? `${effectiveCourses.length} 门`
      : `${filteredCourses.length}/${effectiveCourses.length} 门`;

  return (
    <View style={styles.card} testID="course-library">
      <View style={styles.heading}>
        <View style={styles.headingText}>
          <Text style={styles.cardTitle}>我的课程</Text>
          <Text style={styles.cardSubtitle}>
            一门课一页。点任意课程回到学习页继续安排。
          </Text>
        </View>
        <View style={styles.headingSide}>
          <View style={styles.countPill}>
            <Text style={styles.countText}>{countLabel}</Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{
              disabled:
                mutationLocked ||
                sorting ||
                editingAliasId !== null ||
                effectiveCourses.length < 2,
            }}
            disabled={
              mutationLocked ||
              sorting ||
              editingAliasId !== null ||
              effectiveCourses.length < 2
            }
            onPress={beginSorting}
            style={({ pressed }) => [
              styles.orderStartButton,
              (mutationLocked ||
                sorting ||
                editingAliasId !== null ||
                effectiveCourses.length < 2) &&
                styles.buttonDisabled,
              pressed && !mutationLocked && styles.buttonPressed,
            ]}
            testID="course-order-start"
          >
            <Text style={styles.orderStartText}>调整顺序</Text>
          </Pressable>
        </View>
      </View>

      {!sorting && effectiveCourses.length > 0 ? (
        <>
          <View style={styles.searchRow}>
            <TextInput
              accessibilityLabel="搜索课程"
              autoCapitalize="none"
              autoCorrect={false}
              onChangeText={(next) => {
                setQuery(next);
                setNotice(null);
              }}
              placeholder="搜索原名、别名或作者"
              placeholderTextColor="#8A928E"
              returnKeyType="search"
              style={styles.searchInput}
              testID="course-search-input"
              value={query}
            />
            {query.length > 0 ? (
              <Pressable
                accessibilityLabel="清除搜索"
                accessibilityRole="button"
                onPress={() => {
                  setQuery("");
                  setNotice(null);
                }}
                style={({ pressed }) => [
                  styles.searchClear,
                  pressed && styles.buttonPressed,
                ]}
                testID="course-search-clear"
              >
                <Text style={styles.searchClearText}>清除</Text>
              </Pressable>
            ) : null}
          </View>
          <View style={styles.filterRow}>
            {FILTER_OPTIONS.map((option) => {
              const selected = filter === option.key;
              return (
                <Pressable
                  accessibilityRole="radio"
                  accessibilityState={{ checked: selected }}
                  key={option.key}
                  onPress={() => {
                    setFilter(option.key);
                    setNotice(null);
                  }}
                  style={({ pressed }) => [
                    styles.filterButton,
                    selected && styles.filterButtonActive,
                    pressed && styles.buttonPressed,
                  ]}
                  testID={`course-filter-${option.key}`}
                >
                  <Text
                    style={[
                      styles.filterText,
                      selected && styles.filterTextActive,
                    ]}
                  >
                    {option.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </>
      ) : null}

      {sorting ? (
        <View style={styles.sortingBanner}>
          <Text style={styles.sortingText}>
            使用上移、下移调整显示课程顺序。隐藏课程的位置保持不变。
          </Text>
          <View style={styles.sortingActions}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{
                disabled:
                  mutationLocked || !orderChanged,
              }}
              disabled={mutationLocked || !orderChanged}
              onPress={() => {
                void saveOrder(editableOrderIds);
              }}
              style={({ pressed }) => [
                styles.sortButton,
                styles.sortSaveButton,
                (mutationLocked || !orderChanged) &&
                  styles.buttonDisabled,
                pressed &&
                  !mutationLocked &&
                  orderChanged &&
                  styles.buttonPressed,
              ]}
              testID="course-order-save"
            >
              {localBusy === "order-save" ? (
                <ActivityIndicator color="#FFFDF8" size="small" />
              ) : null}
              <Text style={styles.sortSaveText}>
                {localBusy === "order-save" ? "保存中…" : "保存顺序"}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{
                disabled: busy || localBusy !== null,
              }}
              disabled={busy || localBusy !== null}
              onPress={cancelSorting}
              style={({ pressed }) => [
                styles.sortButton,
                styles.sortSecondaryButton,
                (busy || localBusy !== null) && styles.buttonDisabled,
                pressed &&
                  !busy &&
                  localBusy === null &&
                  styles.buttonPressed,
              ]}
              testID="course-order-cancel"
            >
              <Text style={styles.sortSecondaryText}>取消</Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      {failure ? (
        <View style={styles.errorBox} testID="course-library-error">
          <View style={styles.errorBody}>
            <Text style={styles.errorTitle}>{failure.title}</Text>
            <Text selectable style={styles.errorText}>
              {failure.message}
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{
              disabled: busy || localBusy !== null,
            }}
            disabled={busy || localBusy !== null}
            onPress={() => {
              void retryFailure();
            }}
            style={({ pressed }) => [
              styles.retryButton,
              (busy || localBusy !== null) && styles.buttonDisabled,
              pressed &&
                !busy &&
                localBusy === null &&
                styles.buttonPressed,
            ]}
            testID="course-library-retry"
          >
            <Text style={styles.retryText}>
              {localBusy === "refresh" ? "重试中…" : "重试"}
            </Text>
          </Pressable>
        </View>
      ) : null}

      {notice ? (
        <View style={styles.noticeBox} testID="course-library-notice">
          <Text selectable style={styles.noticeText}>
            {notice}
          </Text>
        </View>
      ) : null}

      {busy ? (
        <View style={styles.progressRow}>
          <ActivityIndicator color="#164E46" size="small" />
          <Text style={styles.progressText}>处理中…</Text>
        </View>
      ) : null}

      {effectiveCourses.length === 0 && !busy ? (
        <View style={styles.emptyBox} testID="course-library-empty">
          <Text style={styles.emptyTitle}>还没有显示中的课程</Text>
          <Text style={styles.emptyText}>
            请在下方粘贴 B 站链接并导入新课程；如有隐藏课程，可在“已隐藏课程”中恢复。
          </Text>
        </View>
      ) : effectiveCourses.length > 0 && sorting ? (
        sortingCourses.map((course) => {
          const draftIndex = editableOrderIds.indexOf(course.id);
          const displayTitle = displayTitleOf(course);
          const originalTitle = originalTitleOf(course);
          return (
            <View
              key={course.id}
              style={styles.libraryItem}
              testID={`course-card-${course.id}`}
            >
              <View
                style={styles.libraryMain}
                testID={`course-library-item-${course.id}`}
              >
                <Text style={styles.libraryIndex}>
                  {String(draftIndex + 1).padStart(2, "0")}
                </Text>
                <View style={styles.libraryItemBody}>
                  <Text style={styles.libraryItemTitle}>
                    {displayTitle}
                  </Text>
                  {displayTitle !== originalTitle ? (
                    <Text style={styles.libraryOriginalTitle}>
                      原名：{originalTitle}
                    </Text>
                  ) : null}
                  <Text style={styles.libraryItemMeta}>
                    {course.episodeCount} 集 · {course.plannableCount} 可排
                  </Text>
                </View>
              </View>
              <View style={styles.orderControls}>
                <Pressable
                  accessibilityLabel={`上移 ${displayTitle}`}
                  accessibilityRole="button"
                  accessibilityState={{
                    disabled:
                      mutationLocked || draftIndex <= 0,
                  }}
                  disabled={mutationLocked || draftIndex <= 0}
                  onPress={() => moveCourse(course.id, -1)}
                  style={({ pressed }) => [
                    styles.orderMoveButton,
                    (mutationLocked || draftIndex <= 0) &&
                      styles.buttonDisabled,
                    pressed &&
                      !mutationLocked &&
                      draftIndex > 0 &&
                      styles.buttonPressed,
                  ]}
                  testID={`course-order-up-${course.id}`}
                >
                  <Text style={styles.orderMoveText}>↑ 上移</Text>
                </Pressable>
                <Pressable
                  accessibilityLabel={`下移 ${displayTitle}`}
                  accessibilityRole="button"
                  accessibilityState={{
                    disabled:
                      mutationLocked ||
                      draftIndex === editableOrderIds.length - 1,
                  }}
                  disabled={
                    mutationLocked ||
                    draftIndex === editableOrderIds.length - 1
                  }
                  onPress={() => moveCourse(course.id, 1)}
                  style={({ pressed }) => [
                    styles.orderMoveButton,
                    (mutationLocked ||
                      draftIndex === editableOrderIds.length - 1) &&
                      styles.buttonDisabled,
                    pressed &&
                      !mutationLocked &&
                      draftIndex < editableOrderIds.length - 1 &&
                      styles.buttonPressed,
                  ]}
                  testID={`course-order-down-${course.id}`}
                >
                  <Text style={styles.orderMoveText}>↓ 下移</Text>
                </Pressable>
              </View>
            </View>
          );
        })
      ) : effectiveCourses.length > 0 &&
        filteredCourses.length === 0 ? (
        <View style={styles.emptyBox} testID="course-filter-empty">
          <Text style={styles.emptyTitle}>没有符合条件的课程</Text>
          <Text style={styles.emptyText}>
            可清除搜索词或切换筛选条件后重试。
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              setQuery("");
              setFilter("all");
              setNotice(null);
            }}
            style={({ pressed }) => [
              styles.clearFiltersButton,
              pressed && styles.buttonPressed,
            ]}
            testID="course-filter-clear-empty"
          >
            <Text style={styles.clearFiltersText}>清除搜索和筛选</Text>
          </Pressable>
        </View>
      ) : (
        filteredCourses.map((course) => {
          const index = fullIndexById.get(course.id) ?? 0;
          const isCurrent = course.id === currentId;
          const displayTitle = displayTitleOf(course);
          const originalTitle = originalTitleOf(course);
          const aliasEditing = editingAliasId === course.id;
          const aliasBusy =
            localBusy === `alias-save:${course.id}` ||
            localBusy === `alias-restore:${course.id}`;
          const validation =
            validationError?.courseId === course.id
              ? validationError.message
              : null;
          const itemSelectionDisabled =
            selectionLocked || editingAnotherCourse || sorting;
          return (
            <View
              key={course.id}
              style={[
                styles.libraryItem,
                isCurrent && styles.libraryItemActive,
              ]}
              testID={`course-card-${course.id}`}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityState={{
                  disabled: itemSelectionDisabled,
                  selected: isCurrent,
                }}
                disabled={itemSelectionDisabled}
                onPress={() => onSelect(course.id)}
                style={({ pressed }) => [
                  styles.libraryMain,
                  pressed &&
                    !itemSelectionDisabled &&
                    styles.buttonPressed,
                ]}
                testID={`course-library-item-${course.id}`}
              >
                <Text
                  style={[
                    styles.libraryIndex,
                    isCurrent && styles.libraryIndexActive,
                  ]}
                >
                  {String(index + 1).padStart(2, "0")}
                </Text>
                <View style={styles.libraryItemBody}>
                  <Text style={styles.libraryItemTitle}>
                    {displayTitle}
                  </Text>
                  {displayTitle !== originalTitle && !aliasEditing ? (
                    <Text style={styles.libraryOriginalTitle}>
                      原名：{originalTitle}
                    </Text>
                  ) : null}
                  <Text style={styles.libraryItemMeta}>
                    {course.episodeCount} 集 ·{" "}
                    {course.plannableCount} 可排
                    {course.ownerName ? ` · ${course.ownerName}` : ""}
                    {course.activePlan
                      ? ` · 计划至 ${course.activePlan.finishDate}`
                      : " · 尚未排期"}
                    {course.activePlan && course.planStale
                      ? " · 待重排"
                      : ""}
                  </Text>
                </View>
                <Text
                  style={
                    isCurrent
                      ? styles.libraryCurrentBadge
                      : styles.libraryOpenBadge
                  }
                >
                  {isCurrent ? "当前" : "进入 ›"}
                </Text>
              </Pressable>

              {!aliasEditing ? (
                <View style={styles.aliasToolbar}>
                  <Pressable
                    accessibilityLabel={`设置本地名称：${displayTitle}`}
                    accessibilityRole="button"
                    accessibilityState={{
                      disabled:
                        mutationLocked || editingAliasId !== null,
                    }}
                    disabled={
                      mutationLocked || editingAliasId !== null
                    }
                    onPress={() => beginAliasEdit(course)}
                    style={({ pressed }) => [
                      styles.aliasOpenButton,
                      (mutationLocked ||
                        editingAliasId !== null) &&
                        styles.buttonDisabled,
                      pressed &&
                        !mutationLocked &&
                        editingAliasId === null &&
                        styles.buttonPressed,
                    ]}
                    testID={`course-alias-${course.id}`}
                  >
                    <Text style={styles.aliasOpenText}>
                      设置本地名称
                    </Text>
                  </Pressable>
                </View>
              ) : (
                <View
                  style={styles.aliasPanel}
                  testID={`course-alias-editor-${course.id}`}
                >
                  <Text style={styles.aliasOriginal}>
                    原名：{originalTitle}
                  </Text>
                  <Text style={styles.aliasLabel}>本地名称</Text>
                  <TextInput
                    accessibilityLabel={`本地名称 ${originalTitle}`}
                    autoCapitalize="none"
                    autoCorrect={false}
                    editable={!aliasBusy && !mutationLocked}
                    onChangeText={(next) =>
                      changeAliasDraft(course.id, next)
                    }
                    placeholder="输入 1–200 个字符"
                    placeholderTextColor="#8A928E"
                    style={styles.aliasInput}
                    testID={`course-alias-input-${course.id}`}
                    value={aliasDraft}
                  />
                  <Text style={styles.aliasHint}>
                    仅在本机显示，不修改远端标题；允许与其他课程重名。
                  </Text>
                  {validation ? (
                    <Text
                      selectable
                      style={styles.validationText}
                      testID={`course-alias-validation-${course.id}`}
                    >
                      {validation}
                    </Text>
                  ) : null}
                  <View style={styles.aliasButtons}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{
                        disabled: mutationLocked,
                      }}
                      disabled={mutationLocked}
                      onPress={() => submitAlias(course)}
                      style={({ pressed }) => [
                        styles.aliasActionButton,
                        styles.aliasSaveButton,
                        mutationLocked && styles.buttonDisabled,
                        pressed &&
                          !mutationLocked &&
                          styles.buttonPressed,
                      ]}
                      testID={`course-alias-save-${course.id}`}
                    >
                      {localBusy === `alias-save:${course.id}` ? (
                        <ActivityIndicator
                          color="#FFFDF8"
                          size="small"
                        />
                      ) : null}
                      <Text style={styles.aliasSaveText}>
                        {localBusy === `alias-save:${course.id}`
                          ? "保存中…"
                          : "保存"}
                      </Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{
                        disabled: mutationLocked,
                      }}
                      disabled={mutationLocked}
                      onPress={() => restoreOriginal(course)}
                      style={({ pressed }) => [
                        styles.aliasActionButton,
                        styles.aliasRestoreButton,
                        mutationLocked && styles.buttonDisabled,
                        pressed &&
                          !mutationLocked &&
                          styles.buttonPressed,
                      ]}
                      testID={`course-alias-restore-${course.id}`}
                    >
                      {localBusy === `alias-restore:${course.id}` ? (
                        <ActivityIndicator
                          color="#164E46"
                          size="small"
                        />
                      ) : null}
                      <Text style={styles.aliasRestoreText}>
                        {localBusy === `alias-restore:${course.id}`
                          ? "恢复中…"
                          : "恢复原名"}
                      </Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{
                        disabled: busy || localBusy !== null,
                      }}
                      disabled={busy || localBusy !== null}
                      onPress={() => cancelAliasEdit(course.id)}
                      style={({ pressed }) => [
                        styles.aliasActionButton,
                        styles.aliasCancelButton,
                        (busy || localBusy !== null) &&
                          styles.buttonDisabled,
                        pressed &&
                          !busy &&
                          localBusy === null &&
                          styles.buttonPressed,
                      ]}
                      testID={`course-alias-cancel-${course.id}`}
                    >
                      <Text style={styles.aliasCancelText}>取消</Text>
                    </Pressable>
                  </View>
                </View>
              )}

              {!aliasEditing && !mutationLocked ? (
                <CourseActions
                  backend={backend}
                  course={course}
                  onChanged={onChanged}
                />
              ) : null}
            </View>
          );
        })
      )}
    </View>
  );
}

const monoFont = Platform.select({
  android: "monospace",
  default: "Courier",
});

const useStyles = makeStyles({
  card: {
    backgroundColor: "#FFFDF8",
    borderColor: "#DCD6C8",
    borderRadius: 14,
    borderWidth: 1,
    padding: 16,
  },
  heading: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: 10,
    justifyContent: "space-between",
  },
  headingText: {
    flex: 1,
  },
  headingSide: {
    alignItems: "flex-end",
    gap: 8,
  },
  cardTitle: {
    color: "#17211E",
    fontSize: 19,
    fontWeight: "700",
    marginBottom: 6,
  },
  cardSubtitle: {
    color: "#66706B",
    fontSize: 13,
    lineHeight: 19,
    marginBottom: 12,
  },
  countPill: {
    backgroundColor: "#E7F1EC",
    borderRadius: 20,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  countText: {
    color: "#164E46",
    fontFamily: monoFont,
    fontSize: 11,
    fontWeight: "700",
  },
  orderStartButton: {
    backgroundColor: "#EEF5F2",
    borderColor: "#B8CEC6",
    borderRadius: 9,
    borderWidth: 1,
    minHeight: 36,
    paddingHorizontal: 11,
    paddingVertical: 8,
  },
  orderStartText: {
    color: "#164E46",
    fontSize: 12,
    fontWeight: "700",
  },
  searchRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
  },
  searchInput: {
    backgroundColor: "#F8F5ED",
    borderColor: "#CFC8B9",
    borderRadius: 10,
    borderWidth: 1,
    color: "#17211E",
    flex: 1,
    fontSize: 13,
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  searchClear: {
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: 6,
  },
  searchClearText: {
    color: "#164E46",
    fontSize: 12,
    fontWeight: "700",
  },
  filterRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 7,
    marginTop: 10,
  },
  filterButton: {
    backgroundColor: "#F4EFE3",
    borderColor: "#E1DACB",
    borderRadius: 20,
    borderWidth: 1,
    paddingHorizontal: 11,
    paddingVertical: 7,
  },
  filterButtonActive: {
    backgroundColor: "#164E46",
    borderColor: "#164E46",
  },
  filterText: {
    color: "#5B655F",
    fontSize: 12,
    fontWeight: "600",
  },
  filterTextActive: {
    color: "#FFFDF8",
  },
  sortingBanner: {
    backgroundColor: "#EEF5F2",
    borderColor: "#C7D6D0",
    borderRadius: 10,
    borderWidth: 1,
    marginTop: 4,
    padding: 11,
  },
  sortingText: {
    color: "#21534A",
    fontSize: 12,
    lineHeight: 18,
  },
  sortingActions: {
    flexDirection: "row",
    gap: 8,
    marginTop: 9,
  },
  sortButton: {
    alignItems: "center",
    borderRadius: 9,
    flex: 1,
    flexDirection: "row",
    gap: 6,
    justifyContent: "center",
    minHeight: 42,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  sortSaveButton: {
    backgroundColor: "#164E46",
    borderColor: "#164E46",
    borderWidth: 1,
  },
  sortSaveText: {
    color: "#FFFDF8",
    fontSize: 13,
    fontWeight: "700",
  },
  sortSecondaryButton: {
    backgroundColor: "#FFFDF8",
    borderColor: "#CFC8B9",
    borderWidth: 1,
  },
  sortSecondaryText: {
    color: "#4A544F",
    fontSize: 13,
    fontWeight: "700",
  },
  libraryItem: {
    backgroundColor: "#FAF7EF",
    borderColor: "#E1DACB",
    borderRadius: 12,
    borderWidth: 1,
    marginTop: 10,
    minHeight: 64,
    overflow: "hidden",
  },
  libraryItemActive: {
    backgroundColor: "#EEF5F2",
    borderColor: "#9EBDB2",
  },
  libraryMain: {
    alignItems: "center",
    flexDirection: "row",
    gap: 11,
    minHeight: 64,
    paddingHorizontal: 12,
    paddingVertical: 11,
  },
  libraryIndex: {
    color: "#A2AAA6",
    fontFamily: monoFont,
    fontSize: 16,
    fontWeight: "700",
  },
  libraryIndexActive: {
    color: "#164E46",
  },
  libraryItemBody: {
    flex: 1,
  },
  libraryItemTitle: {
    color: "#17211E",
    fontSize: 15,
    fontWeight: "700",
    lineHeight: 20,
  },
  libraryOriginalTitle: {
    color: "#7A857F",
    fontSize: 11,
    lineHeight: 16,
    marginTop: 2,
  },
  libraryItemMeta: {
    color: "#66706B",
    fontSize: 11,
    lineHeight: 16,
    marginTop: 3,
  },
  libraryCurrentBadge: {
    backgroundColor: "#164E46",
    borderRadius: 20,
    color: "#FFFDF8",
    fontSize: 10,
    fontWeight: "700",
    overflow: "hidden",
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  libraryOpenBadge: {
    color: "#7D8782",
    fontSize: 11,
    fontWeight: "600",
  },
  aliasToolbar: {
    borderTopColor: "#E7E0D2",
    borderTopWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  aliasOpenButton: {
    alignSelf: "flex-start",
    backgroundColor: "#F8F5ED",
    borderColor: "#D7D0C1",
    borderRadius: 8,
    borderWidth: 1,
    minHeight: 36,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  aliasOpenText: {
    color: "#4A544F",
    fontSize: 12,
    fontWeight: "700",
  },
  aliasPanel: {
    backgroundColor: "#F8F5ED",
    borderTopColor: "#E7E0D2",
    borderTopWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 11,
  },
  aliasOriginal: {
    color: "#4A544F",
    fontSize: 12,
    fontWeight: "600",
    lineHeight: 18,
  },
  aliasLabel: {
    color: "#2A3531",
    fontSize: 12,
    fontWeight: "700",
    marginTop: 9,
  },
  aliasInput: {
    backgroundColor: "#FFFDF8",
    borderColor: "#CFC8B9",
    borderRadius: 9,
    borderWidth: 1,
    color: "#17211E",
    fontSize: 14,
    marginTop: 6,
    minHeight: 44,
    paddingHorizontal: 11,
    paddingVertical: 9,
  },
  aliasHint: {
    color: "#66706B",
    fontSize: 11,
    lineHeight: 16,
    marginTop: 6,
  },
  validationText: {
    color: "#8A5311",
    fontSize: 12,
    fontWeight: "600",
    lineHeight: 18,
    marginTop: 6,
  },
  aliasButtons: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 7,
    marginTop: 10,
  },
  aliasActionButton: {
    alignItems: "center",
    borderRadius: 8,
    borderWidth: 1,
    flexDirection: "row",
    gap: 6,
    justifyContent: "center",
    minHeight: 40,
    paddingHorizontal: 11,
    paddingVertical: 8,
  },
  aliasSaveButton: {
    backgroundColor: "#164E46",
    borderColor: "#164E46",
  },
  aliasRestoreButton: {
    backgroundColor: "#EEF5F2",
    borderColor: "#B8CEC6",
  },
  aliasCancelButton: {
    backgroundColor: "#FFFDF8",
    borderColor: "#CFC8B9",
  },
  aliasSaveText: {
    color: "#FFFDF8",
    fontSize: 12,
    fontWeight: "700",
  },
  aliasRestoreText: {
    color: "#164E46",
    fontSize: 12,
    fontWeight: "700",
  },
  aliasCancelText: {
    color: "#5B655F",
    fontSize: 12,
    fontWeight: "700",
  },
  orderControls: {
    borderTopColor: "#E7E0D2",
    borderTopWidth: 1,
    flexDirection: "row",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  orderMoveButton: {
    alignItems: "center",
    backgroundColor: "#EEF5F2",
    borderColor: "#B8CEC6",
    borderRadius: 8,
    borderWidth: 1,
    flex: 1,
    justifyContent: "center",
    minHeight: 40,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  orderMoveText: {
    color: "#164E46",
    fontSize: 12,
    fontWeight: "700",
  },
  errorBox: {
    alignItems: "flex-start",
    backgroundColor: "#FCEDEA",
    borderColor: "#E4B8AE",
    borderRadius: 9,
    borderWidth: 1,
    flexDirection: "row",
    gap: 10,
    marginTop: 12,
    padding: 11,
  },
  errorBody: {
    flex: 1,
  },
  errorTitle: {
    color: "#8F2D1D",
    fontSize: 13,
    fontWeight: "700",
    marginBottom: 4,
  },
  errorText: {
    color: "#7A2A1D",
    fontSize: 12,
    lineHeight: 18,
  },
  retryButton: {
    backgroundColor: "#FFFDF8",
    borderColor: "#D9AEA5",
    borderRadius: 8,
    borderWidth: 1,
    minHeight: 38,
    paddingHorizontal: 11,
    paddingVertical: 8,
  },
  retryText: {
    color: "#8F2D1D",
    fontSize: 12,
    fontWeight: "700",
  },
  noticeBox: {
    backgroundColor: "#ECF5F0",
    borderColor: "#C3D9CF",
    borderRadius: 9,
    borderWidth: 1,
    marginTop: 12,
    padding: 10,
  },
  noticeText: {
    color: "#164E46",
    fontSize: 12,
    lineHeight: 18,
  },
  progressRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    marginTop: 10,
  },
  progressText: {
    color: "#66706B",
    fontSize: 12,
  },
  emptyBox: {
    alignItems: "center",
    backgroundColor: "#F8F5ED",
    borderColor: "#E1DACB",
    borderRadius: 11,
    borderWidth: 1,
    marginTop: 12,
    padding: 16,
  },
  emptyTitle: {
    color: "#24302C",
    fontSize: 14,
    fontWeight: "700",
  },
  emptyText: {
    color: "#66706B",
    fontSize: 12,
    lineHeight: 18,
    marginTop: 5,
    textAlign: "center",
  },
  clearFiltersButton: {
    backgroundColor: "#164E46",
    borderRadius: 9,
    marginTop: 11,
    minHeight: 40,
    paddingHorizontal: 13,
    paddingVertical: 9,
  },
  clearFiltersText: {
    color: "#FFFDF8",
    fontSize: 12,
    fontWeight: "700",
  },
  buttonDisabled: {
    opacity: 0.45,
  },
  buttonPressed: {
    opacity: 0.8,
  },
});
