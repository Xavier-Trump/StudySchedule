import { render, screen } from "@testing-library/react-native";
import { Text } from "react-native";

test("Jest Expo can render React Native components", async () => {
  await render(<Text>test harness ready</Text>);

  expect(screen.getByText("test harness ready")).toBeOnTheScreen();
});
