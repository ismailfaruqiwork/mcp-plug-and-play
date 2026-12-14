import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { prepareLimitedSql, validateReadOnlyQuery } from "@mcp-plug/shared";

describe("sql-guard read-only validation", () => {
  it("allows valid SELECT, WITH, and EXPLAIN statements", () => {
    const selectRes = validateReadOnlyQuery("SELECT id, name FROM users WHERE active = true;");
    assert.equal(selectRes.valid, true);
    assert.equal(selectRes.statementType, "SELECT");
    assert.equal(selectRes.hasTopLevelLimit, false);
    assert.equal(prepareLimitedSql(selectRes, 25), "SELECT id, name FROM users WHERE active = true LIMIT 26");

    const withRes = validateReadOnlyQuery(
      "WITH top_orders AS (SELECT user_id, COUNT(*) AS cnt FROM orders GROUP BY user_id) SELECT * FROM top_orders LIMIT 10"
    );
    assert.equal(withRes.valid, true);
    assert.equal(withRes.statementType, "WITH");
    assert.equal(withRes.hasTopLevelLimit, true);

    const explainRes = validateReadOnlyQuery("EXPLAIN SELECT * FROM users");
    assert.equal(explainRes.valid, true);
    assert.equal(explainRes.statementType, "EXPLAIN");
  });

  it("allows forbidden words when safely inside string literals or quoted identifiers", () => {
    const res = validateReadOnlyQuery(
      `SELECT "delete", action FROM audit_logs WHERE action = 'DROP TABLE users; DELETE FROM x'`
    );
    assert.equal(res.valid, true);
  });

  it("rejects mutating, DDL, and administrative keywords", () => {
    const dangerous = [
      "DELETE FROM users",
      "UPDATE users SET admin = true",
      "INSERT INTO users (name) VALUES ('x')",
      "DROP TABLE users",
      "ALTER TABLE users ADD COLUMN x int",
      "TRUNCATE TABLE users",
      "GRANT ALL PRIVILEGES ON users TO public",
      "CALL my_proc()",
      "SET statement_timeout = 0",
      "SELECT * INTO new_table FROM users",
      "SELECT * FROM users FOR UPDATE",
      "EXPLAIN ANALYZE SELECT * FROM users",
    ];

    for (const sql of dangerous) {
      const res = validateReadOnlyQuery(sql);
      assert.equal(res.valid, false, `Expected rejection for: ${sql}`);
    }
  });

  it("rejects multiple statements and dollar-quoted blocks", () => {
    assert.equal(validateReadOnlyQuery("SELECT 1; SELECT 2").valid, false);
    assert.equal(validateReadOnlyQuery("SELECT 1; DROP TABLE users;").valid, false);
    assert.equal(validateReadOnlyQuery("DO $$ BEGIN PERFORM 1; END $$").valid, false);
    assert.equal(validateReadOnlyQuery("/*!50000 SELECT 1 */").valid, false);
  });
});
