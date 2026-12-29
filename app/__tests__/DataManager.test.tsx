import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react-native";

import type { BackendServices } from "../../backend/src/index.ts";
import DataManager from "../components/DataManager.tsx";

jest.mock(
  "../modules/study-tools",
  () => ({
    openJson: jest.fn(),
    saveJson: jest.fn(),
    sha256: jest.fn(),
  }),
  { virtual: true },
);

interface BackupCounts {
  courses: number;
  episodes: number;
  tasks: number;
  watchRecords: number;
}

interface BackupPreview extends BackupCounts {
  changeId: string;
}

interface BackupMock {
  exportJson: jest.Mock<string, []>;
  preview: jest.Mock<BackupPreview, [string]>;
  apply: jest.Mock<unknown, [string]>;
  counts: jest.Mock<BackupCounts, []>;
  lastExport: jest.Mock<string | null, []>;
  markExport: jest.Mock<void, []>;
}

interface StudyToolsMock {
  openJson: jest.Mock<Promise<string | null>, []>;
  saveJson: jest.Mock<Promise<boolean>, [string]>;
  sha256: jest.Mock<string, [string]>;
}

const studyTools = jest.requireMock(
  "../modules/study-tools",
) as StudyToolsMock;

const LOCAL_COUNTS: BackupCounts = {
  courses: 3,
  episodes: 30,
  tasks: 12,
  watchRecords: 8,
};

const BACKUP_COUNTS: BackupCounts = {
  courses: 2,
  episodes: 20,
  tasks: 6,
  watchRecords: 4,
};

function makeBackend() {
  const backup: BackupMock = {
    exportJson: jest.fn(() => '{"exportedAt":"2026-12-30T08:00:00.000Z"}'),
    preview: jest.fn(),
    apply: jest.fn(),
    counts: jest.fn(() => LOCAL_COUNTS),
    lastExport: jest.fn(() => null),
    markExport: jest.fn(),
  };
  backup.preview.mockReturnValue({
    ...BACKUP_COUNTS,
    changeId: "backup-change-1",
  });
  const backend = { backup } as unknown as BackendServices;
  return { backend, backup };
}

async function openManager(
  backend: BackendServices,
  onRestored: () => void = jest.fn(),
) {
  await render(
    <DataManager backend={backend} onRestored={onRestored} />,
  );
  await fireEvent.press(screen.getByTestId("data-manager-toggle"));
}

beforeEach(() => {
  studyTools.openJson.mockReset().mockResolvedValue(null);
  studyTools.saveJson.mockReset().mockResolvedValue(false);
  studyTools.sha256.mockReset().mockReturnValue("a".repeat(64));
});

test("数据管理默认折叠，展开后显示上次成功导出和本机数据量", async () => {
  const { backend, backup } = makeBackend();
  const exportedAt = "2026-12-29T10:30:00.000Z";
  backup.lastExport.mockReturnValue(exportedAt);

  await render(
    <DataManager backend={backend} onRestored={jest.fn()} />,
  );
  expect(screen.queryByTestId("data-manager-content")).toBeNull();

  await fireEvent.press(screen.getByTestId("data-manager-toggle"));

  expect(screen.getByTestId("data-manager-content")).toBeOnTheScreen();
  expect(screen.getByTestId("data-manager-last-export")).toHaveTextContent(
    exportedAt,
  );
  const localCounts = within(
    screen.getByTestId("data-manager-local-counts"),
  );
  expect(localCounts.getByText("课程 3")).toBeOnTheScreen();
  expect(localCounts.getByText("单集 30")).toBeOnTheScreen();
  expect(localCounts.getByText("任务 12")).toBeOnTheScreen();
  expect(localCounts.getByText("观看历史 8")).toBeOnTheScreen();
  expect(backup.counts).toHaveBeenCalledTimes(1);
});

test("导出前显示明文确认，页内取消不生成文件，选择器取消不更新导出时间", async () => {
  const { backend, backup } = makeBackend();
  const oldExport = "2026-12-20T09:00:00.000Z";
  backup.lastExport.mockReturnValue(oldExport);
  studyTools.saveJson.mockResolvedValueOnce(false);

  await openManager(backend);
  await fireEvent.press(screen.getByTestId("data-export-button"));

  expect(screen.getByTestId("data-export-confirm-panel")).toBeOnTheScreen();
  expect(
    screen.getByText("备份未加密，请自行保管"),
  ).toBeOnTheScreen();
  expect(screen.getByText(/全部课程（含隐藏）/)).toBeOnTheScreen();
  expect(backup.exportJson).not.toHaveBeenCalled();
  expect(studyTools.saveJson).not.toHaveBeenCalled();

  await fireEvent.press(screen.getByTestId("data-export-cancel"));
  expect(screen.queryByTestId("data-export-confirm-panel")).toBeNull();
  expect(backup.exportJson).not.toHaveBeenCalled();

  await fireEvent.press(screen.getByTestId("data-export-button"));
  await fireEvent.press(screen.getByTestId("data-export-confirm"));

  await waitFor(() => {
    expect(studyTools.saveJson).toHaveBeenCalledWith(
      '{"exportedAt":"2026-12-30T08:00:00.000Z"}',
    );
    expect(screen.getByTestId("data-manager-notice")).toHaveTextContent(
      /已取消保存，上次成功导出时间未更新/,
    );
  });
  expect(backup.markExport).not.toHaveBeenCalled();
  expect(screen.getByTestId("data-manager-last-export")).toHaveTextContent(
    oldExport,
  );
});

test("文件保存成功后才记录导出时间，重复确认只写一次", async () => {
  const { backend, backup } = makeBackend();
  const oldExport = "2026-12-20T09:00:00.000Z";
  const newExport = "2026-12-30T08:05:00.000Z";
  backup.lastExport
    .mockReturnValueOnce(oldExport)
    .mockReturnValue(newExport);

  let finishSave!: (saved: boolean) => void;
  studyTools.saveJson.mockImplementationOnce(
    () =>
      new Promise<boolean>((resolve) => {
        finishSave = resolve;
      }),
  );

  await openManager(backend);
  await fireEvent.press(screen.getByTestId("data-export-button"));
  const confirm = screen.getByTestId("data-export-confirm");
  await fireEvent.press(confirm);
  await fireEvent.press(confirm);

  expect(backup.exportJson).toHaveBeenCalledTimes(1);
  expect(studyTools.saveJson).toHaveBeenCalledTimes(1);

  await act(async () => {
    finishSave(true);
  });
  await waitFor(() => {
    expect(backup.markExport).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("data-manager-last-export")).toHaveTextContent(
      newExport,
    );
  });
  expect(screen.getByTestId("data-manager-notice")).toHaveTextContent(
    /备份已导出/,
  );
});

test("保存备份异常不记录导出时间，并保留可重试的确认面板", async () => {
  const { backend, backup } = makeBackend();
  const oldExport = "2026-12-20T09:00:00.000Z";
  backup.lastExport.mockReturnValue(oldExport);
  studyTools.saveJson.mockRejectedValueOnce(new Error("存储空间不足"));

  await openManager(backend);
  await fireEvent.press(screen.getByTestId("data-export-button"));
  await fireEvent.press(screen.getByTestId("data-export-confirm"));

  await waitFor(() => {
    expect(screen.getByTestId("data-manager-error")).toHaveTextContent(
      /存储空间不足/,
    );
  });
  expect(backup.markExport).not.toHaveBeenCalled();
  expect(screen.getByTestId("data-export-confirm-panel")).toBeOnTheScreen();
  expect(screen.getByTestId("data-manager-last-export")).toHaveTextContent(
    oldExport,
  );
});

test("导入先展示导出时间和替换数量，取消不应用，确认后只提交一次", async () => {
  const { backend, backup } = makeBackend();
  const backupText = JSON.stringify({
    exportedAt: "2026-12-28T12:00:00.000Z",
    payload: {},
  });
  studyTools.openJson.mockResolvedValue(backupText);
  backup.preview
    .mockReturnValueOnce({
      ...BACKUP_COUNTS,
      changeId: "backup-change-1",
    })
    .mockReturnValueOnce({
      ...BACKUP_COUNTS,
      changeId: "backup-change-2",
    });

  let finishApply!: () => void;
  backup.apply.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishApply = resolve;
      }),
  );
  const onRestored = jest.fn(async () => undefined);

  await openManager(backend, onRestored);
  await fireEvent.press(screen.getByTestId("data-import-button"));

  await waitFor(() => {
    expect(screen.getByTestId("data-import-preview")).toBeOnTheScreen();
  });
  expect(backup.preview).toHaveBeenCalledWith(backupText);
  expect(screen.getByTestId("backup-preview-exported-at")).toHaveTextContent(
    "2026-12-28T12:00:00.000Z",
  );
  const previewCounts = within(
    screen.getByTestId("backup-preview-counts"),
  );
  expect(previewCounts.getByText("课程 2")).toBeOnTheScreen();
  expect(previewCounts.getByText("单集 20")).toBeOnTheScreen();
  const replacedCounts = within(
    screen.getByTestId("backup-replaced-counts"),
  );
  expect(replacedCounts.getByText("本地 课程 3")).toBeOnTheScreen();
  expect(replacedCounts.getByText("本地 观看历史 8")).toBeOnTheScreen();
  expect(
    screen.getByText("恢复将整库替换本机全部数据"),
  ).toBeOnTheScreen();

  await fireEvent.press(screen.getByTestId("backup-cancel-button"));
  expect(screen.queryByTestId("data-import-preview")).toBeNull();
  expect(backup.apply).not.toHaveBeenCalled();
  expect(onRestored).not.toHaveBeenCalled();

  await fireEvent.press(screen.getByTestId("data-import-button"));
  await waitFor(() => {
    expect(screen.getByTestId("data-import-preview")).toBeOnTheScreen();
  });
  const applyButton = screen.getByTestId("backup-apply-button");
  await fireEvent.press(applyButton);
  await fireEvent.press(applyButton);

  expect(backup.apply).toHaveBeenCalledTimes(1);
  expect(backup.apply).toHaveBeenCalledWith("backup-change-2");

  await act(async () => {
    finishApply();
  });
  await waitFor(() => {
    expect(onRestored).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("data-manager-notice")).toHaveTextContent(
      /备份已恢复/,
    );
  });
  expect(screen.queryByTestId("data-import-preview")).toBeNull();
});

test("文件选择取消不预览；恢复过期提示重新预览，工作区刷新失败只重试刷新", async () => {
  const { backend, backup } = makeBackend();
  studyTools.openJson.mockResolvedValueOnce(null);

  const onRestored = jest.fn(async () => undefined);
  await openManager(backend, onRestored);
  await fireEvent.press(screen.getByTestId("data-import-button"));
  await waitFor(() => {
    expect(screen.getByTestId("data-manager-notice")).toHaveTextContent(
      /已取消选择备份文件/,
    );
  });
  expect(backup.preview).not.toHaveBeenCalled();
  expect(backup.apply).not.toHaveBeenCalled();

  const backupText = '{"exportedAt":"2026-12-28T12:00:00.000Z"}';
  studyTools.openJson.mockResolvedValue(backupText);
  backup.preview
    .mockReturnValueOnce({
      ...BACKUP_COUNTS,
      changeId: "backup-change-old",
    })
    .mockReturnValueOnce({
      ...BACKUP_COUNTS,
      changeId: "backup-change-new",
    });
  backup.apply
    .mockImplementationOnce(() => {
      throw {
        code: "PREVIEW_EXPIRED",
        message: "预览已过期",
      };
    });
  onRestored
    .mockRejectedValueOnce(new Error("工作区读取失败"))
    .mockResolvedValueOnce(undefined);

  await fireEvent.press(screen.getByTestId("data-import-button"));
  await waitFor(() => {
    expect(screen.getByTestId("data-import-preview")).toBeOnTheScreen();
  });
  await fireEvent.press(screen.getByTestId("backup-apply-button"));
  await waitFor(() => {
    expect(screen.getByTestId("data-manager-error")).toHaveTextContent(
      /备份文件或本机数据在预览后发生变化/,
    );
  });
  expect(screen.queryByTestId("data-import-preview")).toBeNull();
  expect(onRestored).not.toHaveBeenCalled();
  expect(screen.queryByTestId("data-manager-retry")).toBeNull();

  await fireEvent.press(screen.getByTestId("data-import-button"));
  await waitFor(() => {
    expect(screen.getByTestId("data-import-preview")).toBeOnTheScreen();
  });
  await fireEvent.press(screen.getByTestId("backup-apply-button"));
  await waitFor(() => {
    expect(screen.getByTestId("data-manager-error")).toHaveTextContent(
      /备份已恢复，但刷新工作区失败/,
    );
  });
  expect(backup.apply).toHaveBeenCalledTimes(2);
  expect(backup.apply).toHaveBeenLastCalledWith("backup-change-new");
  expect(onRestored).toHaveBeenCalledTimes(1);

  await fireEvent.press(screen.getByTestId("data-manager-retry"));
  await waitFor(() => {
    expect(onRestored).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("data-manager-notice")).toHaveTextContent(
      /工作区已重新读取/,
    );
  });
  expect(backup.apply).toHaveBeenCalledTimes(2);
});
