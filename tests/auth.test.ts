import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createAuthManager } from "../config-portal/dist/auth.js";

describe("config-portal authentication", () => {
  it("verifies salted bcrypt admin credentials and signed session tokens", async () => {
    const auth = createAuthManager({
      adminUsername: "portal_admin",
      adminPassword: "StrongPassword!99",
      sessionSecret: "test-session-secret-0123456789abcdef",
      cookieSecure: false,
    });

    assert.equal(await auth.verifyCredentials("portal_admin", "StrongPassword!99"), true);
    assert.equal(await auth.verifyCredentials("portal_admin", "wrong-password"), false);
    assert.equal(await auth.verifyCredentials("other_user", "StrongPassword!99"), false);

    const token = auth.createSessionToken("portal_admin");
    const payload = auth.verifySessionToken(token);
    assert.ok(payload);
    assert.equal(payload.sub, "portal_admin");

    // Tampered token must fail verification
    const tampered = `${token.slice(0, -4)}AAAA`;
    assert.equal(auth.verifySessionToken(tampered), null);
  });
});
