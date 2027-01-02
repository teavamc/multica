// @vitest-environment jsdom

import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  type RenderResult,
} from "@testing-library/react";
import {
  QueryClient,
  QueryClientProvider,
  focusManager,
} from "@tanstack/react-query";
import { api } from "@multica/core/api";
import {
  chatKeys,
  mergeTaskMessagesBySeq,
} from "@multica/core/chat/queries";
import { useTranscriptViewStore } from "@multica/core/agents/stores";
import type { AgentTask } from "@multica/core/types/agent";
import type { TaskMessagePayload } from "@multica/core/types/events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TranscriptButton } from "./transcript-button";
import type { TimelineItem } from "./build-timeline";

vi.mock("@multica/core/api", () => ({
  api: {
    listTaskMessages: vi.fn(),
    listTaskMessagesWindow: vi.fn(),
  },
}));

// The run a mounted dialog holds a subscription for, with its ack callback.
const subscription = vi.hoisted(() => ({
  taskId: null as string | null | undefined,
  onSubscribed: () => {},
}));
const wsState = vi.hoisted(() => ({
  status: "connected" as "connecting" | "connected" | "reconnecting" | "offline",
  listeners: new Set<() => void>(),
  set(next: "connecting" | "connected" | "reconnecting" | "offline") {
    wsState.status = next;
    for (const listener of wsState.listeners) listener();
  },
}));
vi.mock("@multica/core/realtime", () => ({
  useTaskMessageSubscription: (taskId: string | null | undefined, onSubscribed: () => void) => {
    subscription.taskId = taskId;
    subscription.onSubscribed = onSubscribed;
  },
  useOptionalWS: () => ({
    subscribeStatus: (listener: () => void) => {
      wsState.listeners.add(listener);
      return () => {
        wsState.listeners.delete(listener);
      };
    },
    getStatus: () => wsState.status,
  }),
}));

// Render the timeline items so tests can assert the dialog grows in place.
// `tool_use` / `tool_result` entries don't coalesce, so each message stays a
// distinct row — unlike adjacent text/thinking, which buildTimeline merges.
vi.mock("./agent-transcript-dialog", () => ({
  AgentTranscriptDialog: ({
    open,
    onOpenChange,
    items,
    transcriptComplete,
    transcriptLoadFailed,
    transcriptStale,
    onRetryTranscript,
    onTranscriptPurged,
  }: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    items: TimelineItem[];
    transcriptComplete?: boolean;
    transcriptLoadFailed?: boolean;
    transcriptStale?: boolean;
    onRetryTranscript?: () => void;
    onTranscriptPurged?: () => void;
  }) =>
    open ? (
      <div
        role="dialog"
        data-testid="transcript-dialog"
        data-complete={String(transcriptComplete ?? true)}
        data-load-failed={String(Boolean(transcriptLoadFailed))}
        data-stale={String(Boolean(transcriptStale))}
      >
        <button type="button" onClick={() => onOpenChange(false)}>
          Close
        </button>
        {onTranscriptPurged && (
          <button type="button" onClick={onTranscriptPurged}>
            Purge
          </button>
        )}
        {transcriptLoadFailed && onRetryTranscript ? (
          <button type="button" onClick={onRetryTranscript}>
            Try again
          </button>
        ) : !transcriptComplete ? (
          <span role="status">Loading full transcript...</span>
        ) : null}
        {items.map((item) => (
          <div key={item.seq} data-testid="event" data-seq={item.seq} />
        ))}
      </div>
    ) : null,
}));

const LIVE_TASK_ID = "4a2e8d1c-7f9b-4e2a-9c1d-123456789abc";

const baseTask: AgentTask = {
  id: LIVE_TASK_ID,
  agent_id: "agent-1",
  runtime_id: "",
  issue_id: "issue-1",
  status: "running",
  priority: 0,
  dispatched_at: "2026-05-15T10:00:05.000Z",
  started_at: "2026-05-15T10:00:06.000Z",
  completed_at: null,
  result: null,
  error: null,
  created_at: "2026-05-15T10:00:00.000Z",
};

const msg = (seq: number, tool: string): TaskMessagePayload => ({
  task_id: LIVE_TASK_ID,
  issue_id: "issue-1",
  seq,
  type: "tool_use",
  tool,
  input: { i: String(seq) },
});

function newClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
}

function renderWith(qc: QueryClient, ui: React.ReactNode): RenderResult {
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

const listTaskMessages = vi.mocked(api.listTaskMessages);
const listTaskMessagesWindow = vi.mocked(api.listTaskMessagesWindow);

function mockWindowWithOneMessage() {
  listTaskMessagesWindow.mockReset();
  listTaskMessagesWindow.mockResolvedValue({ messages: [msg(1, "Bash")], truncated: false });
}

beforeEach(() => {
  listTaskMessages.mockReset();
  listTaskMessages.mockResolvedValue([]);
  listTaskMessagesWindow.mockReset();
  listTaskMessagesWindow.mockResolvedValue({ messages: [], truncated: false });
  useTranscriptViewStore.setState({ sortDirection: "chronological", selectedFilterKeys: [] });
});

afterEach(() => {
  vi.clearAllMocks();
  focusManager.setFocused(undefined);
  useTranscriptViewStore.setState({ sortDirection: "chronological", selectedFilterKeys: [] });
});

describe("TranscriptButton", () => {
  it("closes the transcript dialog when desktop navigation starts", async () => {
    const items: TimelineItem[] = [{ seq: 1, type: "text", content: "hello" }];
    const qc = newClient();
    renderWith(
      qc,
      <TranscriptButton
        task={{ ...baseTask, status: "completed" }}
        agentName="Codex"
        items={items}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "View transcript" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    act(() => {
      window.dispatchEvent(
        new CustomEvent("multica:navigate", {
          detail: { path: "/acme/inbox?issue=MUL-123" },
        }),
      );
    });

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });

  it("live mode: the open dialog grows as the shared cache receives new messages", async () => {
    const qc = newClient();
    qc.setQueryData(chatKeys.taskMessages(LIVE_TASK_ID), [msg(1, "Bash")]);
    listTaskMessages.mockResolvedValue([msg(1, "Bash")]);

    renderWith(qc, <TranscriptButton task={baseTask} agentName="Codex" isLive />);

    fireEvent.click(screen.getByRole("button", { name: "View transcript" }));
    await waitFor(() =>
      expect(screen.getAllByTestId("event")).toHaveLength(1),
    );

    // Simulate a WS `task:message` append into the shared cache.
    act(() => {
      qc.setQueryData<TaskMessagePayload[]>(
        chatKeys.taskMessages(LIVE_TASK_ID),
        (old = []) => mergeTaskMessagesBySeq(old, [msg(2, "Read")]),
      );
    });

    await waitFor(() =>
      expect(screen.getAllByTestId("event")).toHaveLength(2),
    );
  });

  it("live mode: forces a backfill on open even when the cache already has data", async () => {
    const qc = newClient();
    qc.setQueryData(chatKeys.taskMessages(LIVE_TASK_ID), [
      msg(1, "Bash"),
      msg(2, "Read"),
    ]);
    listTaskMessages.mockResolvedValue([msg(1, "Bash"), msg(2, "Read")]);

    renderWith(qc, <TranscriptButton task={baseTask} agentName="Codex" isLive />);

    fireEvent.click(screen.getByRole("button", { name: "View transcript" }));

    await waitFor(() =>
      expect(listTaskMessages).toHaveBeenCalledWith(LIVE_TASK_ID),
    );
  });

  it("live mode: subscribes to an issue run and backfills once the subscription is confirmed", async () => {
    const qc = newClient();
    listTaskMessages.mockResolvedValue([msg(1, "Bash")]);

    renderWith(qc, <TranscriptButton task={baseTask} agentName="Codex" isLive />);
    fireEvent.click(screen.getByRole("button", { name: "View transcript" }));
    await waitFor(() => expect(screen.getAllByTestId("event")).toHaveLength(1));
    expect(subscription.taskId).toBe(LIVE_TASK_ID);

    // Written before the subscription took effect, so never sent here.
    listTaskMessages.mockResolvedValue([msg(1, "Bash"), msg(2, "Read")]);
    act(() => subscription.onSubscribed());
    await waitFor(() => expect(screen.getAllByTestId("event")).toHaveLength(2));
    expect(listTaskMessages).toHaveBeenCalledTimes(2);
  });

  it("live mode: leaves a run without an issue unsubscribed", async () => {
    const qc = newClient();
    renderWith(
      qc,
      <TranscriptButton task={{ ...baseTask, issue_id: "" }} agentName="Codex" isLive />,
    );
    fireEvent.click(screen.getByRole("button", { name: "View transcript" }));
    await waitFor(() => expect(listTaskMessages).toHaveBeenCalledTimes(1));
    expect(subscription.taskId).toBeNull();
  });

  it("terminal mode: fetches the starting window once on open and does not subscribe to the cache", async () => {
    const qc = newClient();
    listTaskMessagesWindow.mockResolvedValue({ messages: [msg(1, "Bash")], truncated: false });

    renderWith(
      qc,
      <TranscriptButton
        task={{ ...baseTask, status: "completed", completed_at: "2026-05-15T10:00:10.000Z" }}
        agentName="Codex"
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "View transcript" }));
    await waitFor(() =>
      expect(screen.getAllByTestId("event")).toHaveLength(1),
    );

    // A later cache write must NOT reach the terminal dialog: it renders the
    // terminal transcript snapshot, never an observer of the shared cache.
    act(() => {
      qc.setQueryData(chatKeys.taskMessages(LIVE_TASK_ID), [
        msg(1, "Bash"),
        msg(2, "Read"),
      ]);
    });

    expect(screen.getAllByTestId("event")).toHaveLength(1);
    expect(listTaskMessagesWindow).toHaveBeenCalledTimes(1);
    expect(listTaskMessagesWindow).toHaveBeenCalledWith(
      LIVE_TASK_ID,
      expect.objectContaining({ limit: 50, direction: "asc" }),
    );
    expect(listTaskMessages).not.toHaveBeenCalled();
    expect(screen.getByTestId("transcript-dialog")).toHaveAttribute("data-complete", "true");
  });

  it("terminal mode: reads newest-first runs from the newest end", async () => {
    useTranscriptViewStore.setState({ sortDirection: "newest_first" });
    const qc = newClient();
    listTaskMessagesWindow.mockResolvedValue({ messages: [msg(10, "Read")], truncated: false });

    renderWith(
      qc,
      <TranscriptButton
        task={{ ...baseTask, status: "completed", completed_at: "2026-05-15T10:00:10.000Z" }}
        agentName="Codex"
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "View transcript" }));
    await waitFor(() => expect(screen.getAllByTestId("event")).toHaveLength(1));
    expect(listTaskMessagesWindow).toHaveBeenCalledWith(
      LIVE_TASK_ID,
      expect.objectContaining({ limit: 50, direction: "desc" }),
    );
  });

  it("terminal mode: shows a cut window incomplete and replaces it with the full transcript", async () => {
    const qc = newClient();
    let resolveFull!: (messages: TaskMessagePayload[]) => void;
    const full = new Promise<TaskMessagePayload[]>((resolve) => {
      resolveFull = resolve;
    });
    listTaskMessagesWindow.mockResolvedValue({
      messages: [
        msg(1, "Bash"),
        { task_id: LIVE_TASK_ID, issue_id: "issue-1", seq: 2, type: "text", content: "cut off" },
      ],
      truncated: true,
    });
    listTaskMessages.mockReturnValueOnce(full);

    renderWith(
      qc,
      <TranscriptButton
        task={{ ...baseTask, status: "completed", completed_at: "2026-05-15T10:00:10.000Z" }}
        agentName="Codex"
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "View transcript" }));
    await waitFor(() => expect(listTaskMessages).toHaveBeenCalledTimes(1));
    expect(listTaskMessages).toHaveBeenCalledWith(LIVE_TASK_ID);
    // The text run touching the window cut is withheld until the full fetch.
    await waitFor(() => expect(screen.getAllByTestId("event")).toHaveLength(1));
    expect(screen.getAllByTestId("event").map((el) => el.getAttribute("data-seq"))).toEqual(["1"]);
    expect(screen.getByTestId("transcript-dialog")).toHaveAttribute("data-complete", "false");
    expect(screen.getByRole("status")).toHaveTextContent("Loading full transcript...");

    resolveFull([
      msg(1, "Bash"),
      { task_id: LIVE_TASK_ID, issue_id: "issue-1", seq: 2, type: "text", content: "complete text" },
      msg(3, "Read"),
    ]);
    await waitFor(() => expect(screen.getAllByTestId("event")).toHaveLength(3));
    expect(screen.getAllByTestId("event").map((el) => el.getAttribute("data-seq"))).toEqual(["1", "2", "3"]);
    expect(screen.getByTestId("transcript-dialog")).toHaveAttribute("data-complete", "true");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(listTaskMessagesWindow).toHaveBeenCalledTimes(1);
    expect(listTaskMessages).toHaveBeenCalledTimes(1);
  });

  it("terminal mode: withholds the newest-first boundary run until the full transcript arrives", async () => {
    useTranscriptViewStore.setState({ sortDirection: "newest_first" });
    const qc = newClient();
    let resolveFull!: (messages: TaskMessagePayload[]) => void;
    const full = new Promise<TaskMessagePayload[]>((resolve) => {
      resolveFull = resolve;
    });
    listTaskMessagesWindow.mockResolvedValue({
      messages: [
        { task_id: LIVE_TASK_ID, issue_id: "issue-1", seq: 5, type: "text", content: "cut start" },
        msg(6, "Read"),
      ],
      truncated: true,
    });
    listTaskMessages.mockReturnValueOnce(full);

    renderWith(
      qc,
      <TranscriptButton
        task={{ ...baseTask, status: "completed", completed_at: "2026-05-15T10:00:10.000Z" }}
        agentName="Codex"
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "View transcript" }));
    await waitFor(() => expect(screen.getAllByTestId("event")).toHaveLength(1));
    expect(screen.getAllByTestId("event").map((el) => el.getAttribute("data-seq"))).toEqual(["6"]);
    expect(screen.getByTestId("transcript-dialog")).toHaveAttribute("data-complete", "false");

    resolveFull([
      msg(4, "Bash"),
      { task_id: LIVE_TASK_ID, issue_id: "issue-1", seq: 5, type: "text", content: "complete text" },
      msg(6, "Read"),
    ]);
    await waitFor(() => expect(screen.getAllByTestId("event")).toHaveLength(3));
    expect(screen.getAllByTestId("event").map((el) => el.getAttribute("data-seq"))).toEqual(["4", "5", "6"]);
    expect(screen.getByTestId("transcript-dialog")).toHaveAttribute("data-complete", "true");
  });

  it("terminal mode: keeps the partial window and lets the reader retry when the full fetch fails", async () => {
    const qc = newClient();
    listTaskMessagesWindow.mockResolvedValue({ messages: [msg(1, "Bash")], truncated: true });
    listTaskMessages
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce([msg(1, "Bash"), msg(2, "Read")]);

    renderWith(
      qc,
      <TranscriptButton
        task={{ ...baseTask, status: "completed", completed_at: "2026-05-15T10:00:10.000Z" }}
        agentName="Codex"
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "View transcript" }));
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(screen.getAllByTestId("event")).toHaveLength(1);
    expect(screen.getByTestId("transcript-dialog")).toHaveAttribute("data-complete", "false");
    expect(screen.getByTestId("transcript-dialog")).toHaveAttribute("data-load-failed", "true");
    expect(screen.getByTestId("transcript-dialog")).toHaveAttribute("data-stale", "false");

    fireEvent.click(retry);
    await waitFor(() => expect(screen.getAllByTestId("event")).toHaveLength(2));
    expect(screen.getByTestId("transcript-dialog")).toHaveAttribute("data-complete", "true");
    expect(screen.getByTestId("transcript-dialog")).toHaveAttribute("data-load-failed", "false");
    expect(listTaskMessages).toHaveBeenCalledTimes(2);
  });

  it("terminal mode: reuses a complete run for both sort orders without another request", async () => {
    const qc = newClient();
    listTaskMessagesWindow.mockResolvedValue({
      messages: [msg(1, "Bash"), msg(2, "Read")],
      truncated: false,
    });

    renderWith(
      qc,
      <TranscriptButton
        task={{ ...baseTask, status: "completed", completed_at: "2026-05-15T10:00:10.000Z" }}
        agentName="Codex"
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "View transcript" }));
    await waitFor(() => expect(screen.getAllByTestId("event")).toHaveLength(2));
    expect(listTaskMessagesWindow).toHaveBeenCalledTimes(1);
    expect(qc.getQueryData(chatKeys.taskTranscriptWindow(LIVE_TASK_ID, "asc"))).toBeDefined();

    act(() => {
      useTranscriptViewStore.setState({ sortDirection: "newest_first" });
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(listTaskMessagesWindow).toHaveBeenCalledTimes(1);
    expect(listTaskMessages).not.toHaveBeenCalled();
    expect(screen.getAllByTestId("event").map((el) => el.getAttribute("data-seq"))).toEqual([
      "1",
      "2",
    ]);
    expect(screen.getByTestId("transcript-dialog")).toHaveAttribute("data-complete", "true");

    act(() => {
      useTranscriptViewStore.setState({ sortDirection: "chronological" });
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(listTaskMessagesWindow).toHaveBeenCalledTimes(1);
    expect(screen.getAllByTestId("event")).toHaveLength(2);
    expect(screen.getByTestId("transcript-dialog")).toHaveAttribute("data-complete", "true");
  });

  it("terminal mode: reuses a loaded full transcript for both sort orders without another request", async () => {
    useTranscriptViewStore.setState({ sortDirection: "newest_first" });
    const qc = newClient();
    const fullMessages = Array.from({ length: 60 }, (_, index) => msg(index + 1, "Bash"));
    listTaskMessagesWindow.mockResolvedValue({
      messages: fullMessages.slice(-50),
      truncated: true,
    });
    listTaskMessages.mockResolvedValue(fullMessages);

    renderWith(
      qc,
      <TranscriptButton
        task={{ ...baseTask, status: "completed", completed_at: "2026-05-15T10:00:10.000Z" }}
        agentName="Codex"
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "View transcript" }));
    await waitFor(() => expect(screen.getAllByTestId("event")).toHaveLength(60));
    expect(listTaskMessagesWindow).toHaveBeenCalledTimes(1);
    expect(listTaskMessages).toHaveBeenCalledTimes(1);

    act(() => {
      useTranscriptViewStore.setState({ sortDirection: "chronological" });
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(listTaskMessagesWindow).toHaveBeenCalledTimes(1);
    expect(listTaskMessages).toHaveBeenCalledTimes(1);
    expect(screen.getAllByTestId("event")).toHaveLength(60);
    expect(screen.getByTestId("transcript-dialog")).toHaveAttribute("data-complete", "true");
    expect(screen.getByTestId("transcript-dialog")).toHaveAttribute("data-load-failed", "false");

    act(() => {
      useTranscriptViewStore.setState({ sortDirection: "newest_first" });
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(listTaskMessagesWindow).toHaveBeenCalledTimes(1);
    expect(listTaskMessages).toHaveBeenCalledTimes(1);
    expect(screen.getAllByTestId("event")).toHaveLength(60);
  });

  it("terminal mode: keeps cached content readable and retries when a reopened long run fails to refresh", async () => {
    useTranscriptViewStore.setState({ sortDirection: "newest_first" });
    const qc = newClient();
    const makeMessages = (count: number) =>
      Array.from({ length: count }, (_, index) => msg(index + 1, "Bash"));
    const cached60 = makeMessages(60);
    listTaskMessagesWindow
      .mockResolvedValueOnce({ messages: cached60.slice(-50), truncated: true })
      .mockResolvedValueOnce({ messages: makeMessages(61).slice(-50), truncated: true });
    listTaskMessages
      .mockResolvedValueOnce(cached60)
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce(makeMessages(61));

    renderWith(
      qc,
      <TranscriptButton
        task={{ ...baseTask, status: "completed", completed_at: new Date().toISOString() }}
        agentName="Codex"
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "View transcript" }));
    await waitFor(() => expect(screen.getAllByTestId("event")).toHaveLength(60));
    expect(screen.getByTestId("transcript-dialog")).toHaveAttribute("data-complete", "true");

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getByRole("button", { name: "View transcript" }));
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(listTaskMessagesWindow).toHaveBeenCalledTimes(2);
    expect(listTaskMessages).toHaveBeenCalledTimes(2);
    // The previously cached 60 messages remain readable, but no longer claim
    // to be the complete current transcript.
    expect(screen.getAllByTestId("event")).toHaveLength(60);
    expect(screen.getByTestId("transcript-dialog")).toHaveAttribute("data-complete", "false");
    expect(screen.getByTestId("transcript-dialog")).toHaveAttribute("data-load-failed", "true");
    expect(screen.getByTestId("transcript-dialog")).toHaveAttribute("data-stale", "true");

    fireEvent.click(retry);
    await waitFor(() => expect(screen.getAllByTestId("event")).toHaveLength(61));
    expect(screen.getByTestId("transcript-dialog")).toHaveAttribute("data-complete", "true");
    expect(screen.getByTestId("transcript-dialog")).toHaveAttribute("data-load-failed", "false");
    expect(screen.getByTestId("transcript-dialog")).toHaveAttribute("data-stale", "false");
    expect(listTaskMessages).toHaveBeenCalledTimes(3);
  });

  it("terminal mode: marks a short run stale and retries when a window refocus fails", async () => {
    const qc = newClient();
    listTaskMessagesWindow
      .mockResolvedValueOnce({
        messages: [msg(1, "Bash"), msg(2, "Read")],
        truncated: false,
      })
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce({
        messages: [msg(1, "Bash"), msg(2, "Read"), msg(3, "Bash")],
        truncated: false,
      });

    renderWith(
      qc,
      <TranscriptButton
        task={{ ...baseTask, status: "completed", completed_at: new Date().toISOString() }}
        agentName="Codex"
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "View transcript" }));
    await waitFor(() => expect(screen.getAllByTestId("event")).toHaveLength(2));
    expect(screen.getByTestId("transcript-dialog")).toHaveAttribute("data-complete", "true");

    act(() => {
      focusManager.setFocused(false);
    });
    await act(async () => {
      focusManager.setFocused(true);
    });
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(listTaskMessagesWindow).toHaveBeenCalledTimes(2);
    expect(screen.getAllByTestId("event")).toHaveLength(2);
    expect(screen.getByTestId("transcript-dialog")).toHaveAttribute("data-complete", "false");
    expect(screen.getByTestId("transcript-dialog")).toHaveAttribute("data-load-failed", "true");
    expect(screen.getByTestId("transcript-dialog")).toHaveAttribute("data-stale", "true");

    fireEvent.click(retry);
    await waitFor(() => expect(screen.getAllByTestId("event")).toHaveLength(3));
    expect(screen.getByTestId("transcript-dialog")).toHaveAttribute("data-complete", "true");
    expect(screen.getByTestId("transcript-dialog")).toHaveAttribute("data-load-failed", "false");
    expect(screen.getByTestId("transcript-dialog")).toHaveAttribute("data-stale", "false");
    expect(listTaskMessagesWindow).toHaveBeenCalledTimes(3);
  });

  it("terminal mode: removes both window and full query caches after a purge", async () => {
    const qc = newClient();
    listTaskMessagesWindow.mockResolvedValue({ messages: [msg(1, "Bash")], truncated: true });
    listTaskMessages.mockResolvedValue([msg(1, "Bash"), msg(2, "Read")]);

    renderWith(
      qc,
      <TranscriptButton
        task={{ ...baseTask, status: "completed", completed_at: "2026-05-15T10:00:10.000Z" }}
        agentName="Codex"
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "View transcript" }));
    await waitFor(() => expect(screen.getAllByTestId("event")).toHaveLength(2));
    expect(qc.getQueryData(chatKeys.taskTranscriptWindow(LIVE_TASK_ID, "asc"))).toBeDefined();
    expect(qc.getQueryData(chatKeys.taskTranscriptFull(LIVE_TASK_ID))).toBeDefined();

    const removeQueries = vi.spyOn(qc, "removeQueries");
    fireEvent.click(screen.getByRole("button", { name: "Purge" }));
    expect(removeQueries).toHaveBeenCalledWith({ queryKey: chatKeys.taskTranscript(LIVE_TASK_ID) });
  });

  it("terminal mode: offers retry when the starting window fails", async () => {
    const qc = newClient();
    listTaskMessagesWindow
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce({ messages: [msg(1, "Bash")], truncated: false });

    renderWith(
      qc,
      <TranscriptButton
        task={{ ...baseTask, status: "completed", completed_at: "2026-05-15T10:00:10.000Z" }}
        agentName="Codex"
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "View transcript" }));
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(screen.queryAllByTestId("event")).toHaveLength(0);
    expect(screen.getByTestId("transcript-dialog")).toHaveAttribute("data-complete", "false");
    expect(screen.getByTestId("transcript-dialog")).toHaveAttribute("data-load-failed", "true");

    fireEvent.click(retry);
    await waitFor(() => expect(screen.getAllByTestId("event")).toHaveLength(1));
    expect(screen.getByTestId("transcript-dialog")).toHaveAttribute("data-complete", "true");
    expect(screen.getByTestId("transcript-dialog")).toHaveAttribute("data-load-failed", "false");
    expect(listTaskMessagesWindow).toHaveBeenCalledTimes(2);
  });

  it("terminal mode: refetches a just-ended run on reopen, but not a settled one", async () => {
    const qc = newClient();
    mockWindowWithOneMessage();
    const recent = renderWith(
      qc,
      <TranscriptButton
        task={{ ...baseTask, status: "completed", completed_at: new Date().toISOString() }}
        agentName="Codex"
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "View transcript" }));
    await waitFor(() => expect(screen.getAllByTestId("event")).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getByRole("button", { name: "View transcript" }));
    await waitFor(() => expect(listTaskMessagesWindow).toHaveBeenCalledTimes(2));
    recent.unmount();

    const settledClient = newClient();
    listTaskMessagesWindow.mockClear();
    mockWindowWithOneMessage();
    renderWith(
      settledClient,
      <TranscriptButton
        task={{ ...baseTask, status: "completed", completed_at: "2026-05-15T10:00:10.000Z" }}
        agentName="Codex"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "View transcript" }));
    await waitFor(() => expect(screen.getAllByTestId("event")).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getByRole("button", { name: "View transcript" }));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
    expect(listTaskMessagesWindow).toHaveBeenCalledTimes(1);
  });

  it("running→terminal: keeps the dialog populated and takes a final backfill", async () => {
    const qc = newClient();
    qc.setQueryData(chatKeys.taskMessages(LIVE_TASK_ID), [msg(1, "Bash")]);
    listTaskMessages.mockResolvedValue([msg(1, "Bash")]);

    const { rerender } = renderWith(
      qc,
      <TranscriptButton task={baseTask} agentName="Codex" isLive />,
    );

    fireEvent.click(screen.getByRole("button", { name: "View transcript" }));
    await waitFor(() =>
      expect(screen.getAllByTestId("event")).toHaveLength(1),
    );
    await waitFor(() => expect(listTaskMessages).toHaveBeenCalledTimes(1));

    // Task finishes: parent flips isLive→false and the status to terminal.
    rerender(
      <QueryClientProvider client={qc}>
        <TranscriptButton
          task={{ ...baseTask, status: "completed", completed_at: "2026-05-15T10:00:10.000Z" }}
          agentName="Codex"
          isLive={false}
        />
      </QueryClientProvider>,
    );

    // Dialog stays mounted (latched), and the terminal transition triggers a
    // second authoritative backfill rather than blanking to local state.
    expect(screen.getByTestId("transcript-dialog")).toBeInTheDocument();
    await waitFor(() => expect(listTaskMessages).toHaveBeenCalledTimes(2));
    // The live session keeps the terminal window/full queries disabled until
    // the dialog closes, so finishing a run doesn't download it a second time.
    await act(async () => {
      await Promise.resolve();
    });
    expect(listTaskMessagesWindow).not.toHaveBeenCalled();

    // The final tail message still flows in through the shared cache.
    act(() => {
      qc.setQueryData<TaskMessagePayload[]>(
        chatKeys.taskMessages(LIVE_TASK_ID),
        (old = []) => mergeTaskMessagesBySeq(old, [msg(2, "Read")]),
      );
    });
    await waitFor(() =>
      expect(screen.getAllByTestId("event")).toHaveLength(2),
    );
    expect(listTaskMessagesWindow).not.toHaveBeenCalled();

    // Closing the live session releases the latch, so the next terminal open
    // takes the window/full path normally.
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getByRole("button", { name: "View transcript" }));
    await waitFor(() => expect(listTaskMessagesWindow).toHaveBeenCalledTimes(1));
  });
});


describe("TranscriptButton hosted terminal dialog", () => {
  it("hands the loaded timeline and keyboard intent to the list owner", async () => {
    listTaskMessages.mockResolvedValue([msg(1, "Read")]);
    const onOpenTranscript = vi.fn();
    renderWith(newClient(), <TranscriptButton
      task={{ ...baseTask, status: "completed" }}
      agentName="Demo agent"
      onOpenTranscript={onOpenTranscript}
    />);
    fireEvent.click(screen.getByRole("button", { name: "View transcript" }), { detail: 0 });
    await waitFor(() => expect(onOpenTranscript).toHaveBeenCalledTimes(1));
    expect(onOpenTranscript.mock.calls[0]?.[0]).toHaveLength(1);
    expect(onOpenTranscript.mock.calls[0]?.[1]).toBe(true);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "View transcript" }), { detail: 1 });
    expect(onOpenTranscript).toHaveBeenCalledTimes(2);
    expect(onOpenTranscript.mock.calls[1]?.[1]).toBe(false);
    expect(listTaskMessages).toHaveBeenCalledTimes(1);
  });

  it("polls persisted messages while live and realtime is disconnected, then stops when connected", async () => {
    vi.useFakeTimers();
    wsState.status = "reconnecting";
    listTaskMessages
      .mockResolvedValueOnce([msg(1, "Read")])
      .mockResolvedValueOnce([msg(1, "Read"), msg(2, "Edit")]);

    const qc = newClient();
    renderWith(qc, <TranscriptButton task={baseTask} agentName="Codex" isLive />);

    fireEvent.click(screen.getByRole("button", { name: "View transcript" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(listTaskMessages).toHaveBeenCalledTimes(1);
    expect(screen.getAllByTestId("event")).toHaveLength(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(listTaskMessages).toHaveBeenCalledTimes(2);
    expect(qc.getQueryData(chatKeys.taskMessages(LIVE_TASK_ID))).toHaveLength(2);
    expect(screen.getAllByTestId("event")).toHaveLength(2);

    act(() => {
      wsState.set("connected");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(listTaskMessages).toHaveBeenCalledTimes(2);

    wsState.status = "connected";
    vi.useRealTimers();
  });
});
