import { compareSync } from "bcrypt-ts-edge";
import { redirect } from "next/navigation";
import { signInWithCredentials, signOutUser, signUpUser } from "./user-actions";

const { prisma, signIn, signOut } = vi.hoisted(() => ({
  prisma: { user: { create: vi.fn() } },
  signIn: vi.fn(),
  signOut: vi.fn(),
}));

vi.mock("@/auth", () => ({ signIn, signOut }));
vi.mock("@/lib/prisma", () => ({ prisma }));

const initialState = { success: false, message: "" };

const newUser = {
  name: "Anna Smith",
  email: "anna@example.com",
  password: "secret123",
  confirmPassword: "secret123",
};

function formData(fields: Record<string, string>) {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("signUpUser", () => {
  it("explains what is wrong with the form and creates no account", async () => {
    const result = await signUpUser(
      initialState,
      formData({ ...newUser, email: "anna" }),
    );

    expect(result).toEqual({
      success: false,
      message: "Invalid email address",
    });
    expect(prisma.user.create).not.toHaveBeenCalled();
    expect(signIn).not.toHaveBeenCalled();
  });

  it("rejects passwords that don't match", async () => {
    const result = await signUpUser(
      initialState,
      formData({ ...newUser, confirmPassword: "secret124" }),
    );

    expect(result).toEqual({
      success: false,
      message: "Passwords do not match",
    });
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  it("stores a hash of the password, never the password itself", async () => {
    const result = await signUpUser(initialState, formData(newUser));

    expect(result.success).toBe(true);
    expect(prisma.user.create).toHaveBeenCalledOnce();
    const [{ data }] = prisma.user.create.mock.calls[0];
    expect(data).toEqual({
      name: "Anna Smith",
      email: "anna@example.com",
      password: expect.any(String),
    });
    expect(data.password).not.toContain("secret123");
    // The same check auth.ts makes when the user signs in later
    expect(compareSync("secret123", data.password)).toBe(true);
  });

  it("signs the new user in with the password they typed", async () => {
    await signUpUser(initialState, formData(newUser));

    expect(signIn).toHaveBeenCalledExactlyOnceWith("credentials", {
      email: "anna@example.com",
      password: "secret123",
      redirectTo: "/",
    });
    expect(signIn).toHaveBeenCalledAfter(prisma.user.create);
  });

  it("lets the redirect after signing in through", async () => {
    // A successful signIn ends with Next's redirect, which works by throwing.
    // Catching it here would leave the new user on the sign-up page.
    signIn.mockImplementationOnce(async () => redirect("/"));

    await expect(signUpUser(initialState, formData(newUser))).rejects.toThrow(
      "NEXT_REDIRECT",
    );
  });

  it("says that the email is already taken and signs no one in", async () => {
    // What Prisma really throws with the pg adapter
    prisma.user.create.mockRejectedValueOnce(
      Object.assign(new Error("Unique constraint failed"), {
        name: "PrismaClientKnownRequestError",
        code: "P2002",
        meta: {
          modelName: "User",
          driverAdapterError: {
            name: "DriverAdapterError",
            cause: {
              originalCode: "23505",
              kind: "UniqueConstraintViolation",
              constraint: { fields: ["email"] },
            },
          },
        },
      }),
    );

    const result = await signUpUser(initialState, formData(newUser));

    expect(result).toEqual({
      success: false,
      message: "Email already exists",
    });
    expect(signIn).not.toHaveBeenCalled();
  });
});

describe("signInWithCredentials", () => {
  const credentials = { email: "anna@example.com", password: "secret123" };

  it("signs in with the email and password from the form", async () => {
    const result = await signInWithCredentials(
      initialState,
      formData(credentials),
    );

    expect(result.success).toBe(true);
    expect(signIn).toHaveBeenCalledExactlyOnceWith("credentials", {
      ...credentials,
      redirectTo: "/",
    });
  });

  it("lets the redirect after signing in through", async () => {
    signIn.mockImplementationOnce(async () => redirect("/"));

    await expect(
      signInWithCredentials(initialState, formData(credentials)),
    ).rejects.toThrow("NEXT_REDIRECT");
  });

  it("gives the same answer whatever went wrong", async () => {
    // Saying "unknown email" or "wrong password" would tell a stranger which
    // emails have an account
    const refused = { success: false, message: "Invalid email or password" };

    signIn.mockRejectedValueOnce(new Error("CredentialsSignin"));
    expect(
      await signInWithCredentials(initialState, formData(credentials)),
    ).toEqual(refused);

    signIn.mockClear();
    expect(
      await signInWithCredentials(
        initialState,
        formData({ email: "anna", password: "" }),
      ),
    ).toEqual(refused);
    expect(signIn).not.toHaveBeenCalled();
  });
});

describe("signOutUser", () => {
  it("signs out and goes back to Home", async () => {
    await signOutUser();
    expect(signOut).toHaveBeenCalledExactlyOnceWith({ redirectTo: "/" });
  });
});
