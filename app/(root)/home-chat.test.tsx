import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createUIMessageStreamResponse, type UIMessageChunk } from "ai";
import React from "react";
import Home from "./home";

// The chat library is the real one here (home.test.tsx replaces it) and only
// the server's answers are made up. So these tests cover the whole way from
// the chat box to the request, and from the AI's tool calls to the panel.
const { flyTo } = vi.hoisted(() => ({ flyTo: vi.fn() }));
vi.mock("maplibre-gl/dist/maplibre-gl.css", () => ({}));
vi.mock("react-map-gl/maplibre", () => ({
  default: React.forwardRef(function Map(
    { children }: { children?: React.ReactNode },
    ref,
  ) {
    React.useImperativeHandle(ref, () => ({
      flyTo,
      getMap: () => ({ remove: vi.fn() }),
    }));
    return <div>{children}</div>;
  }),
  Marker: () => null,
  Popup: () => null,
}));
vi.mock("../utils/places", () => ({
  enrichItineraryWithPlace: async (items: unknown[]) => items,
}));
vi.mock("../utils/routes", () => ({ fetchAndDrawDayRoutes: vi.fn() }));
vi.mock("../actions/itinerary-actions", () => ({
  saveItinerary: vi.fn(),
  updateItinerary: vi.fn(),
}));

// ── The made-up server ───────────────────────────────────────────────────────

const answers: Response[] = [];
let geocodeAnswer: () => Response;

const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
  if (url === "/api/geocode") return geocodeAnswer();
  const answer = url === "/api/chat" ? answers.shift() : undefined;
  if (!answer) throw new Error(`Unexpected request to ${url}`);
  return answer;
});

// What the next chat request gets back, in the format of /api/chat
const answerWith = (...parts: UIMessageChunk[][]) =>
  answers.push(
    createUIMessageStreamResponse({
      stream: new ReadableStream({
        start(controller) {
          controller.enqueue({ type: "start" });
          parts.flat().forEach((chunk) => controller.enqueue(chunk));
          controller.enqueue({ type: "finish" });
          controller.close();
        },
      }),
    }),
  );

const says = (text: string): UIMessageChunk[] => [
  { type: "text-start", id: "text" },
  { type: "text-delta", id: "text", delta: text },
  { type: "text-end", id: "text" },
];

let calls = 0;
function usesTool(toolName: string, input: object): UIMessageChunk[] {
  const toolCallId = `call-${++calls}`;
  return [
    { type: "tool-input-available", toolCallId, toolName, input },
    { type: "tool-output-available", toolCallId, output: input },
  ];
}

type ChatRequest = {
  itinerary: Record<string, string>[];
  messages: { role: string; parts: { type: string; text?: string }[] }[];
};

const chatRequests = () =>
  fetchMock.mock.calls
    .filter(([url]) => url === "/api/chat")
    .map(([, init]) => JSON.parse(String(init?.body)) as ChatRequest);

// The conversation in a request, e.g. ["user: Hi"]
const conversation = ({ messages }: ChatRequest) =>
  messages.map(
    ({ role, parts }) =>
      `${role}: ${parts.map((part) => part.text ?? "").join("")}`,
  );

// ── What the visitor sees and does ───────────────────────────────────────────

const WELCOME_BOX = "e.g., I want to do a weekend trip to Paris";
const GREETING = "Hello! Where would you like to travel?";

// Pasting is much faster than typing every letter
async function fill(field: HTMLElement, text: string) {
  await userEvent.clear(field);
  await userEvent.paste(text);
}

async function send(message: string) {
  const box = screen.getByPlaceholderText(
    (text) => text === WELCOME_BOX || text === "Type your message...",
  );
  await fill(box, message);
  await userEvent.keyboard("{Enter}");
}

// Activity names in the itinerary panel, from top to bottom
const panel = () =>
  screen
    .queryAllByRole("heading", { level: 4 })
    .map((heading) => heading.textContent);

const card = (name: string) =>
  within(
    screen
      .getByRole("heading", { level: 4, name })
      .closest(".group") as HTMLElement,
  );

const belem = { id: "a1", name: "Belém Tower", city: "Lisbon" };
const fado = {
  id: "a2",
  name: "Fado dinner",
  city: "Lisbon",
  date: "2027-06-02",
  startTime: "20:00",
  endTime: "22:00",
};
const tram = {
  id: "a3",
  name: "Tram 28",
  city: "Lisbon",
  date: "2027-06-02",
  startTime: "09:30",
};

// Opens a saved trip, as Continue Planning does
async function openTrip(items: object[]) {
  const toolCalls = items.map((args) => ({
    toolName: "addItineraryItem",
    args,
  }));
  const trip = JSON.stringify({ itineraryId: "trip-1", toolCalls });
  window.history.replaceState(null, "", `/#${encodeURIComponent(trip)}`);
  await act(async () => {
    render(<Home session={null} />);
  });
}

beforeAll(() => {
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
  // jsdom does not implement showModal/close on <dialog>
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  answers.length = 0;
  geocodeAnswer = () => Response.json({ geometries: [] });
  localStorage.clear();
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Home — chatting with the AI", () => {
  it("starts with the greeting and the first message, and shows the answer", async () => {
    render(<Home session={null} />);
    answerWith(says("Great choice!"));
    await send("Plan 2 days in Lisbon");

    expect(await screen.findByText("Great choice!")).toBeInTheDocument();
    expect(screen.getByText(GREETING)).toBeInTheDocument();
    expect(screen.getByPlaceholderText("Type your message...")).toHaveValue("");
    const [request] = chatRequests();
    expect(conversation(request)).toEqual([
      `assistant: ${GREETING}`,
      "user: Plan 2 days in Lisbon",
    ]);
    expect(request.itinerary).toEqual([]);
  });

  it("shows what the AI adds, changes and removes", async () => {
    render(<Home session={null} />);
    answerWith(
      usesTool("setLocation", { name: "Lisbon" }),
      usesTool("addItineraryItem", belem),
      usesTool("addItineraryItem", fado),
      usesTool("addItineraryItem", tram),
      says("Your trip is ready."),
    );
    await send("Plan a day in Lisbon");
    await screen.findByText("Your trip is ready.");
    expect(panel()).toEqual(["Tram 28", "Fado dinner", "Belém Tower"]);
    expect(card("Fado dinner").getByText("20:00 - 22:00")).toBeInTheDocument();

    answerWith(
      usesTool("removeItineraryItem", { id: "a3" }),
      usesTool("updateItineraryItem", {
        id: "a2",
        city: "Lisbon",
        startTime: "21:00",
        endTime: "23:00",
      }),
      says("Done."),
    );
    await send("Dinner an hour later, and no tram");
    await screen.findByText("Done.");

    // The activities the AI added itself are part of the second request
    expect(chatRequests()[1].itinerary).toEqual([belem, fado, tram]);
    // Only the dinner's times changed: not its name, and not the tower
    expect(panel()).toEqual(["Fado dinner", "Belém Tower"]);
    expect(screen.getAllByText("21:00 - 23:00")).toHaveLength(1);
    expect(card("Fado dinner").getByText("21:00 - 23:00")).toBeInTheDocument();
  });

  it("tells the AI about every change made by hand", async () => {
    await openTrip([belem, fado]);

    await userEvent.click(card("Belém Tower").getByTitle("Remove"));
    await userEvent.click(card("Fado dinner").getByTitle("Edit"));
    await fill(screen.getByDisplayValue("Fado dinner"), "Fado night");
    await userEvent.keyboard("{Enter}");
    await userEvent.click(screen.getByRole("button", { name: "Add activity" }));
    await fill(screen.getByLabelText("Activity"), "Oceanarium");
    fireEvent.change(screen.getByLabelText("Start"), {
      target: { value: "09:30" },
    });
    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(panel()).toEqual(["Oceanarium", "Fado night"]);

    answerWith(says("Noted."));
    await send("What is the plan now?");
    await screen.findByText("Noted.");

    expect(chatRequests()[0].itinerary).toEqual([
      { ...fado, name: "Fado night" },
      {
        id: expect.stringMatching(/^manual-/),
        name: "Oceanarium",
        city: "Lisbon",
        date: "2027-06-02",
        startTime: "09:30",
      },
    ]);
  });

  it("tries again with the same message and trip after an error", async () => {
    await openTrip([fado]);
    answers.push(new Response("Overloaded", { status: 500 }));
    await send("Add a museum");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Something went wrong",
    );

    answerWith(says("Here you go."));
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("Here you go.");

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    const [first, second] = chatRequests();
    expect(conversation(second)).toEqual(conversation(first));
    expect(conversation(second).at(-1)).toBe("user: Add a museum");
    expect(second.itinerary).toEqual([fado]);
  });

  it("carries on when the AI uses a tool the app doesn't know", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await openTrip([fado]);
    answerWith(usesTool("bookHotel", { id: "a2" }), says("Booked?"));
    await send("Book a hotel");

    expect(await screen.findByText("Booked?")).toBeInTheDocument();
    expect(panel()).toEqual(["Fado dinner"]);
    expect(warn).toHaveBeenCalledWith(
      "Unknown tool call:",
      expect.objectContaining({ toolName: "bookHotel" }),
    );
  });

  it("orders a day's activities by time, those without a time last", async () => {
    await openTrip([
      fado,
      { id: "b1", name: "Souvenirs", city: "Lisbon", date: fado.date },
      tram,
    ]);
    expect(panel()).toEqual(["Tram 28", "Fado dinner", "Souvenirs"]);
  });
});

describe("Home — Start over", () => {
  it("forgets the trip, the conversation and the guest copy", async () => {
    render(<Home session={null} />);
    answerWith(
      usesTool("setLocation", { name: "Lisbon" }),
      usesTool("addItineraryItem", fado),
      says("Your trip is ready."),
    );
    await send("Plan an evening in Lisbon");
    await screen.findByText("Your trip is ready.");
    expect(localStorage.getItem("guest_itinerary")).toContain("Fado dinner");

    await userEvent.click(screen.getByRole("button", { name: "Start over" }));
    await screen.findByPlaceholderText(WELCOME_BOX);
    expect(panel()).toEqual([]);
    expect(localStorage.getItem("guest_itinerary")).toBeNull();

    // The next trip starts from nothing, for the AI too
    answerWith(says("Rome it is."));
    await send("Plan a day in Rome");
    await screen.findByText("Rome it is.");
    const request = chatRequests()[1];
    expect(conversation(request)).toEqual([
      `assistant: ${GREETING}`,
      "user: Plan a day in Rome",
    ]);
    expect(request.itinerary).toEqual([]);
  });

  it("saves the next trip as a new one, not over the saved trip", async () => {
    await openTrip([fado]);
    expect(
      screen.getByRole("button", { name: "Update Itinerary" }),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Start over" }));
    await screen.findByPlaceholderText(WELCOME_BOX);

    answerWith(
      usesTool("setLocation", { name: "Rome" }),
      usesTool("addItineraryItem", {
        id: "r1",
        name: "Colosseum",
        city: "Rome",
      }),
      says("Rome it is."),
    );
    await send("Plan a day in Rome");
    await screen.findByText("Rome it is.");
    expect(
      screen.getByRole("button", { name: "Save Itinerary" }),
    ).toBeInTheDocument();
  });
});

describe("Home — moving the map", () => {
  const center = { lat: 38.72, lng: -9.14 };
  const area = {
    southwest: { lat: 38.69, lng: -9.23 },
    northeast: { lat: 38.8, lng: -9.09 },
  };

  async function chooseLisbon() {
    render(<Home session={null} />);
    answerWith(usesTool("setLocation", { name: "Lisbon" }), says("Lisbon!"));
    await send("Lisbon");
    await screen.findByText("Lisbon!");
  }

  it("shows the whole city the AI chose", async () => {
    geocodeAnswer = () =>
      Response.json({ geometries: [{ viewport: area, location: center }] });
    await chooseLisbon();

    await waitFor(() => expect(flyTo).toHaveBeenCalledOnce());
    const [{ center: target, zoom }] = flyTo.mock.calls[0];
    // The middle of the area, as [longitude, latitude]
    expect(target[0]).toBeCloseTo(-9.16, 1);
    expect(target[1]).toBeCloseTo(38.745, 1);
    // Close enough to see the streets, far enough to see the city
    expect(zoom).toBeGreaterThan(10);
    expect(zoom).toBeLessThan(14);
  });

  it("goes to the city's centre when its size is unknown", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    geocodeAnswer = () => Response.json({ geometries: [{ location: center }] });
    await chooseLisbon();

    await waitFor(() => expect(flyTo).toHaveBeenCalledOnce());
    expect(flyTo).toHaveBeenCalledWith(
      expect.objectContaining({ center: [-9.14, 38.72], zoom: 10 }),
    );
  });

  it("stays where it is when the city can't be looked up", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    geocodeAnswer = () =>
      Response.json({ error: "Server configuration error" }, { status: 500 });
    await chooseLisbon();

    await waitFor(() =>
      expect(logged).toHaveBeenCalledWith(
        "Error zooming to city:",
        expect.any(Error),
      ),
    );
    expect(flyTo).not.toHaveBeenCalled();
  });
});
