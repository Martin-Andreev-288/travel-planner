import { itineraries } from "./itinerary-store";
import { POST } from "./route";

// The model call is replaced: these tests check what the route gives the
// model, not what the model answers
const { streamText } = vi.hoisted(() => ({
  streamText: vi.fn(() => ({
    stream: new ReadableStream({ start: (controller) => controller.close() }),
  })),
}));

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  streamText,
}));
vi.mock("@ai-sdk/google", () => ({ google: vi.fn(() => "test-model") }));

beforeEach(() => {
  vi.clearAllMocks();
  for (const key of Object.keys(itineraries)) delete itineraries[key];
});

const userMessage = {
  id: "m1",
  role: "user",
  parts: [{ type: "text", text: "Remove the Colosseum visit" }],
};

function chatRequest(body: object) {
  return new Request("http://localhost/api/chat", {
    method: "POST",
    body: JSON.stringify({ id: "chat-1", messages: [userMessage], ...body }),
  });
}

// The system instructions the route passed to the model
const instructions = () =>
  (streamText.mock.calls[0] as unknown as [{ instructions: string }])[0]
    .instructions;

// The conversation the route passed to the model
const modelMessages = () =>
  (
    streamText.mock.calls[0] as unknown as [
      { messages: { role: string; content: unknown }[] },
    ]
  )[0].messages;

const firstMessage = {
  id: "m0",
  role: "user",
  parts: [{ type: "text", text: "Plan 3 days in Lisbon" }],
};

// An earlier answer: the model added a dinner (a tool call with an id and a
// time), then wrote a reply. The user deleted that dinner by hand afterwards.
const earlierAnswer = {
  id: "a0",
  role: "assistant",
  parts: [
    { type: "step-start" },
    {
      type: "tool-addItineraryItem",
      toolCallId: "call-1",
      state: "output-available",
      input: {
        id: "day3-dinner",
        city: "Lisbon",
        name: "Dinner at a tavern",
        startTime: "18:30",
        endTime: "20:00",
      },
      output: {
        id: "day3-dinner",
        city: "Lisbon",
        name: "Dinner at a tavern",
        startTime: "18:30",
        endTime: "20:00",
      },
    },
    { type: "step-start" },
    { type: "text", text: "Your trip is ready." },
  ],
};

describe("POST /api/chat", () => {
  it("gives the model the itinerary the browser sent, with its ids", async () => {
    const res = await POST(
      chatRequest({
        itinerary: [
          { id: "cmx-db-1", name: "Visit the Colosseum", city: "Rome" },
        ],
      }),
    );

    expect(res.status).toBe(200);
    expect(instructions()).toContain('"id": "cmx-db-1"');
    expect(instructions()).toContain("Visit the Colosseum");
    expect(itineraries["chat-1"]).toEqual([
      { id: "cmx-db-1", name: "Visit the Colosseum", city: "Rome" },
    ]);
  });

  it("replaces an outdated itinerary from earlier messages", async () => {
    itineraries["chat-1"] = [
      { id: "old", name: "Deleted in the panel", city: "Rome" },
    ];

    await POST(chatRequest({ itinerary: [] }));

    expect(itineraries["chat-1"]).toEqual([]);
    expect(instructions()).not.toContain("Deleted in the panel");
  });

  it("keeps the stored itinerary when the browser doesn't send one", async () => {
    itineraries["chat-1"] = [{ id: "kept", name: "Pantheon", city: "Rome" }];

    await POST(chatRequest({}));

    expect(instructions()).toContain("Pantheon");
  });

  it("doesn't give the model the tool calls of earlier answers", async () => {
    // Only the browser's list knows that the dinner was deleted
    await POST(
      chatRequest({
        messages: [firstMessage, earlierAnswer, userMessage],
        itinerary: [],
      }),
    );

    const sent = JSON.stringify(modelMessages());
    expect(sent).toContain("Plan 3 days in Lisbon");
    expect(sent).toContain("Your trip is ready.");
    expect(sent).toContain("Remove the Colosseum visit");
    expect(sent).not.toContain("day3-dinner");
    expect(sent).not.toContain("18:30");
    expect(modelMessages().map(({ role }) => role)).toEqual([
      "user",
      "assistant",
      "user",
    ]);
  });

  it("leaves out earlier answers that were only tool calls", async () => {
    const onlyToolCalls = {
      ...earlierAnswer,
      parts: earlierAnswer.parts.slice(0, 2),
    };

    await POST(
      chatRequest({
        messages: [firstMessage, onlyToolCalls, userMessage],
        itinerary: [],
      }),
    );

    expect(modelMessages().map(({ role }) => role)).toEqual(["user", "user"]);
  });

  it("lists the trip for the model by day and time, unplanned activities last", async () => {
    const activity = (name: string, date?: string, startTime?: string) => ({
      id: name,
      name,
      city: "Rome",
      date,
      startTime,
    });
    await POST(
      chatRequest({
        itinerary: [
          activity("Someday"),
          activity("Day 2 free time", "2027-05-02"),
          activity("Day 2 evening", "2027-05-02", "19:00"),
          activity("Whenever"),
          activity("Day 2 morning", "2027-05-02", "09:00"),
          activity("Day 2 shopping", "2027-05-02"),
          activity("Day 1 evening", "2027-05-01", "20:00"),
        ],
      }),
    );

    const listed = [...instructions().matchAll(/"name": "(.+)"/g)].map(
      ([, name]) => name,
    );
    expect(listed).toEqual([
      "Day 1 evening",
      "Day 2 morning",
      "Day 2 evening",
      "Day 2 free time",
      "Day 2 shopping",
      "Someday",
      "Whenever",
    ]);
  });

  // The model's stream breaks off with the given error
  const failWith = (error: unknown) =>
    streamText.mockReturnValueOnce({
      stream: new ReadableStream({
        start(controller) {
          controller.enqueue({ type: "error", error } as never);
          controller.close();
        },
      }),
    });

  it("tells the browser why the model failed", async () => {
    failWith(new Error("Quota exceeded"));
    const res = await POST(chatRequest({}));
    expect(await res.text()).toContain('"errorText":"Quota exceeded"');
  });

  it("gives a general message when the failure has no explanation", async () => {
    failWith({ code: 429 });
    const res = await POST(chatRequest({}));
    expect(await res.text()).toContain('"errorText":"Something went wrong."');
  });

  it("logs the model's errors on the server", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await POST(chatRequest({}));

    const [{ onError }] = streamText.mock.calls[0] as unknown as [
      { onError: (event: { error: unknown }) => void },
    ];
    const error = new Error("Quota exceeded");
    onError({ error });
    expect(logged).toHaveBeenCalledWith("[chat] streamText error:", error);
    logged.mockRestore();
  });

  it("rejects a malformed itinerary without calling the model", async () => {
    const res = await POST(chatRequest({ itinerary: [{ name: "No id" }] }));

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid itinerary" });
    expect(streamText).not.toHaveBeenCalled();
  });
});
