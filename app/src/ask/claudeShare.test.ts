import {
  chatFromSnapshot,
  claudeShareId,
  MAX_IMPORTED_MESSAGE_LENGTH,
} from "./claudeShare";

const ID = "a229d291-6800-4cb8-a0df-896a47602ca0";
const text = (words: string) => ({ type: "text", text: words });
const human = (...content: object[]) => ({
  sender: "human",
  text: "",
  content,
});
const assistant = (...content: object[]) => ({
  sender: "assistant",
  text: "",
  content,
});

describe("claudeShareId", () => {
  it("finds the id in a link, in shared text or with odd casing", () => {
    expect(claudeShareId(`https://claude.ai/share/${ID}`)).toBe(ID);
    expect(
      claudeShareId(
        `Look at this: https://claude.ai/share/${ID.toUpperCase()}?utm=x`,
      ),
    ).toBe(ID);
    expect(claudeShareId(`https://www.claude.ai/share/${ID}`)).toBe(ID);
  });

  it("is null for other Claude pages and other sites", () => {
    expect(claudeShareId(`https://claude.ai/chat/${ID}`)).toBeNull();
    expect(claudeShareId(`https://example.com/share/${ID}`)).toBeNull();
    expect(claudeShareId("https://claude.ai/share/not-an-id")).toBeNull();
  });
});

describe("chatFromSnapshot", () => {
  it("keeps only the words, as question-answer turns, under Claude's title", () => {
    const snapshot = {
      snapshot_name: "  JWT expiry  ",
      chat_messages: [
        human(text("Why short expiry?")),
        assistant(
          { type: "thinking", thinking: "hmm" },
          text("Revocation."),
          { type: "tool_use", name: "web_search", input: {} },
          { type: "tool_result", content: [] },
          text("So keep it short."),
        ),
      ],
    };

    expect(chatFromSnapshot(snapshot)).toEqual({
      title: "JWT expiry",
      messages: [
        { role: "user", text: "Why short expiry?" },
        { role: "assistant", text: "Revocation.\n\nSo keep it short." },
      ],
    });
  });

  it("reads the flat text when a message has no text blocks", () => {
    const snapshot = {
      chat_messages: [
        { sender: "human", text: "Hi?" },
        { sender: "assistant", text: "Hello." },
      ],
    };

    expect(chatFromSnapshot(snapshot)?.messages).toEqual([
      { role: "user", text: "Hi?" },
      { role: "assistant", text: "Hello." },
    ]);
    expect(chatFromSnapshot(snapshot)?.title).toBeNull();
  });

  it("joins turns from one side, drops an opening answer and an unanswered last question", () => {
    const snapshot = {
      chat_messages: [
        assistant(text("Welcome")),
        human(text("One")),
        human(text("Two")),
        human({ type: "image" }),
        assistant(text("Both.")),
        human(text("Still there?")),
      ],
    };

    expect(chatFromSnapshot(snapshot)?.messages).toEqual([
      { role: "user", text: "One\n\nTwo" },
      { role: "assistant", text: "Both." },
    ]);
  });

  it("is null when nothing was answered or the body isn't a snapshot", () => {
    expect(
      chatFromSnapshot({ chat_messages: [human(text("Hello?"))] }),
    ).toBeNull();
    expect(chatFromSnapshot({ error: "not found" })).toBeNull();
    expect(chatFromSnapshot("<html>Just a moment...</html>")).toBeNull();
  });

  it("cuts a message past the server's limit without splitting an emoji", () => {
    const long = "a".repeat(MAX_IMPORTED_MESSAGE_LENGTH - 1) + "😀😀";
    const chat = chatFromSnapshot({
      chat_messages: [human(text("Q")), assistant(text(long))],
    });

    expect(Array.from(chat?.messages[1].text ?? "")).toHaveLength(
      MAX_IMPORTED_MESSAGE_LENGTH,
    );
    expect(chat?.messages[1].text.endsWith("a😀")).toBe(true);
  });
});
