import "@testing-library/react-native";

jest.mock("expo-status-bar", () => ({
  StatusBar: () => null,
}));

jest.mock("expo-sqlite", () => ({
  openDatabaseSync: jest.fn(() => {
    throw new Error("Unit tests must inject a workspace API instead of opening SQLite.");
  }),
}));
