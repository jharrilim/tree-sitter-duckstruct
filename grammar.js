// Tree-sitter grammar for duckstruct.
//
// Mirrors the compiler's parser (duckstruct/crates/parser) and lexer
// (duckstruct/crates/lexer). Expressions there are parsed with a Pratt parser
// that is greedy: an expression keeps going for as long as the next token can
// continue it, so `a\n(b)` is a call and `a\n-1` is a subtraction. The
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
  additive: 6,
  multiplicative: 7,
  unary: 8,
  call: 9,
  field: 10,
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

  // In src/scanner.c: `test`, where it starts a test; comments, since `/* */` nests, and a string's text, so that
  // `/*` in a string stays text.
  externals: $ => [$.comment, $._stringText, $._test, $._errorSentinel],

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
    // `break` then an expression: its value, or the next statement. See breakExpression.
    [$.breakExpression],
    // `[a b]` and `{ k: a b }`: names, or the typed pattern `a b`. See typedPattern.
    [$.arrayPattern, $._typeName],
    [$._pattern, $._typeName],
    [$._pathTypeName, $._typeName],
  ],

  rules: {
    source_file: $ => repeat(choice($.statement, $.testStatement)),

    identifier: $ => /[a-zA-Z_][a-zA-Z0-9_]*/,
    // A fraction needs digits on both sides of the `.`, so `1.foo()` is a
    // method call on `1`.
    number: $ => /[0-9]+(\.[0-9]+)?/,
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

    // use helper::{ONE, double}
    // use root::lib::util::{VAL}
    useDeclaration: $ => seq(
      'use',
      field('path', $.usePath),
      '{',
      commaSep1($.identifier),
      '}',
    ),
    // The path keeps its trailing `::`, which lets the parser tell
    // `a::b` (more path) from `a::{` (the item list) with one token of lookahead.
    usePath: $ => seq(
      choice(alias('root', $.root), $.identifier),
      repeat(seq('::', $.identifier)),
      '::',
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
    implDeclaration: $ => seq(
      'impl',
      field('trait', $.identifier),
      'for',
      field('type', $.identifier),
      '{',
      repeat($.functionDeclaration),
      '}',
    ),

    visibility: $ => 'pub',

    functionDeclaration: $ => prec.right(PREC.body, seq(
      optional($.visibility),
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
    // x, x: number, x: number = 1
    parameter: $ => seq(
      $.identifier,
      optional(field('type', $.typeAnnotation)),
      optional(seq('=', field('default', $.expression))),
    ),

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
      alias($._letMatchPattern, $.matchPattern),
      $.matchLiteral,
    ),
    // A match case's pattern whose type starts with a name: after `let`, `{` and
    // `[` start a plain pattern.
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
      looseList(choice(
        $.identifier,
        $.objectPattern,
        $.arrayPattern,
        $.literalPattern,
        $.typedPattern,
        $.restPattern,
      )),
      ']',
    ),
    // A part of a pattern that names its type, then a name or a nested pattern:
    // `FileError::NotFound { path }`, `Shape::Square s`, `array [b]`, or a path
    // or a union alone: `FileError::Denied`, `number | string`. Only as a field's value or an array element.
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
      repeat1(seq('|', $._typeAtom)),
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
      $.parenthesizedType,
    ),
    // number | string
    unionType: $ => prec.right(1, seq(
      $._typeAtom,
      repeat1(seq('|', $._typeAtom)),
    )),
    // (f(): number) | string
    parenthesizedType: $ => seq('(', $._type, ')'),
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
    // [number]
    arrayType: $ => seq('[', $._type, ']'),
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

    expression: $ => choice(
      $.identifier,
      $.pathExpression,
      $.number,
      $.string,
      $.byteString,
      $.boolean,
      $.block,
      $.parenthesizedExpression,
      $.arrayLiteral,
      $.mapLiteral,
      $.objectLiteral,
      $.structLiteral,
      $.fieldAccess,
      $.indexExpression,
      $.functionCall,
      $.binaryExpression,
      $.isExpression,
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

    // { x: 1, y: "a" }, { x, y }, { x, }. Braces are an object when the first
    // item is a field: a name followed by `:` or `,`. Otherwise they are a block,
    // so `{ x }` and `{}` are blocks.
    objectLiteral: $ => seq(
      '{',
      choice(
        seq($.objectLiteralEntry, optional(',')),
        seq($.shorthandField, ','),
      ),
      looseList($._objectField),
      '}',
    ),
    // Point { x: 1, y }, a::b::Name { x: 1 }, Foo { }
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
      looseList($._objectField),
      '}',
    )),
    _objectField: $ => choice($.objectLiteralEntry, $.shorthandField),
    // `x` as a field: the variable `x` as field `x`.
    shorthandField: $ => $.identifier,
    objectLiteralEntry: $ => seq(
      field('key', $.identifier),
      ':',
      field('value', $.expression),
    ),

    fieldAccess: $ => prec(PREC.field, seq(
      $.expression,
      '.',
      field('field', $.identifier),
    )),

    // xs[i]: binds like field access, so it chains: xs[i + 1][0].name. The compiler
    // reads a `[` as an index only on the same line as what comes before it; the
    // grammar can't see line ends, so a `[` starting the next line is read as an
    // index here.
    indexExpression: $ => prec(PREC.field, seq(
      field('value', $.expression),
      '[',
      field('index', $.expression),
      ']',
    )),

    functionCall: $ => prec(PREC.call, seq(
      field('function', $.expression),
      $.argumentList,
    )),
    // `if a (b)` calls `a`, as in the compiler, rather than using `(b)` as the branch.
    argumentList: $ => prec(PREC.call, seq(
      '(',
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
        ['+', PREC.additive],
        ['-', PREC.additive],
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

    unaryExpression: $ => prec(PREC.unary, seq(
      field('operator', choice('!', '-')),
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
    // The value takes a whole expression: `break acc + x`.
    //
    // Statements need no separator and the grammar can't see line ends, so after
    // `break` the next expression could be its value or the next statement. Both
    // readings are kept (a declared conflict) and the one with a value scores
    // higher. Where a value can't follow, the other reading survives: in
    // `for x in xs where break { x }` the block is the loop's body. Two differences
    // from the compiler, which sees line ends and never takes a block as the value:
    // `break` at a line's end takes the next line as its value when that line is
    // an expression, and `break { x }` in a block takes the block as its value.
    breakExpression: $ => choice(
      prec(PREC.body, 'break'),
      prec.dynamic(1, prec(PREC.body, seq('break', field('value', $.expression)))),
    ),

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
            '|', field('initial', $.expression), '|',
            optional(field('accumulator', $.foldParameters)),
          ),
          seq('||', field('accumulator', $.foldParameters)),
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
          '|', field('initial', $.expression), '|',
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
    // `[0, 0]`, `[Shape::Circle { r }, ...]`.
    matchPattern: $ => choice(
      seq(
        field('type', $._caseType),
        optional(choice(
          field('name', $.identifier),
          field('pattern', choice($.objectPattern, $.arrayPattern)),
        )),
      ),
      field('pattern', $.arrayPattern),
    ),
    // As in the compiler, a case that starts with `[` is an array pattern, so its
    // type can't be an array type: `[number] xs =>` doesn't parse.
    _caseType: $ => choice(
      $._caseTypeAtom,
      alias($._caseUnionType, $.unionType),
    ),
    _caseTypeAtom: $ => choice(
      $.namedType,
      $.shapeType,
      $.functionType,
      $.parenthesizedType,
    ),
    _caseUnionType: $ => prec.right(1, seq(
      $._caseTypeAtom,
      repeat1(seq('|', $._typeAtom)),
    )),

    // |acc, i|, or |acc| where the index isn't needed.
    foldParameters: $ => seq('|', $.identifier, optional(seq(',', $.identifier)), '|'),
    // A while loop's state, |n|.
    stateParameter: $ => seq('|', $.identifier, '|'),
  }
});
