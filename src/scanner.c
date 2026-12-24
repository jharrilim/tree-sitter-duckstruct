// External scanner for duckstruct: comments, the text of strings, and what depends on where
// a line ends or on where in a loop it is.
//
// Block comments nest (`/* a /* b */ c */` is one comment), which a regular
// expression can't count, so comments are scanned here. A string's text is
// scanned here too: comments are extras, valid between any two tokens, so only
// knowing that string text is expected tells `"a /* b"` (text) apart from a
// comment.
//
// Whether a word such as `test` or `extern` is a name depends on what's after it on the
// line, which is looked at here but not taken. A `(` or `[` goes on with the expression
// before it only on the same line, and a `-` always does. A `|` in a loop's head ends the expression before it.
// The scanner keeps no state: the parser says which of these can come next.

#include "tree_sitter/parser.h"

#include <string.h>

enum TokenType {
  COMMENT,
  STRING_TEXT,
  TEST,
  EXTERN,
  EXTERN_FUNCTION,
  FROM,
  EXPORT,
  TYPE,
  UNSAFE,
  MODE,
  CALL_PARENTHESIS,
  INDEX_BRACKET,
  MINUS,
  UNION_BAR,
  LOOP_BAR,
  LOOP_FROM_FIRST,
  BREAK_VALUE,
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

// Reads a name into `name`, cut at `size - 1` characters, and returns its length.
static unsigned read_name(TSLexer *lexer, char *name, unsigned size) {
  unsigned length = 0;
  while (is_name_char(lexer->lookahead)) {
    if (length < size - 1) name[length] = (char)lexer->lookahead;
    length++;
    advance(lexer);
  }
  name[length < size ? length : size - 1] = 0;
  return length;
}

static bool is_name_start(int32_t c) { return is_name_char(c) && !(c >= '0' && c <= '9'); }

// A word that's a name but before what makes it more, on the same line.
static bool scan_word(TSLexer *lexer, const bool *valid) {
  char word[8];
  read_name(lexer, word, sizeof word);
  lexer->mark_end(lexer);
  while (lexer->lookahead == ' ' || lexer->lookahead == '\t') advance(lexer);
  int32_t next = lexer->lookahead;

#define IS(text, token) (valid[token] && strcmp(word, text) == 0 && (lexer->result_symbol = token, true))
  if (IS("unsafe", UNSAFE)) return next == '{';
  if (IS("from", FROM)) return next == '"';
  if (next == '"' && IS("extern", EXTERN)) return true;
  if (IS("out", MODE) || IS("take", MODE) || IS("keep", MODE)) {
    return is_name_start(next) || next == '[' || next == '(';
  }
  if (IS("test", TEST)) {
    // A string, or a name that's called.
    if (next == '"') return true;
    if (!is_name_start(next)) return false;
    while (is_name_char(lexer->lookahead) || lexer->lookahead == ':') advance(lexer);
    return lexer->lookahead == '(';
  }
  if (IS("type", TYPE)) return is_name_start(next);

  bool is_extern = IS("extern", EXTERN_FUNCTION);
  if (!is_extern && !IS("export", EXPORT)) return false;
#undef IS
  char after[8];
  read_name(lexer, after, sizeof after);
  return strcmp(after, "f") == 0 || (!is_extern && strcmp(after, "type") == 0);
}

static void skip_spaces(TSLexer *lexer) {
  while (is_space(lexer->lookahead)) advance(lexer);
}

// Whether what's here, on a `break`'s line, is its value. A `{` is only when it starts an
// object with fields: another is the body of the loop whose `where` the `break` is in.
static bool starts_break_value(TSLexer *lexer) {
  static const char *const others[] = {"else", "in",   "where", "is",   "as",  "let",
                                       "use",  "enum", "trait", "impl", "pub", "struct",
                                       "guard", "break"};
  int32_t c = lexer->lookahead;
  if (is_name_start(c)) {
    char word[8];
    read_name(lexer, word, sizeof word);
    for (unsigned i = 0; i < sizeof others / sizeof *others; i++) {
      if (strcmp(word, others[i]) == 0) return false;
    }
    return true;
  }
  if (c != '{') return is_name_char(c) || c == '"' || c == '[' || c == '(' || c == '-' || c == '!';
  char field[2];
  advance(lexer);
  skip_spaces(lexer);
  if (!is_name_start(lexer->lookahead)) return false;
  read_name(lexer, field, sizeof field);
  skip_spaces(lexer);
  if (lexer->lookahead == ',') return true;
  if (lexer->lookahead != ':') return false;
  advance(lexer);
  return lexer->lookahead != ':';
}

// A `|` that ends a part of a loop's head, or is a union's; or the `||` before a fold's
// `|acc|`. Any other is the grammar's.
static bool scan_bar(TSLexer *lexer, const bool *valid) {
  advance(lexer);
  if (lexer->lookahead != '|') {
    // (A union in a loop's head goes on: `while x is A | B`.)
    if (!valid[UNION_BAR] && !valid[LOOP_BAR]) return false;
    lexer->result_symbol = valid[UNION_BAR] ? UNION_BAR : LOOP_BAR;
    return true;
  }
  if (!valid[LOOP_FROM_FIRST]) return false;
  advance(lexer);
  lexer->mark_end(lexer);
  while (is_space(lexer->lookahead)) advance(lexer);
  lexer->result_symbol = LOOP_FROM_FIRST;
  return lexer->lookahead == '|';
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
  bool same_line = true;
  while (is_space(lexer->lookahead)) {
    if (lexer->lookahead == '\n') same_line = false;
    lexer->advance(lexer, true);
  }
  int32_t c = lexer->lookahead;
  // (After a `break`, what follows on the line is its value or nothing of its own.)
  if (valid_symbols[BREAK_VALUE] && same_line && c != '/') {
    lexer->mark_end(lexer);
    lexer->result_symbol = BREAK_VALUE;
    return starts_break_value(lexer);
  }
  if (c == '(' || c == '[') {
    enum TokenType token = c == '(' ? CALL_PARENTHESIS : INDEX_BRACKET;
    if (!same_line || !valid_symbols[token]) return false;
    advance(lexer);
    lexer->result_symbol = token;
    return true;
  }
  if (c == '-') {
    if (!valid_symbols[MINUS]) return false;
    advance(lexer);
    lexer->result_symbol = MINUS;
    return true;
  }
  if (c == '|') return scan_bar(lexer, valid_symbols);
  for (int token = TEST; token <= MODE; token++) {
    if (valid_symbols[token] && is_name_start(c)) return scan_word(lexer, valid_symbols);
  }
  return valid_symbols[COMMENT] && scan_comment(lexer);
}
