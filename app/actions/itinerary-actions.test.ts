import {
  addItineraryItem,
  createItinerary,
  deleteItinerary,
  deleteItineraryItem,
  renameItinerary,
  saveItinerary,
  updateItinerary,
  updateItineraryItem,
} from "./itinerary-actions";

const { auth, prisma, revalidatePath } = vi.hoisted(() => ({
  auth: vi.fn(),
  prisma: {
    itinerary: {
      create: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    itineraryItem: {
      create: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      deleteMany: vi.fn(),
    },
    $transaction: vi.fn(),
  },
  revalidatePath: vi.fn(),
}));

vi.mock("@/auth", () => ({ auth }));
vi.mock("@/lib/prisma", () => ({ prisma }));
vi.mock("next/cache", () => ({ revalidatePath }));

const USER_ID = "user-1";

beforeEach(() => {
  vi.clearAllMocks();
  auth.mockResolvedValue({ user: { id: USER_ID } });
  prisma.itinerary.create.mockResolvedValue({ id: "trip-1" });
  prisma.itinerary.findUnique.mockResolvedValue({
    id: "trip-1",
    userId: USER_ID,
  });
  prisma.itineraryItem.create.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => ({
      id: "item-1",
      ...data,
    }),
  );
});

describe("createItinerary", () => {
  it("rejects unauthenticated users", async () => {
    auth.mockResolvedValue(null);
    const result = await createItinerary("Rome");
    expect(result).toEqual({ success: false, message: "Not authenticated" });
    expect(prisma.itinerary.create).not.toHaveBeenCalled();
  });

  it("rejects an empty name", async () => {
    const result = await createItinerary("   ");
    expect(result).toEqual({
      success: false,
      message: "Trip name is required",
    });
    expect(prisma.itinerary.create).not.toHaveBeenCalled();
  });

  it("creates an empty itinerary with the trimmed name for the user", async () => {
    const result = await createItinerary("  Summer in Rome ");

    expect(prisma.itinerary.create).toHaveBeenCalledWith({
      data: { title: "Summer in Rome", userId: USER_ID },
    });
    expect(result).toEqual({
      success: true,
      message: "Itinerary created",
      id: "trip-1",
    });
    expect(revalidatePath).toHaveBeenCalledWith("/my-itineraries");
  });

  it("returns the error message when the database call fails", async () => {
    prisma.itinerary.create.mockRejectedValue(new Error("Connection lost"));
    const result = await createItinerary("Rome");
    expect(result).toEqual({ success: false, message: "Connection lost" });
  });
});

describe("addItineraryItem", () => {
  const activity = {
    name: " Museum Island ",
    city: "Berlin",
    date: "2027-02-01",
    startTime: "09:00",
    endTime: "11:30",
  };

  it("rejects unauthenticated users", async () => {
    auth.mockResolvedValue(null);
    const result = await addItineraryItem("trip-1", activity);
    expect(result).toEqual({ success: false, message: "Not authenticated" });
    expect(prisma.itineraryItem.create).not.toHaveBeenCalled();
  });

  it("rejects invalid input before touching the database", async () => {
    const result = await addItineraryItem("trip-1", {
      ...activity,
      endTime: "08:00",
    });
    expect(result).toEqual({
      success: false,
      message: "End time must be after the start time",
    });
    expect(prisma.itinerary.findUnique).not.toHaveBeenCalled();
  });

  it("rejects an itinerary that doesn't exist", async () => {
    prisma.itinerary.findUnique.mockResolvedValue(null);
    const result = await addItineraryItem("missing", activity);
    expect(result).toEqual({ success: false, message: "Itinerary not found" });
    expect(prisma.itineraryItem.create).not.toHaveBeenCalled();
  });

  it("rejects another user's itinerary", async () => {
    prisma.itinerary.findUnique.mockResolvedValue({
      id: "trip-1",
      userId: "someone-else",
    });
    const result = await addItineraryItem("trip-1", activity);
    expect(result).toEqual({ success: false, message: "Not authorised" });
    expect(prisma.itineraryItem.create).not.toHaveBeenCalled();
  });

  it("adds the activity and returns it with its new id", async () => {
    const result = await addItineraryItem("trip-1", activity);

    expect(prisma.itineraryItem.create).toHaveBeenCalledWith({
      data: {
        itineraryId: "trip-1",
        name: "Museum Island",
        city: "Berlin",
        date: "2027-02-01",
        startTime: "09:00",
        endTime: "11:30",
      },
    });
    expect(result).toEqual({
      success: true,
      message: "Activity added",
      item: {
        id: "item-1",
        name: "Museum Island",
        city: "Berlin",
        date: "2027-02-01",
        startTime: "09:00",
        endTime: "11:30",
      },
    });
    expect(revalidatePath).toHaveBeenCalledWith("/my-itineraries");
    expect(revalidatePath).toHaveBeenCalledWith("/my-itineraries/trip-1");
  });

  it("stores missing date and times as empty", async () => {
    const result = await addItineraryItem("trip-1", {
      name: "Walk",
      city: "Berlin",
    });

    expect(prisma.itineraryItem.create).toHaveBeenCalledWith({
      data: {
        itineraryId: "trip-1",
        name: "Walk",
        city: "Berlin",
        date: null,
        startTime: null,
        endTime: null,
      },
    });
    expect(result.item).toEqual({
      id: "item-1",
      name: "Walk",
      city: "Berlin",
      date: undefined,
      startTime: undefined,
      endTime: undefined,
    });
  });

  it("returns the error message when the database call fails", async () => {
    prisma.itineraryItem.create.mockRejectedValueOnce(
      new Error("Connection lost"),
    );
    const result = await addItineraryItem("trip-1", activity);
    expect(result).toEqual({ success: false, message: "Connection lost" });
  });
});

describe("updateItinerary", () => {
  const items = [{ id: "x", name: "Pantheon", city: "Rome" }];

  // Nothing may be deleted or written when the request is refused
  const expectNoChanges = () => {
    expect(prisma.itineraryItem.deleteMany).not.toHaveBeenCalled();
    expect(prisma.itinerary.update).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  };

  it("rejects unauthenticated users", async () => {
    auth.mockResolvedValue(null);
    const result = await updateItinerary("trip-1", items);
    expect(result).toEqual({ success: false, message: "Not authenticated" });
    expectNoChanges();
  });

  it("rejects an itinerary that doesn't exist", async () => {
    prisma.itinerary.findUnique.mockResolvedValue(null);
    const result = await updateItinerary("missing", items);
    expect(result).toEqual({ success: false, message: "Itinerary not found" });
    expectNoChanges();
  });

  it("rejects another user's itinerary", async () => {
    prisma.itinerary.findUnique.mockResolvedValue({
      id: "trip-1",
      userId: "someone-else",
    });
    const result = await updateItinerary("trip-1", items);
    expect(result).toEqual({ success: false, message: "Not authorised" });
    expectNoChanges();
  });

  it("removes only this trip's old activities, in one step with adding the new ones", async () => {
    prisma.itineraryItem.deleteMany.mockReturnValueOnce("delete the old ones");
    prisma.itinerary.update.mockReturnValueOnce("add the new ones");

    await updateItinerary("trip-1", items);

    // Without this filter every user's activities would be deleted
    expect(prisma.itineraryItem.deleteMany).toHaveBeenCalledExactlyOnceWith({
      where: { itineraryId: "trip-1" },
    });
    // One transaction: if adding fails, the old activities are kept
    expect(prisma.$transaction).toHaveBeenCalledExactlyOnceWith([
      "delete the old ones",
      "add the new ones",
    ]);
    expect(revalidatePath).toHaveBeenCalledWith("/my-itineraries");
    expect(revalidatePath).toHaveBeenCalledWith("/my-itineraries/trip-1");
  });

  it("returns the error message when the database call fails", async () => {
    prisma.$transaction.mockRejectedValueOnce(new Error("Connection lost"));
    const result = await updateItinerary("trip-1", items);
    expect(result).toEqual({ success: false, message: "Connection lost" });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("replaces the activities but keeps the trip's name", async () => {
    const result = await updateItinerary("trip-1", [
      { id: "x", name: "Pantheon", city: "Rome" },
    ]);

    expect(result).toEqual({ success: true, message: "Itinerary updated" });
    expect(prisma.itinerary.update).toHaveBeenCalledOnce();
    const [{ data }] = prisma.itinerary.update.mock.calls[0];
    expect(data).not.toHaveProperty("title");
    expect(data.items.create).toEqual([
      {
        name: "Pantheon",
        city: "Rome",
        location: null,
        date: null,
        startTime: null,
        endTime: null,
      },
    ]);
  });
});

describe("updateItineraryItem", () => {
  const stored = {
    id: "item-1",
    name: "Colosseum",
    city: "Rome",
    date: "2027-05-01",
    startTime: "09:00",
    endTime: "11:00",
    itinerary: { id: "trip-1", userId: USER_ID },
  };

  beforeEach(() => {
    prisma.itineraryItem.findUnique.mockResolvedValue(stored);
  });

  it("rejects unauthenticated users", async () => {
    auth.mockResolvedValue(null);
    const result = await updateItineraryItem("item-1", { name: "X" });
    expect(result).toEqual({ success: false, message: "Not authenticated" });
    expect(prisma.itineraryItem.update).not.toHaveBeenCalled();
  });

  it("rejects an activity that doesn't exist", async () => {
    prisma.itineraryItem.findUnique.mockResolvedValue(null);
    const result = await updateItineraryItem("missing", { name: "X" });
    expect(result).toEqual({ success: false, message: "Item not found" });
    expect(prisma.itineraryItem.update).not.toHaveBeenCalled();
  });

  it("rejects another user's activity", async () => {
    prisma.itineraryItem.findUnique.mockResolvedValue({
      ...stored,
      itinerary: { id: "trip-1", userId: "someone-else" },
    });
    const result = await updateItineraryItem("item-1", { name: "X" });
    expect(result).toEqual({ success: false, message: "Not authorised" });
    expect(prisma.itineraryItem.update).not.toHaveBeenCalled();
  });

  it("changes the city, keeping everything else as stored", async () => {
    const result = await updateItineraryItem("item-1", { city: " Florence " });

    expect(result).toEqual({ success: true });
    expect(prisma.itineraryItem.update).toHaveBeenCalledWith({
      where: { id: "item-1" },
      data: {
        name: "Colosseum",
        city: "Florence",
        date: "2027-05-01",
        startTime: "09:00",
        endTime: "11:00",
      },
    });
  });

  it("checks a new end time against the stored start time", async () => {
    const result = await updateItineraryItem("item-1", { endTime: "08:00" });
    expect(result).toEqual({
      success: false,
      message: "End time must be after the start time",
    });
    expect(prisma.itineraryItem.update).not.toHaveBeenCalled();
  });

  it("rejects an empty name or city", async () => {
    expect((await updateItineraryItem("item-1", { name: "  " })).message).toBe(
      "Activity name is required",
    );
    expect((await updateItineraryItem("item-1", { city: "" })).message).toBe(
      "City is required",
    );
  });

  it("clears the date and times when they are set to null", async () => {
    await updateItineraryItem("item-1", {
      date: null,
      startTime: null,
      endTime: null,
    });
    expect(prisma.itineraryItem.update).toHaveBeenCalledWith({
      where: { id: "item-1" },
      data: {
        name: "Colosseum",
        city: "Rome",
        date: null,
        startTime: null,
        endTime: null,
      },
    });
  });

  it("ignores fields other than the activity's own", async () => {
    // A hand-crafted request could try to move the activity to another trip
    await updateItineraryItem("item-1", {
      name: "Colosseum",
      itineraryId: "someone-elses-trip",
    } as never);

    const [{ data }] = prisma.itineraryItem.update.mock.calls[0];
    expect(data).not.toHaveProperty("itineraryId");
  });

  it("returns the error message when the database call fails", async () => {
    prisma.itineraryItem.update.mockRejectedValueOnce(
      new Error("Connection lost"),
    );
    const result = await updateItineraryItem("item-1", { city: "Florence" });
    expect(result).toEqual({ success: false, message: "Connection lost" });
  });
});

describe("deleteItineraryItem", () => {
  beforeEach(() => {
    prisma.itineraryItem.findUnique.mockResolvedValue({
      id: "item-1",
      itinerary: { id: "trip-1", userId: USER_ID },
    });
  });

  it("rejects unauthenticated users", async () => {
    auth.mockResolvedValue(null);
    const result = await deleteItineraryItem("item-1");
    expect(result).toEqual({ success: false, message: "Not authenticated" });
    expect(prisma.itineraryItem.delete).not.toHaveBeenCalled();
  });

  it("rejects an activity that doesn't exist", async () => {
    prisma.itineraryItem.findUnique.mockResolvedValue(null);
    const result = await deleteItineraryItem("missing");
    expect(result).toEqual({ success: false, message: "Item not found" });
    expect(prisma.itineraryItem.delete).not.toHaveBeenCalled();
  });

  it("rejects an activity in another user's trip", async () => {
    prisma.itineraryItem.findUnique.mockResolvedValue({
      id: "item-1",
      itinerary: { id: "trip-1", userId: "someone-else" },
    });
    const result = await deleteItineraryItem("item-1");
    expect(result).toEqual({ success: false, message: "Not authorised" });
    expect(prisma.itineraryItem.delete).not.toHaveBeenCalled();
  });

  it("deletes the activity and refreshes its trip", async () => {
    const result = await deleteItineraryItem("item-1");

    expect(result).toEqual({ success: true });
    expect(prisma.itineraryItem.delete).toHaveBeenCalledExactlyOnceWith({
      where: { id: "item-1" },
    });
    expect(revalidatePath).toHaveBeenCalledWith("/my-itineraries/trip-1");
  });

  it("returns the error message when the database call fails", async () => {
    prisma.itineraryItem.delete.mockRejectedValueOnce(
      new Error("Connection lost"),
    );
    const result = await deleteItineraryItem("item-1");
    expect(result).toEqual({ success: false, message: "Connection lost" });
  });
});

describe("saveItinerary", () => {
  const items = [
    {
      id: "chat-1",
      name: "Senso-ji",
      city: "Tokyo",
      location: "Asakusa",
      date: "2027-04-01",
      startTime: "09:00",
      endTime: "10:30",
    },
    { id: "chat-2", name: "Fushimi Inari", city: "Kyoto" },
  ];

  it("asks unauthenticated users to sign in", async () => {
    auth.mockResolvedValue(null);
    const result = await saveItinerary(items);
    // The panel on Home compares this exact text to show its "Sign in" link
    expect(result).toEqual({
      success: false,
      message: "Sign in to save your itinerary",
    });
    expect(prisma.itinerary.create).not.toHaveBeenCalled();
  });

  it("rejects a trip without activities", async () => {
    const result = await saveItinerary([]);
    expect(result).toEqual({ success: false, message: "No items to save" });
    expect(prisma.itinerary.create).not.toHaveBeenCalled();
  });

  it("saves the trip for the user, named after its first city", async () => {
    const result = await saveItinerary(items);

    expect(result).toEqual({
      success: true,
      message: "Itinerary saved",
      id: "trip-1",
    });
    const [{ data }] = prisma.itinerary.create.mock.calls[0];
    expect(data.title).toBe("Tokyo Trip");
    expect(data.userId).toBe(USER_ID);
    expect(revalidatePath).toHaveBeenCalledWith("/my-itineraries");
  });

  it("saves every activity, with missing details as empty", async () => {
    await saveItinerary(items);

    // The ids from the chat are left out: the database makes its own
    const [{ data }] = prisma.itinerary.create.mock.calls[0];
    expect(data.items.create).toEqual([
      {
        name: "Senso-ji",
        city: "Tokyo",
        location: "Asakusa",
        date: "2027-04-01",
        startTime: "09:00",
        endTime: "10:30",
      },
      {
        name: "Fushimi Inari",
        city: "Kyoto",
        location: null,
        date: null,
        startTime: null,
        endTime: null,
      },
    ]);
  });

  it("returns the error message when the database call fails", async () => {
    prisma.itinerary.create.mockRejectedValueOnce(new Error("Connection lost"));
    const result = await saveItinerary(items);
    expect(result).toEqual({ success: false, message: "Connection lost" });
  });
});

describe("deleteItinerary", () => {
  it("rejects unauthenticated users", async () => {
    auth.mockResolvedValue(null);
    const result = await deleteItinerary("trip-1");
    expect(result).toEqual({ success: false, message: "Not authenticated" });
    expect(prisma.itinerary.delete).not.toHaveBeenCalled();
  });

  it("rejects an itinerary that doesn't exist", async () => {
    prisma.itinerary.findUnique.mockResolvedValue(null);
    const result = await deleteItinerary("missing");
    expect(result).toEqual({ success: false, message: "Itinerary not found" });
    expect(prisma.itinerary.delete).not.toHaveBeenCalled();
  });

  it("rejects another user's itinerary", async () => {
    prisma.itinerary.findUnique.mockResolvedValue({
      id: "trip-1",
      userId: "someone-else",
    });
    const result = await deleteItinerary("trip-1");
    expect(result).toEqual({ success: false, message: "Not authorised" });
    expect(prisma.itinerary.delete).not.toHaveBeenCalled();
  });

  it("deletes the user's own itinerary", async () => {
    const result = await deleteItinerary("trip-1");

    expect(result).toEqual({ success: true, message: "Itinerary deleted" });
    expect(prisma.itinerary.delete).toHaveBeenCalledExactlyOnceWith({
      where: { id: "trip-1" },
    });
    expect(revalidatePath).toHaveBeenCalledWith("/my-itineraries");
  });

  it("returns the error message when the database call fails", async () => {
    prisma.itinerary.delete.mockRejectedValueOnce(new Error("Connection lost"));
    const result = await deleteItinerary("trip-1");
    expect(result).toEqual({ success: false, message: "Connection lost" });
  });
});

describe("renameItinerary", () => {
  it("rejects unauthenticated users", async () => {
    auth.mockResolvedValue(null);
    const result = await renameItinerary("trip-1", "Summer in Rome");
    expect(result).toEqual({ success: false, message: "Not authenticated" });
    expect(prisma.itinerary.update).not.toHaveBeenCalled();
  });

  it("rejects a name that is empty or only spaces", async () => {
    const refused = { success: false, message: "Title cannot be empty" };
    expect(await renameItinerary("trip-1", "")).toEqual(refused);
    expect(await renameItinerary("trip-1", "   ")).toEqual(refused);
    expect(prisma.itinerary.update).not.toHaveBeenCalled();
  });

  it("rejects an itinerary that doesn't exist", async () => {
    prisma.itinerary.findUnique.mockResolvedValue(null);
    const result = await renameItinerary("missing", "Summer in Rome");
    expect(result).toEqual({ success: false, message: "Itinerary not found" });
    expect(prisma.itinerary.update).not.toHaveBeenCalled();
  });

  it("rejects another user's itinerary", async () => {
    prisma.itinerary.findUnique.mockResolvedValue({
      id: "trip-1",
      userId: "someone-else",
    });
    const result = await renameItinerary("trip-1", "Summer in Rome");
    expect(result).toEqual({ success: false, message: "Not authorised" });
    expect(prisma.itinerary.update).not.toHaveBeenCalled();
  });

  it("saves the trimmed name and changes nothing else", async () => {
    const result = await renameItinerary("trip-1", "  Summer in Rome ");

    expect(result).toEqual({ success: true, message: "Itinerary renamed" });
    expect(prisma.itinerary.update).toHaveBeenCalledExactlyOnceWith({
      where: { id: "trip-1" },
      data: { title: "Summer in Rome" },
    });
    expect(revalidatePath).toHaveBeenCalledWith("/my-itineraries");
  });

  it("returns the error message when the database call fails", async () => {
    prisma.itinerary.update.mockRejectedValueOnce(new Error("Connection lost"));
    const result = await renameItinerary("trip-1", "Summer in Rome");
    expect(result).toEqual({ success: false, message: "Connection lost" });
  });
});
