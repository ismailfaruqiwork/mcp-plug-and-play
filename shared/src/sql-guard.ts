export interface SqlToken {
  type: "word" | "string" | "identifier" | "semicolon" | "paren_open" | "paren_close" | "other";
  value: string;
  start: number;
  end: number;
}

export interface SqlValidationResult {
  valid: boolean;
  normalizedSql: string;
  statementType: "SELECT" | "WITH" | "EXPLAIN";
  hasTopLevelLimit: boolean;
  error?: string;
}

const ALLOWED_START_KEYWORDS = new Set(["SELECT", "WITH", "EXPLAIN"]);

const FORBIDDEN_KEYWORDS = new Set([
  "INSERT",
  "UPDATE",
  "DELETE",
  "DROP",
  "ALTER",
  "CREATE",
  "TRUNCATE",
  "REPLACE",
  "MERGE",
  "UPSERT",
  "GRANT",
  "REVOKE",
  "COMMIT",
  "ROLLBACK",
  "BEGIN",
  "START",
  "SAVEPOINT",
  "RELEASE",
  "LOCK",
  "UNLOCK",
  "CALL",
  "EXEC",
  "EXECUTE",
  "DO",
  "SET",
  "USE",
  "COPY",
  "LOAD",
  "INTO",
  "OUTFILE",
  "DUMPFILE",
  "VACUUM",
  "REINDEX",
  "CLUSTER",
  "ATTACH",
  "DETACH",
  "PRAGMA",
  "SHUTDOWN",
  "KILL",
  "FLUSH",
  "RESET",
  "PURGE",
  "INSTALL",
  "UNINSTALL",
  "HANDLER",
  "PREPARE",
  "DEALLOCATE",
  "COMMENT",
  "RENAME",
  "IMPORT",
  "EXPORT",
  "ANALYZE",
]);

/**
 * Tokenizes SQL while ignoring comments and respecting single-quoted strings and
 * double-quoted / backtick-quoted identifiers. Rejects dollar-quoted PL/pgSQL blocks.
 */
function tokenizeSql(sql: string): { tokens: SqlToken[]; cleanedParts: string[] } {
  const tokens: SqlToken[] = [];
  const cleanedParts: string[] = [];
  const len = sql.length;
  let i = 0;

  while (i < len) {
    const ch = sql[i];
    const next = sql[i + 1];

    // Whitespace
    if (/\s/.test(ch)) {
      cleanedParts.push(ch);
      i += 1;
      continue;
    }

    // Line comment (-- ...)
    if (ch === "-" && next === "-") {
      i += 2;
      while (i < len && sql[i] !== "\n") {
        i += 1;
      }
      cleanedParts.push(" ");
      continue;
    }

    // MySQL hash line comment (# ...)
    if (ch === "#") {
      i += 1;
      while (i < len && sql[i] !== "\n") {
        i += 1;
      }
      cleanedParts.push(" ");
      continue;
    }

    // Block comment (/* ... */)
    if (ch === "/" && next === "*") {
      // Reject MySQL conditional execution comments (/*! ... */) as potentially mutating/admin
      if (sql[i + 2] === "!") {
        throw new Error("MySQL conditional comments (/*! ... */) are not allowed.");
      }
      const start = i;
      i += 2;
      let closed = false;
      while (i < len) {
        if (sql[i] === "*" && sql[i + 1] === "/") {
          i += 2;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) {
        throw new Error(`Unterminated block comment starting at index ${start}.`);
      }
      cleanedParts.push(" ");
      continue;
    }

    // Single-quoted string literal ('...')
    if (ch === "'") {
      const start = i;
      i += 1;
      let closed = false;
      while (i < len) {
        if (sql[i] === "\\") {
          i += 2;
          continue;
        }
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) {
        throw new Error(`Unterminated string literal starting at index ${start}.`);
      }
      const value = sql.slice(start, i);
      tokens.push({ type: "string", value, start, end: i });
      cleanedParts.push(value);
      continue;
    }

    // Quoted identifier ("..." or `...`)
    if (ch === '"' || ch === "`") {
      const quote = ch;
      const start = i;
      i += 1;
      let closed = false;
      while (i < len) {
        if (sql[i] === quote) {
          if (sql[i + 1] === quote) {
            i += 2;
            continue;
          }
          i += 1;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) {
        throw new Error(`Unterminated quoted identifier starting at index ${start}.`);
      }
      const value = sql.slice(start, i);
      tokens.push({ type: "identifier", value, start, end: i });
      cleanedParts.push(value);
      continue;
    }

    // Reject PostgreSQL dollar-quoting ($tag$...$tag$ or $$...$$)
    if (ch === "$") {
      throw new Error("Dollar-quoted SQL blocks ($$) are not permitted.");
    }

    if (ch === ";") {
      tokens.push({ type: "semicolon", value: ";", start: i, end: i + 1 });
      cleanedParts.push(";");
      i += 1;
      continue;
    }

    if (ch === "(") {
      tokens.push({ type: "paren_open", value: "(", start: i, end: i + 1 });
      cleanedParts.push("(");
      i += 1;
      continue;
    }

    if (ch === ")") {
      tokens.push({ type: "paren_close", value: ")", start: i, end: i + 1 });
      cleanedParts.push(")");
      i += 1;
      continue;
    }

    // Word / identifier / keyword
    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      i += 1;
      while (i < len && /[A-Za-z0-9_]/.test(sql[i])) {
        i += 1;
      }
      const value = sql.slice(start, i);
      tokens.push({ type: "word", value, start, end: i });
      cleanedParts.push(value);
      continue;
    }

    tokens.push({ type: "other", value: ch, start: i, end: i + 1 });
    cleanedParts.push(ch);
    i += 1;
  }

  return { tokens, cleanedParts };
}

/**
 * Validates that a SQL string is a single, strictly read-only SELECT / WITH / EXPLAIN query.
 */
export function validateReadOnlyQuery(sql: string): SqlValidationResult {
  if (typeof sql !== "string" || !sql.trim()) {
    return {
      valid: false,
      normalizedSql: "",
      statementType: "SELECT",
      hasTopLevelLimit: false,
      error: "SQL query must be a non-empty string.",
    };
  }

  let tokens: SqlToken[];
  let cleanedParts: string[];
  try {
    ({ tokens, cleanedParts } = tokenizeSql(sql));
  } catch (err) {
    return {
      valid: false,
      normalizedSql: "",
      statementType: "SELECT",
      hasTopLevelLimit: false,
      error: err instanceof Error ? err.message : "Invalid SQL syntax.",
    };
  }

  if (tokens.length === 0) {
    return {
      valid: false,
      normalizedSql: "",
      statementType: "SELECT",
      hasTopLevelLimit: false,
      error: "SQL query contains only comments or whitespace.",
    };
  }

  // Allow at most one trailing semicolon; reject semicolons anywhere else
  const semicolonIndices = tokens
    .map((t, idx) => (t.type === "semicolon" ? idx : -1))
    .filter((idx) => idx !== -1);

  if (semicolonIndices.length > 1) {
    return {
      valid: false,
      normalizedSql: "",
      statementType: "SELECT",
      hasTopLevelLimit: false,
      error: "Multiple SQL statements are not allowed.",
    };
  }

  if (semicolonIndices.length === 1 && semicolonIndices[0] !== tokens.length - 1) {
    return {
      valid: false,
      normalizedSql: "",
      statementType: "SELECT",
      hasTopLevelLimit: false,
      error: "Multiple SQL statements (semicolon before end of query) are not allowed.",
    };
  }

  const effectiveTokens =
    semicolonIndices.length === 1 ? tokens.slice(0, tokens.length - 1) : tokens;

  if (effectiveTokens.length === 0) {
    return {
      valid: false,
      normalizedSql: "",
      statementType: "SELECT",
      hasTopLevelLimit: false,
      error: "SQL query cannot be empty.",
    };
  }

  const firstToken = effectiveTokens[0];
  if (firstToken.type !== "word" || !ALLOWED_START_KEYWORDS.has(firstToken.value.toUpperCase())) {
    return {
      valid: false,
      normalizedSql: "",
      statementType: "SELECT",
      hasTopLevelLimit: false,
      error: `Only SELECT, WITH, and EXPLAIN statements are permitted (got "${firstToken.value}").`,
    };
  }

  const statementType = firstToken.value.toUpperCase() as "SELECT" | "WITH" | "EXPLAIN";

  // Check for forbidden keywords and top-level LIMIT/FETCH
  let parenDepth = 0;
  let hasTopLevelLimit = false;

  for (let i = 0; i < effectiveTokens.length; i++) {
    const token = effectiveTokens[i];
    if (token.type === "paren_open") {
      parenDepth += 1;
      continue;
    }
    if (token.type === "paren_close") {
      parenDepth -= 1;
      if (parenDepth < 0) {
        return {
          valid: false,
          normalizedSql: "",
          statementType,
          hasTopLevelLimit: false,
          error: "Unbalanced closing parenthesis in SQL query.",
        };
      }
      continue;
    }

    if (token.type === "word") {
      const upper = token.value.toUpperCase();
      if (FORBIDDEN_KEYWORDS.has(upper)) {
        return {
          valid: false,
          normalizedSql: "",
          statementType,
          hasTopLevelLimit: false,
          error: `Forbidden SQL keyword "${upper}" detected. Only read-only queries are allowed.`,
        };
      }

      // Block row-locking clauses like FOR UPDATE / FOR SHARE / FOR NO KEY UPDATE
      if (upper === "FOR") {
        const nextWord = effectiveTokens[i + 1];
        if (
          nextWord?.type === "word" &&
          ["UPDATE", "SHARE", "NO", "KEY"].includes(nextWord.value.toUpperCase())
        ) {
          return {
            valid: false,
            normalizedSql: "",
            statementType,
            hasTopLevelLimit: false,
            error: "Row-locking FOR UPDATE / FOR SHARE clauses are not permitted.",
          };
        }
      }

      if (parenDepth === 0 && (upper === "LIMIT" || upper === "FETCH")) {
        hasTopLevelLimit = true;
      }
    }
  }

  if (parenDepth !== 0) {
    return {
      valid: false,
      normalizedSql: "",
      statementType,
      hasTopLevelLimit: false,
      error: "Unbalanced opening parenthesis in SQL query.",
    };
  }

  const cleaned = cleanedParts.join("").trim().replace(/;\s*$/, "").trim();

  return {
    valid: true,
    normalizedSql: cleaned,
    statementType,
    hasTopLevelLimit,
  };
}

/**
 * Builds the executable SQL with a safe LIMIT applied when appropriate.
 * Uses effectiveLimit + 1 so callers can detect if results were truncated.
 */
export function prepareLimitedSql(
  validation: SqlValidationResult,
  effectiveLimit: number
): string {
  if (!validation.valid) {
    throw new Error(validation.error || "Invalid read-only SQL query.");
  }
  if (validation.statementType === "EXPLAIN" || validation.hasTopLevelLimit) {
    return validation.normalizedSql;
  }
  return `${validation.normalizedSql} LIMIT ${effectiveLimit + 1}`;
}
