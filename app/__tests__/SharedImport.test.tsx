import { act, fireEvent, render, screen } from "@testing-library/react-native";

jest.mock("../modules/study-tools", () => ({ onShare: jest.fn(), takeShare: jest.fn() }));

import { onShare, takeShare } from "../modules/study-tools";
import SharedImport from "../components/SharedImport.tsx";

const takeMock = takeShare as unknown as jest.Mock;
const onShareMock = onShare as unknown as jest.Mock;
const VIDEO = "https://www.bilibili.com/video/BV1xx411c7mD?p=2&spm_id_from=333.999";
const FAVORITE = "https://space.bilibili.com/12345/favlist?fid=67890";

let listener: (() => void) | null = null;
let unsubscribe: jest.Mock;

beforeEach(() => {
  listener = null;
  unsubscribe = jest.fn();
  takeMock.mockReset().mockReturnValue(null);
  onShareMock.mockReset().mockImplementation((callback: () => void) => {
    listener = callback; return unsubscribe;
  });
});

async function emitShare(text: string) {
  takeMock.mockReturnValueOnce(text);
  await act(async () => { listener?.(); });
}

test("冷启动消费待处理分享，过滤重复 intent，并回传规范化视频链接", async () => {
  const onVideo = jest.fn();
  const onFavorite = jest.fn();
  const text = `【课程分享】${VIDEO}`;
  takeMock.mockReturnValueOnce(text);

  const view = await render(<SharedImport busy={false} onFavorite={onFavorite} onVideo={onVideo} />);

  expect(screen.getByTestId("shared-import-option-0")).toHaveTextContent(/BV1xx411c7mD/);
  await fireEvent.press(screen.getByTestId("shared-import-option-0"));
  expect(onVideo).toHaveBeenCalledWith("https://www.bilibili.com/video/BV1xx411c7mD");
  expect(onFavorite).not.toHaveBeenCalled();
  expect(screen.queryByTestId("shared-import-panel")).toBeNull();

  await emitShare(text);
  expect(screen.queryByTestId("shared-import-panel")).toBeNull();

  await emitShare("https://www.bilibili.com/video/BV1yy411c7mE");
  expect(screen.getByTestId("shared-import-panel")).toBeOnTheScreen();
  await fireEvent.press(screen.getByTestId("shared-import-close"));
  await emitShare("https://b23.tv/abc123");
  expect(screen.getByTestId("shared-import-option-0")).toHaveTextContent(/视频短链/);
  await fireEvent.press(screen.getByTestId("shared-import-option-0"));
  expect(onVideo).toHaveBeenLastCalledWith("https://b23.tv/abc123");

  await view.unmount();
  expect(unsubscribe).toHaveBeenCalledTimes(1);
});

test("运行中事件支持多候选选择，忙碌时禁用，选择后关闭面板", async () => {
  const onVideo = jest.fn();
  const onFavorite = jest.fn();
  takeMock.mockReturnValueOnce(null);
  const view = await render(<SharedImport busy={false} onFavorite={onFavorite} onVideo={onVideo} />);
  expect(screen.queryByTestId("shared-import-panel")).toBeNull();

  await emitShare(`视频 ${VIDEO} 收藏夹 ${FAVORITE}`);
  expect(screen.getByTestId("shared-import-message")).toHaveTextContent(/识别到 2 个链接/);
  expect(screen.getByTestId("shared-import-option-0")).toHaveTextContent(/视频 · BV1xx411c7mD/);
  expect(screen.getByTestId("shared-import-option-1")).toHaveTextContent(/收藏夹 · 67890/);
  expect(screen.getByText(/收藏夹仅支持公开链接/)).toBeOnTheScreen();

  await view.rerender(<SharedImport busy onFavorite={onFavorite} onVideo={onVideo} />);
  await fireEvent.press(screen.getByTestId("shared-import-option-1"));
  expect(onFavorite).not.toHaveBeenCalled();

  await view.rerender(<SharedImport busy={false} onFavorite={onFavorite} onVideo={onVideo} />);
  await fireEvent.press(screen.getByTestId("shared-import-option-1"));
  expect(onFavorite).toHaveBeenCalledWith(FAVORITE);
  expect(onVideo).not.toHaveBeenCalled();
  expect(screen.queryByTestId("shared-import-panel")).toBeNull();
});

test("私密收藏夹、站外链接和无链接分别显示可关闭错误面板", async () => {
  const onVideo = jest.fn();
  const onFavorite = jest.fn();
  takeMock.mockReturnValueOnce(`【私密收藏夹】${FAVORITE}`);
  const view = await render(<SharedImport busy={false} onFavorite={onFavorite} onVideo={onVideo} />);

  expect(screen.getByTestId("shared-import-panel")).toHaveTextContent(/暂不支持私密收藏夹/);
  expect(screen.queryByTestId("shared-import-option-0")).toBeNull();
  await fireEvent.press(screen.getByTestId("shared-import-close"));
  expect(screen.queryByTestId("shared-import-panel")).toBeNull();

  await emitShare("https://example.com/video/BV1xx411c7mD");
  expect(screen.getByTestId("shared-import-panel")).toHaveTextContent(/只允许 B 站官方视频域名/);
  await fireEvent.press(screen.getByTestId("shared-import-close"));

  await emitShare("只分享了一段文字，没有链接");
  expect(screen.getByTestId("shared-import-panel")).toHaveTextContent(/没有可识别的 B 站链接/);
  expect(onVideo).not.toHaveBeenCalled();
  expect(onFavorite).not.toHaveBeenCalled();
  await view.unmount();
});
