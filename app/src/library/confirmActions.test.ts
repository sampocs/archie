import { eq } from "drizzle-orm";

import * as schema from "@/db/schema";
import { makeTestDb } from "@/db/testDb";

import { confirmSignup } from "./confirmActions";

// expo-crypto and the app's state are native; the database is the app's real migrated schema.
jest.mock("expo-crypto", () => ({ randomUUID: () => require("crypto").randomUUID() }));
// Opening the link sends the app to the background; `mockAppState.set` is the owner coming and going.
const mockAppState = {
  listeners: new Set<(state: string) => void>(),
  set: (state: string) => mockAppState.listeners.forEach((listener) => listener(state)),
};
jest.mock("react-native", () => ({
  AppState: {
    addEventListener: (_event: string, listener: (state: string) => void) => {
      mockAppState.listeners.add(listener);
      return { remove: () => mockAppState.listeners.delete(listener) };
    },
  },
  Linking: { openURL: jest.fn() },
}));
jest.mock("@/db/client", () => ({ db: require("@/db/testDb").makeTestDb() }));
jest.mock("@/ui/haptics", () => ({ haptic: jest.fn() }));

const { db } = require("@/db/client") as { db: ReturnType<typeof makeTestDb> };
const { Linking } = require("react-native") as { Linking: { openURL: jest.Mock } };
const settle = () => new Promise((resolve) => setImmediate(resolve));

const GMAIL_LINK = "https://mail-settings.google.com/mail/vf-abc";

const seed = (id: string, overrides: Partial<typeof schema.sources.$inferInsert>) =>
  db
    .insert(schema.sources)
    .values({
      id, url: `newsletter:${id}`, kind: "newsletter", state: "inbox", intent: "queue", processing: "ready",
      createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z", ...overrides,
    })
    .run();
const row = (id: string) => db.select().from(schema.sources).where(eq(schema.sources.id, id)).get();
const queued = () => db.select().from(schema.outbox).all().map((entry) => ({ type: entry.type, payload: JSON.parse(entry.payload) }));

beforeEach(() => {
  db.delete(schema.outbox).run();
  db.delete(schema.sources).run();
  // Safari opens and the owner is back a moment later.
  Linking.openURL.mockImplementation(async () => {
    mockAppState.set("background");
    setImmediate(() => mockAppState.set("active"));
  });
});

describe("confirmSignup", () => {
  it("allows the sender (un-pending its waiting issue) before deleting the confirmation", async () => {
    seed("confirm", { confirmUrl: "https://example.com/confirm", sender: "Example Weekly" });
    seed("issue", { sender: "Example Weekly", senderPending: true });

    expect(await confirmSignup({ ...row("confirm")! })).toBe(true);

    expect(row("issue")).toMatchObject({ senderPending: false, processing: "pending" });
    expect(row("confirm")?.deletedAt).not.toBeNull();
    expect(queued()).toEqual([
      { type: "set_sender_status", payload: { source_id: "confirm", status: "allowed" } },
      { type: "delete_source", payload: { id: "confirm" } },
    ]);
  });

  it("does not allow anyone for Gmail forwarding, but still deletes the email", async () => {
    seed("gmail", { confirmUrl: GMAIL_LINK, sender: "Gmail Team" });
    seed("issue", { sender: "Gmail Team", senderPending: true });

    expect(await confirmSignup({ ...row("gmail")! })).toBe(true);

    expect(row("issue")).toMatchObject({ senderPending: true });
    expect(queued()).toEqual([{ type: "delete_source", payload: { id: "gmail" } }]);
  });

  it("keeps the email while the owner is still in Safari", async () => {
    seed("confirm", { confirmUrl: "https://example.com/confirm", sender: "Example Weekly" });
    Linking.openURL.mockImplementation(async () => mockAppState.set("inactive"));

    const confirming = confirmSignup({ ...row("confirm")! });
    mockAppState.set("active");
    await settle();
    expect(row("confirm")?.deletedAt).toBeNull();

    mockAppState.set("background");
    await settle();
    expect(row("confirm")?.deletedAt).toBeNull();

    mockAppState.set("active");
    expect(await confirming).toBe(true);
    expect(row("confirm")?.deletedAt).not.toBeNull();
    expect(mockAppState.listeners.size).toBe(0);
  });

  it("neither allows nor deletes when Safari never opens", async () => {
    seed("confirm", { confirmUrl: "https://example.com/confirm", sender: "Example Weekly" });
    Linking.openURL.mockRejectedValue(new Error("no browser"));

    expect(await confirmSignup({ ...row("confirm")! })).toBe(false);

    expect(row("confirm")?.deletedAt).toBeNull();
    expect(queued()).toEqual([]);
  });
});
