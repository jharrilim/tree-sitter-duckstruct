// Tree-sitter grammar for duckstruct.
//
// Mirrors the compiler's parser (duckstruct/crates/parser) and lexer
// (duckstruct/crates/lexer). Expressions there are parsed with a Pratt parser
// that is greedy: an expression keeps going for as long as the next token can
// continue it, so `a\n-1` is a subtraction. Only a `(` or a `[` has to be on the same
// line to go on with it, which src/scanner.c looks at. The
// precedences below reproduce its binding powers (crates/parser/src/operators.rs).
const PREC = {
  // `if`, `for`, `let ... =` and function bodies after `=` extend as far right
  // as they can, so they bind looser than any operator.
  body: 0,
  or: 1,
  and: 2,
  equality: 3,
  comparison: 4,
  range: 5,
  // Rust's order: tighter than comparisons, looser than `+`.
  bitOr: 6,
  bitXor: 7,
  bitAnd: 8,
  shift: 9,
  additive: 10,
  multiplicative: 11,
  // `-x as u8 * y` is `((-x) as u8) * y`.
  cast: 12,
  unary: 13,
  call: 14,
  field: 15,
};

/** One or more `rule`s separated by commas, with an optional trailing comma. */
const commaSep1 = (rule) => seq(rule, repeat(seq(',', rule)), optional(','));

/** Zero or more `rule`s, each optionally followed by `separator`. */
const looseList = (rule, separator = ',') => repeat(seq(rule, optional(separator)));

/**
 * The two forms of an `if` or `for`: with any expression as its body, and with a
 * block right after its header. The second scores HEADER_BODY dynamic precedence,
 * so `if ok { x }` reads `{ x }` as the body rather than `ok { x }` as a struct
 * literal (see structLiteral). It has to beat two struct literals, as in
 * `if ok { x } else { y }`, where `else` can otherwise lex as a name.
 */
const HEADER_BODY = 3;
const withHeaderBody = ($, rule) => [
  prec.dynamic(HEADER_BODY, rule(alias($._blockExpression, $.expression))),
  rule($.expression),
];

module.exports = grammar({
  name: 'duckstruct',

  extras: $ => [/\s/, $.comment],

  // In src/scanner.c, in this order:
  externals: $ => [
    // Comments, since `/* */` nests, and a string's text, so that `/*` in a string stays text.
    $.comment,
    $._stringText,
    // Words that are names but where what's after them, on the same line, makes them more:
    // `test "..."`, `extern "c"`, `extern f(...)`, `from "lib"`, `export f`, `type Name`,
    // `unsafe {`, and `out T`, `take T` or `keep T`.
    $._test,
    $._extern,
    $._externFunction,
    $._from,
    $._export,
    $._type_,
    $._unsafe,
    $._mode,
    // A `(` or `[` on the same line as what's before it: a call's or an index's.
    $._callParenthesis,
    $._indexBracket,
    // A `-` after a value, which is always a subtraction: `if a - b > 0 { c }` isn't `if a`
    // with `-b > 0` as its body.
    $._minus,
    // A `|` in a union, and one that ends a part of a loop's head, where it's never the
    // operator on integers. And `||` before a `|`, which starts a fold from the first element.
    $._unionBar,
    $._loopBar,
    $._loopFromFirst,
    // Nothing by itself: a `break`'s value comes next.
    $._breakValue,
    $._errorSentinel,
  ],

  word: $ => $.identifier,

  conflicts: $ => [
    // `f name(...)` at the start of a statement is a declaration; anywhere else
    // (`let g = f name(x) = x`) the same text is an expression.
    [$.statement, $.expression],
    // `Name {` is a struct literal, or a name followed by a block (after an `if`
    // or `for` header). See structLiteral.
    [$.expression, $._typeName],
    [$.pathExpression, $._typeName],
    [$.expression, $._blockExpression],
    // `[a b]` and `{ k: a b }`: names, or the typed pattern `a b`. See typedPattern.
    [$.arrayPattern, $._typeName],
    [$.tuplePattern, $._typeName],
    [$._pattern, $._typeName],
    [$._pathTypeName, $._typeName],
  ],

  rules: {
    source_file: $ => repeat(choice($.statement, $.testStatement)),

    identifier: $ => /[a-zA-Z_][a-zA-Z0-9_]*/,
    // 12, 0.5, 1_000, 255u8, 0xff, 1e30, 2.5e-3f32. A fraction needs digits on both sides of the `.`, so
    // `1.foo()` is a method call on `1`. Letters right after the digits are the type's, or
    // `0x`'s and `0b`'s digits, as in the compiler's lexer.
    number: $ => /[0-9][0-9_]*(\.[0-9][0-9_]*)?([eE][+-]?[0-9][0-9_]*)?([a-zA-Z][a-zA-Z0-9_]*)?/,
    // A backslash escapes the next character, so `\"` doesn't end the string.
    // "hello ${name}, you have ${n + 1} messages". A backslash escapes the next
    // character, so `\${` is text; a `$` not followed by `{` is text too. Strings
    // may span lines. The text pieces are hidden, so a plain string is just
    // (string), and each `${ ... }` is an interpolation holding its expression.
    string: $ => seq(
      '"',
      repeat(choice(
        $._stringText,
        $._stringEscape,
        $._stringDollar,
        $.interpolation,
      )),
      token.immediate('"'),
    ),
    _stringEscape: $ => token.immediate(prec(1, /\\(.|\n)/)),
    // b"GET /\r\n", b"\x89PNG": bytes, written as a string with a `b` right
    // before it. `b "x"`, with a space, is a name and then a string. A byte
    // literal has no `${ ... }`, so its `$` is text (`${` is the compiler's
    // error to report).
    byteString: $ => seq(
      'b"',
      repeat(choice(
        $._stringText,
        $._stringEscape,
        $._stringDollar,
      )),
      token.immediate('"'),
    ),
    // re"(a|b)+\d": a pattern, whose backslashes are its own.
    regex: $ => /re"(\\(.|\n)|[^"\\])*"/,
    // A `$` alone; `${` is the longer match where a `{` follows.
    _stringDollar: $ => token.immediate('$'),
    interpolation: $ => seq(
      token.immediate('${'),
      field('value', $.expression),
      '}',
    ),
    boolean: $ => choice('true', 'false'),

    statement: $ => seq(
      choice(
        $.useDeclaration,
        $.structDeclaration,
        $.enumDeclaration,
        $.traitDeclaration,
        $.implDeclaration,
        $.externBlock,
        $.exportType,
        prec(1, $.functionDeclaration),
        $.assignment,
        $.letElseStatement,
        $.guardStatement,
        $.expression,
      ),
      optional(';'),
    ),

    // test "halves a number" { ... }, test describe("half", f(it) { ... })
    // `test` is a name but at a file's top level, before a string or a call on the same line,
    // as in the compiler: src/scanner.c looks ahead to tell.
    testStatement: $ => seq(
      alias($._test, 'test'),
      choice(
        prec(1, seq(field('name', $.string), field('body', $.block))),
        field('call', $.expression),
      ),
      optional(';'),
    ),

    // use helper::{ONE, double as twice}
    // use root::lib::util::{VAL}
    // use csv: the module itself, for `csv::parse(...)`
    useDeclaration: $ => seq(
      'use',
      choice(
        field('path', alias($._modulePath, $.usePath)),
        seq(
          field('path', $.usePath),
          '{',
          commaSep1(choice($.identifier, $.renamedItem)),
          '}',
        ),
      ),
    ),
    _modulePath: $ => prec.right(seq(
      choice(alias('root', $.root), $.identifier),
      repeat(seq('::', $.identifier)),
    )),
    // The path keeps its trailing `::`, which lets the parser tell
    // `a::b` (more path) from `a::{` (the item list) with one token of lookahead.
    usePath: $ => seq(
      choice(alias('root', $.root), $.identifier),
      repeat(seq('::', $.identifier)),
      '::',
    ),
    renamedItem: $ => seq(
      field('name', $.identifier),
      'as',
      field('alias', $.identifier),
    ),

    // extern "c" from "sqlite3" { type Db; f sqlite3_close(db: take Db): i32 = "close" }
    externBlock: $ => seq(
      alias($._extern, 'extern'),
      field('convention', $.string),
      optional(seq(alias($._from, 'from'), field('library', $.string))),
      '{',
      looseList(choice($.externFunction, $.externType, $.structDeclaration), ';'),
      '}',
    ),
    externFunction: $ => seq(
      'f',
      field('name', $.identifier),
      $.parameterList,
      optional(field('returnType', $.typeAnnotation)),
      optional(seq('=', field('symbol', $.string))),
    ),
    // type Db, or a C function pointer's type: type Strlen = f(text: string): u64
    externType: $ => seq(
      alias($._type_, 'type'),
      field('name', $.identifier),
      optional(seq('=', field('signature', $.externSignature))),
    ),
    externSignature: $ => seq(
      'f',
      $.parameterList,
      optional(field('returnType', $.typeAnnotation)),
    ),
    // export type counter = Counter
    exportType: $ => seq(
      alias($._export, 'export'),
      alias($._type_, 'type'),
      field('name', $.identifier),
      '=',
      field('type', $._type),
    ),

    // struct Point { x: number, y: number = 0 }, pub opaque struct Handle { ... }
    structDeclaration: $ => seq(
      optional($.visibility),
      choice('struct', alias($._opaqueStruct, 'opaque struct')),
      field('name', $.identifier),
      optional(field('typeParameters', $.typeParameters)),
      '{',
      looseList(alias($._defaultedField, $.structField)),
      '}',
    ),
    // `opaque` and `with` are names but before a `struct` or a `let` on the same line, as
    // in the compiler. So each pair is one token, with the space after it, which keeps
    // `with letter` two names.
    _opaqueStruct: $ => token(/opaque[ \t]+struct\s/),
    _withLet: $ => token(/with[ \t]+let\s/),
    structField: $ => seq(
      field('name', $.identifier),
      field('type', $.typeAnnotation),
    ),
    // A struct's field may have a default, `size: number = 1`; an enum variant's may not.
    _defaultedField: $ => seq(
      field('name', $.identifier),
      field('type', $.typeAnnotation),
      optional(seq('=', field('default', $.expression))),
    ),

    // enum FileError { NotFound { path: string }, Denied, TooBig { size: number } }
    enumDeclaration: $ => seq(
      optional($.visibility),
      'enum',
      field('name', $.identifier),
      optional(field('typeParameters', $.typeParameters)),
      '{',
      looseList($.enumVariant),
      '}',
    ),
    // A name, optionally with struct-style fields: `NotFound { path: string }`.
    enumVariant: $ => seq(
      field('name', $.identifier),
      optional(seq('{', looseList($.structField), '}')),
    ),

    // trait Area { f area(shape): number; }
    traitDeclaration: $ => seq(
      optional($.visibility),
      'trait',
      field('name', $.identifier),
      '{',
      looseList($.traitMethod, ';'),
      '}',
    ),
    traitMethod: $ => seq(
      'f',
      field('name', $.identifier),
      $.parameterList,
      optional(field('returnType', $.typeAnnotation)),
    ),

    // impl Area for Rect { f area(shape) { shape.w * shape.h } }
    // impl Rect { f square(side: number) = ... }: the type's own functions
    implDeclaration: $ => seq(
      'impl',
      optional(seq(field('trait', $.identifier), 'for')),
      field('type', $.identifier),
      '{',
      repeat($.functionDeclaration),
      '}',
    ),

    visibility: $ => 'pub',

    // export f add(a: i32, b: i32): i32 = a + b: one that C calls by its name
    functionDeclaration: $ => prec.right(PREC.body, seq(
      optional($.visibility),
      optional(alias($._export, 'export')),
      'f',
      field('name', $.identifier),
      // f swap<A, B>(...), f show<T: Display>(...)
      optional(field('typeParameters', alias($._boundedTypeParameters, $.typeParameters))),
      $.parameterList,
      optional(field('returnType', $.typeAnnotation)),
      $._functionBody,
    )),

    // f(x) = x + 1, f(x: number): number { x + 1 }
    lambda: $ => prec.right(PREC.body, seq(
      'f',
      $.parameterList,
      optional(field('returnType', $.typeAnnotation)),
      $._functionBody,
    )),

    _functionBody: $ => choice(
      field('body', $.block),
      seq('=', field('body', $.expression)),
    ),

    parameterList: $ => seq(
      '(',
      optional(commaSep1($.parameter)),
      ')',
    ),
    // x, x: number, x: number = 1. In a function C has or calls, a type may come after how
    // it's passed: `n: out i32`. A pattern takes the argument apart, `(x, y)`; the compiler allows
    // none in a trait's method.
    parameter: $ => seq(
      $._pattern,
      optional(field('type', choice(
        $.typeAnnotation,
        alias($._modeAnnotation, $.typeAnnotation),
      ))),
      optional(seq('=', field('default', $.expression))),
    ),

    _modeAnnotation: $ => seq(':', alias($._mode, $.parameterMode), $._type),

    block: $ => seq(
      '{',
      repeat($.statement),
      '}',
    ),

    // let x = 1, let { x, y: alias }: Point = p, let [a, _, c] = xs
    assignment: $ => prec.right(PREC.body, seq(
      optional($.visibility),
      'let',
      field('pattern', $._letPattern),
      optional(field('type', $.typeAnnotation)),
      '=',
      field('value', $.expression),
    )),
    // A `let`'s pattern: a name, `{ ... }` or `[ ... ]`, or anything a match case's
    // pattern can be (`Option::Some { value }`, `number n`, `0`). The checker allows
    // those only in a `let ... else`. As in the compiler, a name alone is a name,
    // not a type.
    _letPattern: $ => choice(
      prec(1, $.identifier),
      $.objectPattern,
      $.arrayPattern,
      $.tuplePattern,
      alias($._letMatchPattern, $.matchPattern),
      $.matchLiteral,
    ),
    // A match case's pattern whose type starts with a name: after `let`, `{`,
    // `[` and `(` start a plain pattern.
    _letMatchPattern: $ => seq(
      field('type', choice($.namedType, alias($._namedUnionType, $.unionType))),
      optional(choice(
        field('name', $.identifier),
        field('pattern', choice($.objectPattern, $.arrayPattern)),
      )),
    ),

    // let Option::Some { value } = xs.find(f(x) = x > 10) else { -1 }
    // The statements after it run when the pattern matches; otherwise the `else`
    // block gives the function's value.
    letElseStatement: $ => prec.right(PREC.body, seq(
      'let',
      field('pattern', $._letPattern),
      optional(field('type', $.typeAnnotation)),
      '=',
      field('value', $.expression),
      'else',
      field('alternative', $.block),
    )),

    // guard value >= 3 else { "short" }
    guardStatement: $ => seq(
      'guard',
      field('condition', $.expression),
      'else',
      field('alternative', $.block),
    ),

    _pattern: $ => choice(
      $.identifier,
      $.objectPattern,
      $.arrayPattern,
      $.tuplePattern,
    ),
    // { x, y: alias, at: { x: px }, tags: [a, b] }
    objectPattern: $ => seq(
      '{',
      looseList(choice($.identifier, $.patternField)),
      '}',
    ),
    // A literal value is only allowed after a key: `{ kind: "circle", size }`.
    patternField: $ => seq(
      field('key', $.identifier),
      ':',
      field('pattern', choice($._pattern, $.literalPattern, $.typedPattern)),
    ),
    // [a, _, { x }, [y, 2], -1, ...rest]. A rest pattern can go anywhere; the
    // compiler reports more than one later.
    arrayPattern: $ => seq(
      '[',
      looseList(choice($._patternItem, $.restPattern)),
      ']',
    ),
    // (a, _), (0 | 1, [x]): as many parts as the tuple has.
    tuplePattern: $ => seq('(', looseList($._patternItem), ')'),
    _patternItem: $ => choice(
      $._pattern,
      $.literalPattern,
      $.typedPattern,
    ),
    // A part of a pattern that names its type, then a name or a nested pattern:
    // `FileError::NotFound { path }`, `Shape::Square s`, `array [b]`, or a path
    // or a union alone: `FileError::Denied`, `number | string`. Only as a
    // field's value, or in an array or a tuple.
    // As in the compiler, a bare name there stays a binding (`{ c: d }`); a name
    // starts a type only when `::`, `{`, `[`, `|` or another name follows.
    //
    // Commas between pattern items are optional, so `[a b]` could be two names and
    // `[A::B { x }]` a path then an object pattern; the compiler reads both as one
    // typed pattern. Both readings are kept (declared conflicts) and the typed
    // pattern with a name or pattern scores 2, beating a bare path (1) followed by
    // another item.
    typedPattern: $ => choice(
      prec.dynamic(2, prec.right(seq(
        field('type', choice($.namedType, alias($._namedUnionType, $.unionType))),
        choice(
          field('name', $.identifier),
          field('pattern', choice($.objectPattern, $.arrayPattern)),
        ),
      ))),
      prec.dynamic(1, field('type', alias($._pathTypeName, $.namedType))),
      // (Right, so that a name or a pattern after it is its own.)
      prec.right(field('type', alias($._namedUnionType, $.unionType))),
    ),
    _pathTypeName: $ => seq($.identifier, repeat1(seq('::', $.identifier))),
    // A union whose first member is a name, as a typed pattern's type must start.
    _namedUnionType: $ => prec.right(1, seq(
      $.namedType,
      $._unionRest,
    )),

    // 0, -1, "circle", b"GIF", true: the value there must equal it. Or several, any of
    // which it may equal: `0 | 1`.
    literalPattern: $ => $._literalValues,
    // A `|` in a pattern is never the operator on integers.
    _literalValues: $ => seq(
      $._literalValue,
      repeat(seq('|', $._literalValue)),
    ),
    _literalValue: $ => choice(
      $.number,
      seq('-', $.number),
      $.string,
      $.byteString,
      $.boolean,
    ),
    // ...rest, or a bare ... that skips elements. As in the compiler, a name
    // right after `...` belongs to it, even without a comma: `[... a b]`.
    restPattern: $ => prec.right(seq('...', optional($.identifier))),

    // Types (docs/design/type-annotations.md)
    typeAnnotation: $ => seq(':', $._type),
    // `|` binds loosest: `f(): number | string` returns the union.
    _type: $ => choice(
      $.unionType,
      $._typeAtom,
    ),
    _typeAtom: $ => choice(
      $.namedType,
      $.arrayType,
      $.shapeType,
      $.functionType,
      $.externFunctionType,
      $.tupleType,
      $.parenthesizedType,
    ),
    // number | string
    unionType: $ => prec.right(1, seq(
      $._typeAtom,
      $._unionRest,
    )),
    // (Right, and not a repeat, so that a function type's result takes every one.)
    _unionRest: $ => prec.right(1, seq(
      alias($._unionBar, '|'),
      $._typeAtom,
      optional($._unionRest),
    )),
    // (f(): number) | string
    parenthesizedType: $ => seq('(', $._type, ')'),
    // (number, string), (number,)
    tupleType: $ => seq('(', $._type, ',', optional(commaSep1($._type)), ')'),
    // number, Point, shapes::Point
    // As in the compiler, a `<` after a type name always starts type arguments,
    // so `x is A < b` reads `A<` as the start of `A<...>`.
    namedType: $ => prec.right(seq(
      $._typeName,
      optional(field('typeArguments', $.typeArguments)),
    )),
    _typeName: $ => seq($.identifier, repeat(seq('::', $.identifier))),
    // Option<Pair<number, string>>. Only in type positions, never in expressions.
    typeArguments: $ => seq('<', $._type, repeat(seq(',', $._type)), '>'),
    // struct Pair<A, B> { ... }
    typeParameters: $ => seq('<', $.typeParameter, repeat(seq(',', $.typeParameter)), '>'),
    typeParameter: $ => field('name', $.identifier),
    // A function's type parameters may each have a bound, a trait name:
    // `<T: Display, U>`. A struct's or enum's may not.
    _boundedTypeParameters: $ => seq(
      '<',
      alias($._boundedTypeParameter, $.typeParameter),
      repeat(seq(',', alias($._boundedTypeParameter, $.typeParameter))),
      '>',
    ),
    _boundedTypeParameter: $ => seq(
      field('name', $.identifier),
      optional(seq(':', field('bound', $.identifier))),
    ),
    // [number], or with a fixed length in a C struct, [u8; 16]
    arrayType: $ => seq(
      '[',
      $._type,
      optional(seq(';', field('length', $.number))),
      ']',
    ),
    // { x: number, y: number }
    shapeType: $ => seq('{', looseList($.shapeField), '}'),
    shapeField: $ => seq(
      field('name', $.identifier),
      field('type', $.typeAnnotation),
    ),
    // f(number, string): boolean
    functionType: $ => prec.right(seq(
      'f',
      '(',
      looseList($._type),
      ')',
      optional(field('returnType', $.typeAnnotation)),
    )),

    // extern f(Ptr<i32>, Ptr<i32>): i32: a C function pointer
    externFunctionType: $ => seq(alias($._externFunction, 'extern'), $.functionType),

    expression: $ => choice(
      $.identifier,
      $.pathExpression,
      $.number,
      $.string,
      $.byteString,
      $.regex,
      $.boolean,
      $.block,
      $.unsafeExpression,
      $.parenthesizedExpression,
      $.tupleExpression,
      $.arrayLiteral,
      $.mapLiteral,
      $.objectLiteral,
      $.structLiteral,
      $.fieldAccess,
      $.indexExpression,
      $.functionCall,
      $.binaryExpression,
      $.isExpression,
      $.castExpression,
      $.unaryExpression,
      $.awaitExpression,
      $.syncExpression,
      $.tryExpression,
      $.breakExpression,
      $.conditionalExpression,
      $.forExpression,
      $.whileExpression,
      $.withExpression,
      $.matchExpression,
      $.lambda,
      $.functionDeclaration,
    ),

    // module::item
    pathExpression: $ => seq($.identifier, repeat1(seq('::', $.identifier))),

    parenthesizedExpression: $ => seq('(', $.expression, ')'),
    // (1, "a"), (1,)
    tupleExpression: $ => seq('(', $.expression, ',', optional(commaSep1($.expression)), ')'),

    // unsafe { p.read(0) }: a block that can read raw memory
    unsafeExpression: $ => seq(alias($._unsafe, 'unsafe'), field('body', $.block)),

    // Commas between elements are optional, as in the compiler.
    arrayLiteral: $ => seq('[', looseList($.expression), ']'),

    // ["ana": 31, "bo": 27], and [:], which is empty. A key is any expression, so
    // `[name: 1]` has the variable `name`'s value as its key. As in the compiler, the
    // first item says which it is: a `:` after it makes it a key, and then every item
    // is an entry. `[]` is an array.
    mapLiteral: $ => choice(
      seq('[', ':', ']'),
      seq('[', repeat1(seq($.mapEntry, optional(','))), ']'),
    ),
    mapEntry: $ => seq(
      field('key', $.expression),
      ':',
      field('value', $.expression),
    ),

    // { x: 1, y: "a" }, { x, y }, { x, }, { ...p, x: 1 }. Braces are an object when the
    // first item is a field, a name followed by `:` or `,`, or a `...`. Otherwise they are a block,
    // so `{ x }` and `{}` are blocks. (In the compiler, a `{}` where a value goes is an
    // empty object.)
    objectLiteral: $ => seq(
      '{',
      choice(
        seq($.structBase, optional(',')),
        seq($.objectLiteralEntry, optional(',')),
        seq($.shorthandField, ','),
      ),
      looseList($._objectField),
      '}',
    ),
    // Point { x: 1, y }, a::b::Name { x: 1 }, Foo { }, Point { ...p, x: 1 }
    //
    // The compiler reads a name followed by `{` on the same line as a struct
    // literal, except in the header of an `if`, `for` or `match`, where the `{`
    // starts the body (as in Rust). A grammar can't see either rule directly, so
    // both readings are kept and the parse with the higher dynamic precedence
    // wins: a struct literal scores 1, and a block right after a header scores
    // HEADER_BODY (see withHeaderBody). A `{` on the next line still reads as a struct literal
    // here, unlike in the compiler.
    structLiteral: $ => prec.dynamic(1, seq(
      // A struct literal's name takes no type arguments, so `<` after a name in an
      // expression is always less-than.
      field('type', alias($._typeName, $.namedType)),
      '{',
      optional(seq($.structBase, optional(','))),
      looseList($._objectField),
      '}',
    )),
    // ...p, before the fields that differ: what the others come from.
    structBase: $ => seq('...', $.expression),
    _objectField: $ => choice($.objectLiteralEntry, $.shorthandField),
    // `x` as a field: the variable `x` as field `x`.
    shorthandField: $ => $.identifier,
    objectLiteralEntry: $ => seq(
      field('key', $.identifier),
      ':',
      field('value', $.expression),
    ),

    // p.x, and a tuple's parts: t.0, t.0.1
    fieldAccess: $ => prec(PREC.field, seq(
      $.expression,
      '.',
      field('field', choice($.identifier, alias($._tupleIndex, $.number))),
    )),
    _tupleIndex: $ => /[0-9]+/,

    // xs[i]: binds like field access, so it chains: xs[i + 1][0].name. A `[` that starts
    // a line is an array, not an index.
    indexExpression: $ => prec(PREC.field, seq(
      field('value', $.expression),
      alias($._indexBracket, '['),
      field('index', $.expression),
      ']',
    )),

    functionCall: $ => prec(PREC.call, seq(
      field('function', $.expression),
      $.argumentList,
    )),
    // `if a (b)` calls `a`, as in the compiler, rather than using `(b)` as the branch. A `(`
    // that starts a line isn't a call's.
    argumentList: $ => prec(PREC.call, seq(
      alias($._callParenthesis, '('),
      optional(commaSep1(choice($.expression, $.namedArgument))),
      ')',
    )),
    // foo(10, z=20)
    namedArgument: $ => seq(
      field('name', $.identifier),
      '=',
      field('value', $.expression),
    ),

    binaryExpression: $ => choice(
      ...[
        ['||', PREC.or],
        ['&&', PREC.and],
        ['==', PREC.equality],
        ['!=', PREC.equality],
        ['<', PREC.comparison],
        ['<=', PREC.comparison],
        ['>', PREC.comparison],
        ['>=', PREC.comparison],
        // 0..n, 1..=n: between comparisons and `+`, so `0..n - 1` is `0..(n - 1)`.
        ['..', PREC.range],
        ['..=', PREC.range],
        ['|', PREC.bitOr],
        ['^', PREC.bitXor],
        ['&', PREC.bitAnd],
        ['<<', PREC.shift],
        ['>>', PREC.shift],
        ['+', PREC.additive],
        [alias($._minus, '-'), PREC.additive],
        ['*', PREC.multiplicative],
        ['/', PREC.multiplicative],
        ['%', PREC.multiplicative],
      ].map(([operator, precedence]) => prec.left(precedence, seq(
        field('left', $.expression),
        field('operator', operator),
        field('right', $.expression),
      ))),
    ),

    // x is number | string. The right side is a type, not an expression.
    isExpression: $ => prec.left(PREC.equality, seq(
      field('left', $.expression),
      'is',
      field('type', $._type),
    )),

    // n as f64. One type, never a union, so `|n as f64|` ends at the `|`.
    castExpression: $ => prec.left(PREC.cast, seq(
      field('value', $.expression),
      'as',
      field('type', $._typeAtom),
    )),

    unaryExpression: $ => prec(PREC.unary, seq(
      field('operator', choice('!', '-', '~')),
      $.expression,
    )),

    // await read(p).trim(). Binds like unary `!`: calls and field access bind
    // tighter, binary operators looser. The postfix form, read(p).await, binds
    // like field access, so it chains: read(p).await.trim().
    awaitExpression: $ => choice(
      prec(PREC.unary, seq('await', $.expression)),
      prec(PREC.field, seq($.expression, '.', 'await')),
    ),
    // parse(s)?: a Result's value, or its error returned from the function.
    // Binds like field access, so it chains: parse(s)?.user?.name.
    tryExpression: $ => prec(PREC.field, seq($.expression, '?')),

    // sync load(p)
    syncExpression: $ => prec(PREC.unary, seq('sync', $.expression)),

    // break, or break value: leaves the innermost loop, giving the loop that value.
    // The value takes a whole expression: `break acc + x`. It's there when an expression
    // starts on the same line, which src/scanner.c looks at: a bare `break` at a line's end
    // doesn't take the next line's statement, and in `where break { x }` the block is the
    // loop's body.
    breakExpression: $ => prec.right(PREC.body, seq(
      'break',
      optional(seq($._breakValue, field('value', $.expression))),
    )),

    // if cond then-expr [else else-expr]
    conditionalExpression: $ => choice(
      ...withHeaderBody($, body => prec.right(PREC.body, seq(
        'if',
        field('condition', $.expression),
        field('consequence', body),
        optional(seq('else', field('alternative', $.expression))),
      ))),
    ),

    // for x in xs where cond |init| |acc, i| body, or with no starting value, so from the
    // first element: for x in xs || |acc| acc + x
    // The loop variable may take each element apart, as a plain `let` does:
    // for { name: who, langs: [main, ...others] } in people { print(who) }
    forExpression: $ => choice(
      ...withHeaderBody($, body => prec.right(PREC.body, seq(
        'for',
        field('pattern', $._pattern),
        'in',
        field('iterable', $.expression),
        optional(seq('where', field('condition', $.expression))),
        optional(choice(
          seq(
            alias($._loopBar, '|'), field('initial', $.expression), alias($._loopBar, '|'),
            optional(field('accumulator', $.foldParameters)),
          ),
          seq(alias($._loopFromFirst, '||'), field('accumulator', $.foldParameters)),
        )),
        field('body', body),
      ))),
    ),
    // with let file = open(path)? { ... }: the block, with `file`, closed as it ends.
    withExpression: $ => prec.dynamic(HEADER_BODY, seq(
      alias($._withLet, 'with let'),
      field('name', $.identifier),
      '=',
      field('value', $.expression),
      field('body', $.block),
    )),
    // while n > 1 |100| |n| n / 2: the state starts as the initial value, and the
    // body's value becomes the next state while the condition holds. Without a
    // state, `while cond body` runs the body for what it does.
    whileExpression: $ => choice(
      ...withHeaderBody($, body => prec.right(PREC.body, seq(
        'while',
        field('condition', $.expression),
        optional(seq(
          alias($._loopBar, '|'), field('initial', $.expression), alias($._loopBar, '|'),
          optional(field('state', $.stateParameter)),
        )),
        field('body', body),
      ))),
    ),
    // A block as an expression: the same tree as `expression` holding a block.
    _blockExpression: $ => $.block,
    // match v { number | boolean n => n, Point => 1, _ => { 2 }, }
    matchExpression: $ => seq(
      'match',
      field('subject', $.expression),
      '{',
      optional(commaSep1($.matchCase)),
      '}',
    ),
    matchCase: $ => seq(
      field('pattern', choice($.matchPattern, $.matchLiteral)),
      optional(field('guard', $.matchGuard)),
      '=>',
      field('value', $.expression),
    ),
    // 0, -1, "quit" | "q", true. The compiler parses any expression that starts with
    // one of these; in practice it is a literal.
    matchLiteral: $ => $._literalValues,
    // number n where n > 0 => ...
    matchGuard: $ => seq('where', $.expression),
    // A type, then optionally a name for the value (`Named n`) or a destructuring
    // pattern as in `let` (`Point { x, y: h }`, `array [a, _]`). `_` matches anything.
    // Or an array pattern alone, which only an array matches: `[first, ...rest]`,
    // `[0, 0]`, `[Shape::Circle { r }, ...]`. Or a tuple pattern alone: `(0, x)`.
    matchPattern: $ => choice(
      seq(
        field('type', $._caseType),
        optional(choice(
          field('name', $.identifier),
          field('pattern', choice($.objectPattern, $.arrayPattern)),
        )),
      ),
      field('pattern', choice($.arrayPattern, $.tuplePattern)),
    ),
    // As in the compiler, a case that starts with `[` or `(` is an array or a tuple
    // pattern, so its type can't start with either: `[number] xs =>` doesn't parse.
    _caseType: $ => choice(
      $._caseTypeAtom,
      alias($._caseUnionType, $.unionType),
    ),
    _caseTypeAtom: $ => choice(
      $.namedType,
      $.shapeType,
      $.functionType,
    ),
    _caseUnionType: $ => prec.right(1, seq(
      $._caseTypeAtom,
      $._unionRest,
    )),

    // |acc, i|, or |acc| where the index isn't needed.
    foldParameters: $ => seq('|', $.identifier, optional(seq(',', $.identifier)), '|'),
    // A while loop's state, |n|.
    stateParameter: $ => seq('|', $.identifier, '|'),
  }
});
