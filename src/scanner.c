// External scanner for duckstruct: comments, the text of strings, and the `test` that starts
// a test.
//
// Block comments nest (`/* a /* b */ c */` is one comment), which a regular
// expression can't count, so comments are scanned here. A string's text is
// scanned here too: comments are extras, valid between any two tokens, so only
// knowing that string text is expected tells `"a /* b"` (text) apart from a
// comment. And whether `test` starts a test or is a name depends on what's after it on the
// line, which is looked at here but not taken. The scanner keeps no state.

#include "tree_sitter/parser.h"

enum TokenType {
  COMMENT,
  STRING_TEXT,
  TEST,
  // Never produced. Valid only during error recovery, when every token is.
  ERROR_SENTINEL,
};

void *tree_sitter_duckstruct_external_scanner_create(void) { return NULL; }
void tree_sitter_duckstruct_external_scanner_destroy(void *payload) {}
unsigned tree_sitter_duckstruct_external_scanner_serialize(void *payload, char *buffer) {
  return 0;
}
void tree_sitter_duckstruct_external_scanner_deserialize(void *payload, const char *buffer,
                                                         unsigned length) {}

static void advance(TSLexer *lexer) { lexer->advance(lexer, false); }

static bool is_space(int32_t c) {
  return c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\f' || c == '\v';
}

// A string's text up to its closing `"`, an escape or a `$` (which the grammar
// reads, as `${` or a `$` on its own).
static bool scan_string_text(TSLexer *lexer) {
  bool any = false;
  while (!lexer->eof(lexer) && lexer->lookahead != '"' && lexer->lookahead != '\\' &&
         lexer->lookahead != '$') {
    advance(lexer);
    any = true;
  }
  lexer->result_symbol = STRING_TEXT;
  return any;
}

static bool is_name_char(int32_t c) {
  return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_';
}

// `test`, with a string or a name that's called after it on the same line.
static bool scan_test(TSLexer *lexer) {
  for (const char *c = "test"; *c; c++) {
    if (lexer->lookahead != *c) return false;
    advance(lexer);
  }
  if (lexer->lookahead != ' ' && lexer->lookahead != '\t') return false;
  lexer->mark_end(lexer);
  lexer->result_symbol = TEST;
  while (lexer->lookahead == ' ' || lexer->lookahead == '\t') advance(lexer);
  if (lexer->lookahead == '"') return true;
  if (!is_name_char(lexer->lookahead)) return false;
  while (is_name_char(lexer->lookahead) || lexer->lookahead == ':') advance(lexer);
  return lexer->lookahead == '(';
}

// `// to the end of the line` or `/* ... */`, counting the `/* */`s inside.
static bool scan_comment(TSLexer *lexer) {
  if (lexer->lookahead != '/') return false;
  advance(lexer);

  if (lexer->lookahead == '/') {
    while (!lexer->eof(lexer) && lexer->lookahead != '\n') advance(lexer);
    lexer->result_symbol = COMMENT;
    return true;
  }

  // A `/` on its own is division.
  if (lexer->lookahead != '*') return false;
  advance(lexer);

  unsigned depth = 1;
  while (!lexer->eof(lexer)) {
    if (lexer->lookahead == '/') {
      advance(lexer);
      if (lexer->lookahead == '*') {
        advance(lexer);
        depth++;
      }
    } else if (lexer->lookahead == '*') {
      advance(lexer);
      if (lexer->lookahead == '/') {
        advance(lexer);
        if (--depth == 0) {
          lexer->result_symbol = COMMENT;
          return true;
        }
      }
    } else {
      advance(lexer);
    }
  }
  // Never closed: an error, as in the compiler.
  return false;
}

bool tree_sitter_duckstruct_external_scanner_scan(void *payload, TSLexer *lexer,
                                                  const bool *valid_symbols) {
  if (valid_symbols[ERROR_SENTINEL]) {
    while (is_space(lexer->lookahead)) lexer->advance(lexer, true);
    return valid_symbols[COMMENT] && scan_comment(lexer);
  }
  if (valid_symbols[STRING_TEXT]) {
    // In a string, nothing is a comment.
    return scan_string_text(lexer);
  }
  while (is_space(lexer->lookahead)) lexer->advance(lexer, true);
  if (valid_symbols[TEST] && lexer->lookahead == 't') {
    return scan_test(lexer);
  }
  return valid_symbols[COMMENT] && scan_comment(lexer);
}
