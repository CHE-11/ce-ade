import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChatMarkdown } from "./ChatMarkdown";
import { api, Locked, type Chat } from "../lib/api";

type Page = { messages: Chat["messages"]; cursor?: string };
export function ChatTimeline({
  chat,
  pages,
  disabled,
  locked,
}: {
  chat: Chat;
  pages: boolean;
  disabled: boolean;
  locked: () => void;
}) {
  const [past, setPast] = useState<Page>({
    messages: [],
    cursor: chat.historyCursor,
  });
  const auto =
    pages &&
    !chat.messages.length &&
    chat.historyCursor === "latest" &&
    !disabled;
  const [error, warn] = useState("");
  const [loading, setLoading] = useState(false);
  const [follow, setFollow] = useState(true);
  const anchor = useRef<number | null>(null);

  const [copy, setCopy] = useState("");
  const [visible, expand] = useState(100);
  const ids = new Set(chat.messages.map((m) => m.id).filter(Boolean));
  const all = [
    ...past.messages.filter((m) => !m.id || !ids.has(m.id)),
    ...chat.messages,
  ];
  const last = chat.messages.at(-1)?.text;
  useEffect(() => {
    const scroll = () =>
      setFollow(
        document.documentElement.scrollHeight -
          window.scrollY -
          window.innerHeight <
          100,
      );
    window.addEventListener("scroll", scroll);
    return () => window.removeEventListener("scroll", scroll);
  }, []);
  useLayoutEffect(() => {
    if (anchor.current !== null) {
      window.scrollBy(
        0,
        document.documentElement.scrollHeight - anchor.current,
      );
      anchor.current = null;
    } else if (follow)
      window.scrollTo(0, document.documentElement.scrollHeight);
  }, [last, follow, past, visible]);
  useEffect(() => {
    if (!auto) return;
    let live = true;
    void api<Page>("chats/" + encodeURIComponent(chat.id) + "/history", {
      turn: chat.turn,
      cursor: "latest",
    })
      .then((result) => {
        if (live) setPast(result);
      })
      .catch((e) => {
        if (!live) return;
        if (e instanceof Locked) warn("Sign in again to load history.");
        else warn("Could not load saved messages.");
      });
    return () => {
      live = false;
    };
  }, [auto, chat.id, chat.turn]);
  async function earlier() {
    if (loading) return;
    if (all.length > visible) {
      anchor.current = document.documentElement.scrollHeight;
      expand((v) => v + 80);
      return;
    }
    setLoading(true);
    try {
      const result = await api<Page>(
        "chats/" + encodeURIComponent(chat.id) + "/history",
        { turn: chat.turn, cursor: past.cursor },
      );
      anchor.current = document.documentElement.scrollHeight;
      setPast({
        messages: [...result.messages, ...past.messages],
        cursor: result.cursor,
      });
      expand((v) => v + 80);
      warn("");
    } catch (e) {
      if (e instanceof Locked) locked();
      else warn("Could not load earlier messages. Try again.");
    } finally {
      setLoading(false);
    }
  }
  return (
    <div>
      {(all.length > visible || (pages && past.cursor)) && (
        <button
          className="secondary"
          disabled={loading || disabled}
          onClick={earlier}
        >
          {loading
            ? "Loading…"
            : all.length
              ? "Load earlier messages"
              : "Open saved messages"}
        </button>
      )}
      {error && <p role="alert">{error}</p>}
      {all.slice(-visible).map((m, i) =>
        m.role === "Tool" ? (
          <details key={i}>
            <summary>{m.text.split(" · ")[0]}</summary>
            <pre>{m.text}</pre>
          </details>
        ) : (
          <article className={`${m.role === "You" ? "bubble" : "answer"} padding-1`} key={i}>
            <small>{m.role}</small>
            <ChatMarkdown
              skipHtml
              disallowedElements={["img"]}
              components={{
                pre: ({ children }) => (
                  <pre
                    onDoubleClick={(e) =>
                      void navigator.clipboard.writeText(
                        e.currentTarget.innerText,
                      )
                    }
                  >
                    {children}
                  </pre>
                ),
              }}
            >
              {m.text}
            </ChatMarkdown>
            <button
              className="copy"
              onClick={() =>
                navigator.clipboard
                  .writeText(m.text)
                  .then(() => setCopy(String(i)))
                  .catch(() => warn("Clipboard unavailable."))
              }
            >
              {copy === String(i) ? "Copied" : "Copy"}
            </button>
          </article>
        ),
      )}
      {chat.plan && (
        <article>
          <h2>Plan</h2>
          <ChatMarkdown skipHtml disallowedElements={["img"]}>
            {chat.plan}
          </ChatMarkdown>
        </article>
      )}
      {!follow && (
        <button className="jump" onClick={() => setFollow(true)}>
          Latest ↓
        </button>
      )}
    </div>
  );
}
