import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { Linking, PermissionsAndroid, Platform } from "react-native";

import type { BackendServices } from "../../backend/src/index.ts";
import ReminderSettings from "../components/ReminderSettings";
import { configureReminder } from "../modules/study-tools";

jest.mock("../modules/study-tools", () => ({ configureReminder: jest.fn() }));

const mockConfigure = configureReminder as jest.MockedFunction<typeof configureReminder>;

function makeBackend(initial = { enabled: false, time: "20:00" }) {
  let current = { ...initial };
  const reminder = jest.fn(() => current);
  const setReminder = jest.fn((enabled: boolean, time: string) => {
    current = { enabled, time };
  });
  const backend = {
    preferences: { reminder, setReminder },
  } as unknown as BackendServices;
  return { backend, reminder, setReminder, current: () => current };
}

async function mount(initial?: { enabled: boolean; time: string }) {
  const state = makeBackend(initial);
  await render(<ReminderSettings backend={state.backend} />);
  await waitFor(() =>
    expect(screen.getByTestId("reminder-time-input").props.editable).toBe(true),
  );
  mockConfigure.mockClear();
  state.setReminder.mockClear();
  return state;
}

beforeEach(() => {
  jest.clearAllMocks();
  Object.defineProperty(Platform, "Version", { configurable: true, value: 33 });
});

afterEach(() => {
  jest.restoreAllMocks();
});

test("装载后端偏好并同步原生，默认关闭", async () => {
  const state = makeBackend();
  await render(<ReminderSettings backend={state.backend} />);
  await waitFor(() =>
    expect(screen.getByTestId("reminder-time-input").props.editable).toBe(true),
  );
  expect(screen.getByTestId("reminder-enabled-switch").props.value).toBe(false);
  expect(screen.getByTestId("reminder-time-input").props.value).toBe("20:00");
  expect(mockConfigure).toHaveBeenCalledWith(false, "20:00");
});

test("Android 13+ 拒绝后不保存，可重试或打开系统设置", async () => {
  const state = await mount();
  const request = jest
    .spyOn(PermissionsAndroid, "request")
    .mockResolvedValueOnce(PermissionsAndroid.RESULTS.DENIED)
    .mockResolvedValueOnce(PermissionsAndroid.RESULTS.GRANTED);
  const openSettings = jest
    .spyOn(Linking, "openSettings")
    .mockResolvedValue(undefined);

  await fireEvent(screen.getByTestId("reminder-enabled-switch"), "valueChange", true);
  await screen.findByTestId("reminder-retry-permission");
  expect(request).toHaveBeenCalledWith(
    PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS,
  );
  expect(state.setReminder).not.toHaveBeenCalled();
  expect(mockConfigure).not.toHaveBeenCalled();

  await fireEvent.press(screen.getByTestId("reminder-open-settings"));
  await waitFor(() => expect(openSettings).toHaveBeenCalledTimes(1));
  await fireEvent.press(screen.getByTestId("reminder-retry-permission"));
  await waitFor(() =>
    expect(state.setReminder).toHaveBeenCalledWith(true, "20:00"),
  );
  expect(mockConfigure).toHaveBeenCalledWith(true, "20:00");
  expect(screen.getByTestId("reminder-enabled-switch").props.value).toBe(true);
});

test("非法时间不保存，合法时间防重复提交", async () => {
  const state = await mount();
  const input = screen.getByTestId("reminder-time-input");

  await fireEvent.changeText(input, "25:00");
  await fireEvent.press(screen.getByTestId("reminder-save-time"));
  expect(screen.getByText(/请输入 HH:mm 格式的时间/)).toBeTruthy();
  expect(state.setReminder).not.toHaveBeenCalled();

  await fireEvent.changeText(input, "07:45");
  const save = screen.getByTestId("reminder-save-time");
  let release!: () => void;
  const original = state.setReminder.getMockImplementation()!;
  state.setReminder.mockImplementationOnce(
    (enabled, time) =>
      new Promise<void>((resolve) => {
        release = () => {
          original(enabled, time);
          resolve();
        };
      }),
  );
  await fireEvent.press(save);
  expect(state.setReminder).toHaveBeenCalledTimes(1);
  await fireEvent.press(save);
  expect(state.setReminder).toHaveBeenCalledTimes(1);
  await act(async () => release());
  await waitFor(() =>
    expect(state.setReminder).toHaveBeenCalledWith(false, "07:45"),
  );
  expect(state.setReminder).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(mockConfigure).toHaveBeenCalledWith(false, "07:45"));
  expect(mockConfigure).toHaveBeenCalledTimes(1);
});

test("原生失败时回滚后端与原生状态", async () => {
  const state = await mount();
  jest
    .spyOn(PermissionsAndroid, "request")
    .mockResolvedValue(PermissionsAndroid.RESULTS.GRANTED);
  mockConfigure.mockImplementationOnce(() => {
    throw new Error("原生失败");
  });

  await fireEvent(screen.getByTestId("reminder-enabled-switch"), "valueChange", true);
  await waitFor(() => expect(state.setReminder).toHaveBeenCalledTimes(2));
  expect(state.setReminder.mock.calls).toEqual([
    [true, "20:00"],
    [false, "20:00"],
  ]);
  expect(state.current()).toEqual({ enabled: false, time: "20:00" });
  expect(screen.getByTestId("reminder-enabled-switch").props.value).toBe(false);
});

test("后端保存失败时不调用原生", async () => {
  const state = await mount();
  jest
    .spyOn(PermissionsAndroid, "request")
    .mockResolvedValue(PermissionsAndroid.RESULTS.GRANTED);
  state.setReminder.mockImplementationOnce(() => {
    throw new Error("磁盘已满");
  });

  await fireEvent.press(screen.getByTestId("reminder-save-time"));
  await waitFor(() => expect(screen.getByText(/保存失败：磁盘已满/)).toBeTruthy());
  expect(state.setReminder).toHaveBeenCalledTimes(1);
  expect(mockConfigure).not.toHaveBeenCalled();
});
