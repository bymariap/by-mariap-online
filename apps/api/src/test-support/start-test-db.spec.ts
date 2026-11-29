import { execSync } from "child_process";
import { GenericContainer } from "testcontainers";
import { startTestDb } from "../../test/helpers/db";

jest.mock("child_process", () => ({ execSync: jest.fn() }));
jest.mock("testcontainers", () => ({ GenericContainer: jest.fn() }));

describe("startTestDb", () => {
  const execSyncMock = execSync as jest.MockedFunction<typeof execSync>;
  const GenericContainerMock = GenericContainer as unknown as jest.Mock;

  afterEach(() => {
    jest.resetAllMocks();
  });

  it("stops a started container when migration deployment fails", async () => {
    const stop = jest.fn().mockResolvedValue(undefined);
    const container = {
      getHost: jest.fn().mockReturnValue("127.0.0.1"),
      getMappedPort: jest.fn().mockReturnValue(5432),
      stop,
    };
    const builder = {
      withEnvironment: jest.fn(),
      withExposedPorts: jest.fn(),
      start: jest.fn().mockResolvedValue(container),
    };
    builder.withEnvironment.mockReturnValue(builder);
    builder.withExposedPorts.mockReturnValue(builder);
    GenericContainerMock.mockImplementation(() => builder);
    execSyncMock.mockImplementation(() => {
      throw new Error("migration failed");
    });

    await expect(startTestDb()).rejects.toThrow("migration failed");
    expect(stop).toHaveBeenCalledTimes(1);
  });
});
